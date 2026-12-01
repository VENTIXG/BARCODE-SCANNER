import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import type { Sql } from '../db/sql.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, unauthorized } from '../lib/errors.js';
import { permissionsOf, type Role } from '../lib/permissions.js';
import { decrypt, encrypt } from '../lib/secrets.js';
import { getSettings } from '../lib/settings.js';
import { hashRecoveryCode, newRecoveryCodes, newSecret, otpauthUri, qrDataUrl, verifyTotp } from '../lib/totp.js';
import { ADMIN_ROLES, issueToken, requireAdmin, sessionCookie, actorOf, type AuthedRequest } from '../middleware/auth.js';

export const authRouter = Router();
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
// Compared against when the e-mail is unknown, so both answers take the same time.
let dummyHash: string | null = null;
const dummy = () => (dummyHash ??= bcrypt.hashSync('not-a-password', 12));

export const passwordSchema = z
  .string()
  .min(10, 'at least 10 characters')
  .max(200)
  .refine((p) => /[A-Za-zΑ-Ωα-ω]/.test(p) && /\d/.test(p), 'letters and digits');

// 30 failed attempts (passwords and codes together) per address in 15 minutes; successes do not count.
const loginLimit = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, skipSuccessfulRequests: true });

type Staff = { id: number; email: string; role: Role; token_version: number; must_change_password: boolean };

/** Signed in at last: failures forgotten, the session issued. */
async function finishLogin(db: Sql, res: Response, u: Staff, ip: string | undefined, how: string) {
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = ?', u.id);
  await audit(db, { id: u.id, email: u.email, ip }, 'AUTH.LOGIN', 'user', u.id, how === 'password' ? undefined : { secondStep: how });
  sessionCookie(res, issueToken(u));
  res.json({ data: { id: u.id, email: u.email, role: u.role, mustChangePassword: u.must_change_password, permissions: permissionsOf(u.role) } });
}

async function failLogin(db: Sql, u: { id: number; email: string }, ip: string | undefined, what: string) {
  await db.run(
    `UPDATE users SET failed_logins = failed_logins + 1,
            locked_until = CASE WHEN failed_logins + 1 >= ? THEN now() + make_interval(mins => ?) ELSE locked_until END WHERE id = ?`,
    MAX_FAILURES,
    LOCK_MINUTES,
    u.id,
  );
  await audit(db, { id: u.id, email: u.email, ip }, 'AUTH.LOGIN_FAILED', 'user', u.id, { step: what });
}

/** Between the password and the code: a short ticket, useless as a session. */
const TICKET_AUDIENCE = 'staff-second-step';
const issueTicket = (u: { id: number; token_version: number }) =>
  jwt.sign({ sub: String(u.id), tv: u.token_version }, config.jwtSecret, { algorithm: 'HS256', audience: TICKET_AUDIENCE, expiresIn: '5m' });

authRouter.post('/login', loginLimit, async (req, res) => {
  const { email, password } = z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }).parse(req.body);
  const db = getDb();
  const u = await db.get<{ id: number; email: string; password_hash: string; role: Role; is_active: boolean; failed_logins: number; locked: boolean; token_version: number; must_change_password: boolean; two_factor: boolean }>(
    `SELECT id, email::text AS email, password_hash, role, is_active, failed_logins, (locked_until > now()) AS locked, token_version, must_change_password,
            totp_enabled_at IS NOT NULL AS two_factor
       FROM users WHERE email = ?`,
    email,
  );
  // The same answer for an unknown e-mail and a wrong password (no user enumeration).
  const fail = unauthorized('Wrong e-mail or password', 'BAD_CREDENTIALS');
  if (!u || !u.is_active) {
    await bcrypt.compare(password, dummy());
    throw fail;
  }
  if (u.locked) throw unauthorized(`Too many failed attempts; try again in ${LOCK_MINUTES} minutes`, 'LOCKED');
  if (!(await bcrypt.compare(password, u.password_hash))) {
    await failLogin(db, u, req.ip, 'password');
    throw fail;
  }
  // Two-step sign-in: no session yet, only a ticket for the code (failures keep counting).
  if (u.two_factor) return res.json({ data: { secondStep: true, ticket: issueTicket(u) } });
  await finishLogin(db, res, u, req.ip, 'password');
});

/** The second step: a code from the authenticator app, or one of the recovery codes. */
authRouter.post('/login/verify', loginLimit, async (req, res) => {
  const { ticket, code } = z.object({ ticket: z.string().min(10).max(2000), code: z.string().trim().min(6).max(40) }).strict().parse(req.body);
  let claims: { sub?: string; tv?: number };
  try {
    claims = jwt.verify(ticket, config.jwtSecret, { algorithms: ['HS256'], audience: TICKET_AUDIENCE }) as typeof claims;
  } catch {
    throw unauthorized('The sign-in took too long: start again', 'TICKET_EXPIRED');
  }
  const db = getDb();
  const result = await db.tx(async (t) => {
    const u = await t.get<Staff & { is_active: boolean; locked: boolean; totp_secret_enc: string | null; totp_last_step: number | null; recovery_codes: string[] }>(
      `SELECT id, email::text AS email, role, token_version, must_change_password, is_active, (locked_until > now()) AS locked,
              totp_secret_enc, totp_last_step, recovery_codes FROM users WHERE id = ? AND totp_enabled_at IS NOT NULL FOR UPDATE`,
      Number(claims.sub),
    );
    if (!u || !u.is_active || u.token_version !== claims.tv) throw unauthorized('The sign-in took too long: start again', 'TICKET_EXPIRED');
    if (u.locked) throw unauthorized(`Too many failed attempts; try again in ${LOCK_MINUTES} minutes`, 'LOCKED');
    const secret = u.totp_secret_enc ? decrypt(u.totp_secret_enc) : null;
    const step = secret ? verifyTotp(secret, code, { lastStep: u.totp_last_step }) : null;
    if (step !== null) {
      await t.run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, u.id);
      return { u, how: 'code' };
    }
    const hash = hashRecoveryCode(code);
    if (u.recovery_codes.includes(hash)) {
      await t.run('UPDATE users SET recovery_codes = recovery_codes - ?::text WHERE id = ?', hash, u.id);
      return { u, how: 'recovery code' };
    }
    return { u, how: null };
  });
  if (!result.how) {
    await failLogin(db, result.u, req.ip, 'code');
    throw unauthorized('Wrong code', 'BAD_CODE');
  }
  await finishLogin(db, res, result.u, req.ip, result.how);
});

authRouter.post('/logout', requireAdmin, async (req: AuthedRequest, res) => {
  // Ends every session of this user (token version).
  await getDb().run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', req.staff!.id);
  sessionCookie(res, null);
  res.status(204).end();
});

authRouter.get('/me', requireAdmin, async (req: AuthedRequest, res) => {
  const u = req.staff!;
  const db = getDb();
  const left = u.twoFactor ? await db.value<number>('SELECT jsonb_array_length(recovery_codes) FROM users WHERE id = ?', u.id) : null;
  const required = ADMIN_ROLES.includes(u.role) && (await getSettings(db)).twoFactorForAdmins;
  res.json({ data: { ...u, permissions: permissionsOf(u.role), twoFactorRequired: required, recoveryCodesLeft: left } });
});

// ---- Two-step sign-in: set up, turn off, new recovery codes ---------------------------------

const passwordCheck = async (t: Sql, id: number, password: string) => {
  const hash = await t.value<string>('SELECT password_hash FROM users WHERE id = ?', id);
  if (!hash || !(await bcrypt.compare(password, hash))) throw badRequest('The current password is wrong', 'BAD_CREDENTIALS');
};

/** A new secret, waiting for its first code. The QR code and the secret are shown this once. */
authRouter.post('/two-factor/setup', requireAdmin, async (req: AuthedRequest, res) => {
  const { password } = z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
  const db = getDb();
  const out = await db.tx(async (t) => {
    if (req.staff!.twoFactor) throw conflict('Two-step sign-in is already on', 'TWO_FACTOR_ON');
    await passwordCheck(t, req.staff!.id, password);
    const secret = newSecret();
    await t.run('UPDATE users SET totp_secret_enc = ?, totp_last_step = NULL WHERE id = ?', encrypt(secret), req.staff!.id);
    const issuer = (await getSettings(t)).storeName || 'E-shop';
    const uri = otpauthUri(`${issuer} admin`, req.staff!.email, secret);
    return { secret, uri, qr: qrDataUrl(uri) };
  });
  res.json({ data: out });
});

/** The first code turns it on: other sessions end, ten recovery codes are shown this once. */
authRouter.post('/two-factor/enable', requireAdmin, async (req: AuthedRequest, res) => {
  const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).strict().parse(req.body);
  const db = getDb();
  const out = await db.tx(async (t) => {
    const u = (await t.get<{ totp_secret_enc: string | null; totp_enabled_at: string | null }>('SELECT totp_secret_enc, totp_enabled_at FROM users WHERE id = ? FOR UPDATE', req.staff!.id))!;
    if (u.totp_enabled_at) throw conflict('Two-step sign-in is already on', 'TWO_FACTOR_ON');
    const secret = u.totp_secret_enc ? decrypt(u.totp_secret_enc) : null;
    if (!secret) throw badRequest('Start the set-up again', 'TWO_FACTOR_NOT_STARTED');
    const step = verifyTotp(secret, code);
    if (step === null) throw badRequest('Wrong code: check the time on the phone and try the next one', 'BAD_CODE');
    const codes = newRecoveryCodes();
    const tv = await t.value<number>(
      `UPDATE users SET totp_enabled_at = now(), totp_last_step = ?, recovery_codes = ?::jsonb, token_version = token_version + 1, updated_at = now()
        WHERE id = ? RETURNING token_version`,
      step,
      JSON.stringify(codes.map(hashRecoveryCode)),
      req.staff!.id,
    );
    await audit(t, actorOf(req), 'AUTH.TWO_FACTOR_ON', 'user', req.staff!.id);
    return { codes, tv: tv! };
  });
  sessionCookie(res, issueToken({ id: req.staff!.id, token_version: out.tv }));
  res.json({ data: { recoveryCodes: out.codes } });
});

authRouter.post('/two-factor/disable', requireAdmin, async (req: AuthedRequest, res) => {
  const { password } = z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
  const db = getDb();
  if (!req.staff!.twoFactor) throw conflict('Two-step sign-in is off', 'TWO_FACTOR_OFF');
  if (ADMIN_ROLES.includes(req.staff!.role) && (await getSettings(db)).twoFactorForAdmins)
    throw conflict('Two-step sign-in is required for administrators and cannot be turned off', 'TWO_FACTOR_MANDATORY');
  const tv = await db.tx(async (t) => {
    await passwordCheck(t, req.staff!.id, password);
    const v = await t.value<number>(
      `UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]', token_version = token_version + 1, updated_at = now()
        WHERE id = ? RETURNING token_version`,
      req.staff!.id,
    );
    await audit(t, actorOf(req), 'AUTH.TWO_FACTOR_OFF', 'user', req.staff!.id);
    return v!;
  });
  sessionCookie(res, issueToken({ id: req.staff!.id, token_version: tv }));
  res.json({ data: { ok: true } });
});

authRouter.post('/two-factor/recovery-codes', requireAdmin, async (req: AuthedRequest, res) => {
  const { password } = z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
  if (!req.staff!.twoFactor) throw badRequest('Two-step sign-in is off', 'TWO_FACTOR_OFF');
  const codes = newRecoveryCodes();
  await getDb().tx(async (t) => {
    await passwordCheck(t, req.staff!.id, password);
    await t.run('UPDATE users SET recovery_codes = ?::jsonb WHERE id = ?', JSON.stringify(codes.map(hashRecoveryCode)), req.staff!.id);
    await audit(t, actorOf(req), 'AUTH.RECOVERY_CODES', 'user', req.staff!.id);
  });
  res.json({ data: { recoveryCodes: codes } });
});

authRouter.post('/change-password', requireAdmin, async (req: AuthedRequest, res) => {
  const { currentPassword, newPassword } = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema }).parse(req.body);
  const db = getDb();
  const u = await db.get<{ password_hash: string; token_version: number }>('SELECT password_hash, token_version FROM users WHERE id = ?', req.staff!.id);
  if (!u || !(await bcrypt.compare(currentPassword, u.password_hash))) throw badRequest('The current password is wrong', 'BAD_CREDENTIALS');
  if (currentPassword === newPassword) throw badRequest('Choose a password different from the current one');
  const hash = await bcrypt.hash(newPassword, 12);
  const tv = await db.value<number>(
    'UPDATE users SET password_hash = ?, must_change_password = false, token_version = token_version + 1, updated_at = now() WHERE id = ? RETURNING token_version',
    hash,
    req.staff!.id,
  );
  await audit(db, actorOf(req), 'AUTH.PASSWORD_CHANGED', 'user', req.staff!.id);
  sessionCookie(res, issueToken({ id: req.staff!.id, token_version: tv! }));
  res.json({ data: { ok: true } });
});

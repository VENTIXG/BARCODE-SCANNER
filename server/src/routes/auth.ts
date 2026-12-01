import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getDb, getSetting, nowIso, type Sql } from '../db/index.js';
import {
  AUTH_USER_COLS,
  actorOf,
  clearSession,
  issueSession,
  requireAuth,
  requirePasswordChanged,
  twoFactorRequiredFor,
  type AuthUser,
} from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { HttpError, badRequest, conflict } from '../lib/errors.js';
import { PERMISSIONS, can, type Permission } from '../lib/permissions.js';
import { decrypt, encrypt } from '../lib/secrets.js';
import { hashRecoveryCode, newRecoveryCodes, newSecret, otpauthUri, qrDataUrl, verifyTotp } from '../lib/totp.js';
import { config } from '../config.js';

export const authRouter = Router();

/** Compared against when the user does not exist, so timing does not reveal valid usernames. */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

// Failed passwords and codes together, per address; successful sign-ins do not count.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: { message: 'Too many login attempts. Try again in a few minutes.', code: 'RATE_LIMITED' } },
});

/** Wrong codes in a row before the codes of an account stop working for a while. */
const CODE_FAILURES = 5;
const CODE_LOCK_MINUTES = 15;

export function publicUser(u: AuthUser) {
  return {
    id: u.id,
    username: u.username,
    fullName: u.full_name,
    email: u.email,
    role: u.role,
    mustChangePassword: Boolean(u.must_change_password),
    twoFactor: Boolean(u.two_factor),
    permissions: (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(u.role, p)),
  };
}

const meta = (req: Request, u: AuthUser) => ({
  id: u.id,
  username: u.username,
  fullName: u.full_name,
  role: u.role,
  ip: req.ip,
  userAgent: req.get('user-agent'),
});

// ---- Between the password and the code: a ticket, signed with its own key so it can never
// be used as a session (requireAuth checks sessions with the JWT secret itself).
const TICKET_AUDIENCE = 'ims-second-step';
let ticketSecret: Buffer | null = null;
const ticketKey = () =>
  (ticketSecret ??= Buffer.from(crypto.hkdfSync('sha256', config.jwtSecret, 'warehouse-ims', 'second-step-ticket', 32)));
const issueTicket = (u: { id: number; token_version: number }) =>
  jwt.sign({ sub: String(u.id), tv: u.token_version }, ticketKey(), { algorithm: 'HS256', audience: TICKET_AUDIENCE, expiresIn: '5m' });
const ticketExpired = () => new HttpError(401, 'The sign-in took too long. Enter your username and password again.', 'TICKET_EXPIRED');
const codesLocked = () =>
  new HttpError(401, `Too many wrong codes. Try again in ${CODE_LOCK_MINUTES} minutes.`, 'CODES_LOCKED');

const parseCodes = (v: string | null): string[] => {
  try {
    const a = JSON.parse(v ?? '[]') as unknown;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

authRouter.post('/login', loginLimiter, async (req, res) => {
  const { username, password } = z
    .object({ username: z.string().trim().min(1).max(100), password: z.string().min(1).max(200) })
    .parse(req.body);
  const db = getDb();
  const user = await db.get<AuthUser & { password_hash: string }>(`SELECT ${AUTH_USER_COLS}, password_hash FROM users WHERE username = ?`, username);
  // Always run bcrypt to keep response time constant for unknown users.
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    await audit(db, user ? meta(req, user) : null, {
      action: 'AUTH.LOGIN_FAILED',
      entityType: 'user',
      entityId: user?.id,
      description: `Failed login attempt for "${username}" from ${req.ip ?? 'unknown IP'}.`,
    });
    throw new HttpError(401, 'Invalid username or password', 'INVALID_CREDENTIALS');
  }
  if (!user.is_active) throw new HttpError(403, 'This account is disabled', 'ACCOUNT_DISABLED');
  // Two-step sign-in: no session yet, only a ticket for the code.
  if (user.two_factor) return res.json({ data: { secondStep: true, ticket: issueTicket(user) } });
  await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), user.id);
  issueSession(res, user);
  await audit(db, meta(req, user), {
    action: 'AUTH.LOGIN',
    entityType: 'user',
    entityId: user.id,
    description: `${user.username} signed in.`,
  });
  res.json({ data: publicUser(user) });
});

/** The second step: a code from the authenticator app, or one of the recovery codes. */
authRouter.post('/login/verify', loginLimiter, async (req, res) => {
  const { ticket, code } = z
    .object({ ticket: z.string().min(10).max(2000), code: z.string().trim().min(6).max(40) })
    .strict()
    .parse(req.body);
  let claims: { sub?: unknown; tv?: unknown };
  try {
    claims = jwt.verify(ticket, ticketKey(), { algorithms: ['HS256'], audience: TICKET_AUDIENCE }) as typeof claims;
  } catch {
    throw ticketExpired();
  }
  const id = Number(claims.sub);
  if (!Number.isSafeInteger(id)) throw ticketExpired();
  const db = getDb();
  type Row = AuthUser & {
    totp_secret_enc: string | null;
    totp_last_step: number | null;
    recovery_codes: string;
    failed_codes: number;
    codes_locked_until: string | null;
  };
  const result = await db.tx(async (t) => {
    const u = await t.get<Row>(
      `SELECT ${AUTH_USER_COLS}, totp_secret_enc, totp_last_step, recovery_codes, failed_codes, codes_locked_until
         FROM users WHERE id = ? AND totp_enabled_at IS NOT NULL FOR UPDATE`,
      id,
    );
    if (!u || !u.is_active || u.token_version !== claims.tv) throw ticketExpired();
    if (u.codes_locked_until && u.codes_locked_until > nowIso()) throw codesLocked();
    const secret = u.totp_secret_enc ? decrypt(u.totp_secret_enc) : null;
    const step = secret ? verifyTotp(secret, code, { lastStep: u.totp_last_step }) : null;
    if (step !== null) {
      await t.run(
        'UPDATE users SET totp_last_step = ?, failed_codes = 0, codes_locked_until = NULL, last_login_at = ? WHERE id = ?',
        step,
        nowIso(),
        u.id,
      );
      return { u, how: 'a code from the authenticator app' };
    }
    const codes = parseCodes(u.recovery_codes);
    const hash = hashRecoveryCode(code);
    if (codes.includes(hash)) {
      const left = codes.filter((c) => c !== hash);
      await t.run(
        'UPDATE users SET recovery_codes = ?, failed_codes = 0, codes_locked_until = NULL, last_login_at = ? WHERE id = ?',
        JSON.stringify(left),
        nowIso(),
        u.id,
      );
      return { u, how: `a recovery code (${left.length} left)` };
    }
    // Counted (and kept: the error is thrown after the transaction).
    const failures = u.failed_codes + 1;
    const lock = failures >= CODE_FAILURES;
    await t.run(
      'UPDATE users SET failed_codes = ?, codes_locked_until = ? WHERE id = ?',
      lock ? 0 : failures,
      lock ? new Date(Date.now() + CODE_LOCK_MINUTES * 60_000).toISOString() : null,
      u.id,
    );
    return { u, how: null };
  });
  const { u } = result;
  if (!result.how) {
    await audit(db, meta(req, u), {
      action: 'AUTH.LOGIN_FAILED',
      entityType: 'user',
      entityId: u.id,
      description: `Wrong sign-in code for "${u.username}" from ${req.ip ?? 'unknown IP'}.`,
    });
    throw new HttpError(401, 'Wrong code. Check that the time on the phone is right and try the next code.', 'BAD_CODE');
  }
  issueSession(res, u);
  await audit(db, meta(req, u), {
    action: 'AUTH.LOGIN',
    entityType: 'user',
    entityId: u.id,
    description: `${u.username} signed in with ${result.how}.`,
  });
  res.json({ data: publicUser(u) });
});

authRouter.post('/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const u = req.user!;
  const left = u.two_factor
    ? parseCodes((await getDb().value<string>('SELECT recovery_codes FROM users WHERE id = ?', u.id)) ?? '[]').length
    : null;
  res.json({
    data: {
      ...publicUser(u),
      twoFactorRequired: twoFactorRequiredFor(u.role, await getSetting('two_factor_required')),
      recoveryCodesLeft: left,
    },
    settings: {
      companyName: await getSetting('company_name'),
      currency: await getSetting('currency'),
      allowNegativeStock: (await getSetting('allow_negative_stock')) === 'true',
      defaultUnit: await getSetting('default_unit'),
    },
  });
});

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const body = z
    .object({ currentPassword: z.string().min(1), newPassword: z.string().min(8, 'Password must be at least 8 characters').max(200) })
    .parse(req.body);
  const db = getDb();
  const row = (await db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', req.user!.id))!;
  if (!(await bcrypt.compare(body.currentPassword, row.password_hash))) throw badRequest('Current password is incorrect');
  if (body.newPassword === body.currentPassword) throw badRequest('The new password must be different from the current one');
  await db.run(
    'UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1, updated_at = ? WHERE id = ?',
    await bcrypt.hash(body.newPassword, 10),
    nowIso(),
    req.user!.id,
  );
  const user = (await db.get<AuthUser>(`SELECT ${AUTH_USER_COLS} FROM users WHERE id = ?`, req.user!.id))!;
  issueSession(res, user); // keep this session valid, invalidate all others
  await audit(db, actorOf(req), {
    action: 'USER.PASSWORD_CHANGE',
    entityType: 'user',
    entityId: user.id,
    description: `${user.username} changed their password.`,
  });
  res.json({ ok: true });
});

// ---- Two-step sign-in of one's own account: set up, turn off, new recovery codes ------------
// A temporary password is changed first (requirePasswordChanged).

const passwordBody = z.object({ password: z.string().min(1).max(200) }).strict();

async function checkPassword(t: Sql, id: number, password: string) {
  const hash = await t.value<string>('SELECT password_hash FROM users WHERE id = ?', id);
  if (!hash || !(await bcrypt.compare(password, hash))) throw badRequest('Current password is incorrect', 'BAD_PASSWORD');
}

/** The name the authenticator app shows above the code. */
async function issuer(t: Sql) {
  const company = (await getSetting('company_name', t)).replace(/:/g, ' ').trim();
  return company && company !== 'My Company' ? `${company} – Warehouse` : 'Warehouse IMS';
}

/** A new secret, waiting for its first code. The QR code and the secret are shown this once. */
authRouter.post('/two-factor/setup', requireAuth, requirePasswordChanged, async (req, res) => {
  const { password } = passwordBody.parse(req.body);
  const u = req.user!;
  const out = await getDb().tx(async (t) => {
    if (u.two_factor) throw conflict('Two-step sign-in is already on', 'TWO_FACTOR_ON');
    await checkPassword(t, u.id, password);
    const secret = newSecret();
    await t.run('UPDATE users SET totp_secret_enc = ?, totp_last_step = NULL WHERE id = ?', encrypt(secret), u.id);
    const uri = otpauthUri(await issuer(t), u.username, secret);
    return { secret, uri, qr: qrDataUrl(uri) };
  });
  res.json({ data: out });
});

/** The first code turns it on: other sessions end, ten recovery codes are shown this once. */
authRouter.post('/two-factor/enable', requireAuth, requirePasswordChanged, async (req, res) => {
  const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).strict().parse(req.body);
  const u = req.user!;
  const out = await getDb().tx(async (t) => {
    const row = (await t.get<{ totp_secret_enc: string | null; totp_enabled_at: string | null }>(
      'SELECT totp_secret_enc, totp_enabled_at FROM users WHERE id = ? FOR UPDATE',
      u.id,
    ))!;
    if (row.totp_enabled_at) throw conflict('Two-step sign-in is already on', 'TWO_FACTOR_ON');
    const secret = row.totp_secret_enc ? decrypt(row.totp_secret_enc) : null;
    if (!secret) throw badRequest('Start the set-up again', 'TWO_FACTOR_NOT_STARTED');
    const step = verifyTotp(secret, code);
    if (step === null) throw badRequest('Wrong code. Check that the time on the phone is right and try the next code.', 'BAD_CODE');
    const codes = newRecoveryCodes();
    await t.run(
      `UPDATE users SET totp_enabled_at = ?, totp_last_step = ?, recovery_codes = ?, failed_codes = 0, codes_locked_until = NULL,
              token_version = token_version + 1, updated_at = ? WHERE id = ?`,
      nowIso(),
      step,
      JSON.stringify(codes.map(hashRecoveryCode)),
      nowIso(),
      u.id,
    );
    await audit(t, actorOf(req), {
      action: 'AUTH.TWO_FACTOR_ON',
      entityType: 'user',
      entityId: u.id,
      description: `${u.username} turned on two-step sign-in.`,
    });
    return { codes, user: (await t.get<AuthUser>(`SELECT ${AUTH_USER_COLS} FROM users WHERE id = ?`, u.id))! };
  });
  issueSession(res, out.user); // this session stays, the others end
  res.json({ data: { recoveryCodes: out.codes } });
});

authRouter.post('/two-factor/disable', requireAuth, requirePasswordChanged, async (req, res) => {
  const { password } = passwordBody.parse(req.body);
  const u = req.user!;
  if (!u.two_factor) throw conflict('Two-step sign-in is off', 'TWO_FACTOR_OFF');
  if (twoFactorRequiredFor(u.role, await getSetting('two_factor_required')))
    throw conflict('Two-step sign-in is required for your role and cannot be turned off', 'TWO_FACTOR_MANDATORY');
  const user = await getDb().tx(async (t) => {
    await checkPassword(t, u.id, password);
    await t.run(
      `UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]',
              failed_codes = 0, codes_locked_until = NULL, token_version = token_version + 1, updated_at = ? WHERE id = ?`,
      nowIso(),
      u.id,
    );
    await audit(t, actorOf(req), {
      action: 'AUTH.TWO_FACTOR_OFF',
      entityType: 'user',
      entityId: u.id,
      description: `${u.username} turned off two-step sign-in.`,
    });
    return (await t.get<AuthUser>(`SELECT ${AUTH_USER_COLS} FROM users WHERE id = ?`, u.id))!;
  });
  issueSession(res, user);
  res.json({ ok: true });
});

authRouter.post('/two-factor/recovery-codes', requireAuth, requirePasswordChanged, async (req, res) => {
  const { password } = passwordBody.parse(req.body);
  const u = req.user!;
  if (!u.two_factor) throw conflict('Two-step sign-in is off', 'TWO_FACTOR_OFF');
  const codes = newRecoveryCodes();
  await getDb().tx(async (t) => {
    await checkPassword(t, u.id, password);
    await t.run('UPDATE users SET recovery_codes = ? WHERE id = ?', JSON.stringify(codes.map(hashRecoveryCode)), u.id);
    await audit(t, actorOf(req), {
      action: 'AUTH.RECOVERY_CODES',
      entityType: 'user',
      entityId: u.id,
      description: `${u.username} made new recovery codes (the old ones no longer work).`,
    });
  });
  res.json({ data: { recoveryCodes: codes } });
});

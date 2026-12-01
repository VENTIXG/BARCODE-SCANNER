import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { badRequest, unauthorized } from '../lib/errors.js';
import { permissionsOf, type Role } from '../lib/permissions.js';
import { issueToken, requireAdmin, sessionCookie, actorOf, type AuthedRequest } from '../middleware/auth.js';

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

authRouter.post('/login', rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false }), async (req, res) => {
  const { email, password } = z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }).parse(req.body);
  const db = getDb();
  const u = await db.get<{ id: number; email: string; password_hash: string; role: Role; is_active: boolean; failed_logins: number; locked: boolean; token_version: number; must_change_password: boolean }>(
    `SELECT id, email::text AS email, password_hash, role, is_active, failed_logins, (locked_until > now()) AS locked, token_version, must_change_password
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
    await db.run(
      `UPDATE users SET failed_logins = failed_logins + 1,
              locked_until = CASE WHEN failed_logins + 1 >= ? THEN now() + make_interval(mins => ?) ELSE locked_until END WHERE id = ?`,
      MAX_FAILURES,
      LOCK_MINUTES,
      u.id,
    );
    await audit(db, { id: u.id, email: u.email, ip: req.ip }, 'AUTH.LOGIN_FAILED', 'user', u.id);
    throw fail;
  }
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = ?', u.id);
  await audit(db, { id: u.id, email: u.email, ip: req.ip }, 'AUTH.LOGIN', 'user', u.id);
  sessionCookie(res, issueToken(u));
  res.json({ data: { id: u.id, email: u.email, role: u.role, mustChangePassword: u.must_change_password, permissions: permissionsOf(u.role) } });
});

authRouter.post('/logout', requireAdmin, async (req: AuthedRequest, res) => {
  // Ends every session of this user (token version).
  await getDb().run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', req.staff!.id);
  sessionCookie(res, null);
  res.status(204).end();
});

authRouter.get('/me', requireAdmin, (req: AuthedRequest, res) => {
  const u = req.staff!;
  res.json({ data: { ...u, permissions: permissionsOf(u.role) } });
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

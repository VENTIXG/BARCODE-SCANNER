import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { HttpError, forbidden, unauthorized } from '../lib/errors.js';
import { can, type Permission, type Role } from '../lib/permissions.js';
import type { Actor } from '../lib/audit.js';

export const SESSION_COOKIE = 'shop_session';
/** Changing requests must carry this header: a cross-site form or image cannot add it (CSRF). */
export const CSRF_HEADER = 'x-shop-csrf';

export interface AuthedRequest extends Request {
  staff?: { id: number; email: string; role: Role; mustChangePassword: boolean; twoFactor: boolean };
}

/** Roles that must use two-step sign-in when the setting asks for it. */
export const ADMIN_ROLES: Role[] = ['SUPER_ADMIN', 'ADMIN'];

export function issueToken(user: { id: number; token_version: number }) {
  // Audience 'staff': a customer's token can never open the admin (and the reverse).
  return jwt.sign({ sub: String(user.id), tv: user.token_version }, config.jwtSecret, { algorithm: 'HS256', audience: 'staff', expiresIn: `${config.sessionHours}h` });
}

export function sessionCookie(res: Response, token: string | null) {
  const opts = { httpOnly: true, secure: config.cookieSecure, sameSite: 'strict' as const, path: '/api/admin' };
  if (token) res.cookie(SESSION_COOKIE, token, { ...opts, maxAge: config.sessionHours * 3600_000 });
  else res.clearCookie(SESSION_COOKIE, opts);
}

export async function requireAdmin(req: AuthedRequest, _res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) throw unauthorized();
    let claims: { sub?: string; tv?: number };
    try {
      claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], audience: 'staff' }) as typeof claims;
    } catch {
      throw unauthorized('Session expired, sign in again', 'SESSION_EXPIRED');
    }
    const db = getDb();
    const u = await db.get<{ id: number; email: string; role: Role; is_active: boolean; token_version: number; must_change_password: boolean; two_factor: boolean }>(
      'SELECT id, email::text AS email, role, is_active, token_version, must_change_password, totp_enabled_at IS NOT NULL AS two_factor FROM users WHERE id = ?',
      Number(claims.sub),
    );
    if (!u || !u.is_active || u.token_version !== claims.tv) throw unauthorized('Session ended, sign in again', 'SESSION_EXPIRED');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get(CSRF_HEADER) !== '1') throw forbidden('Missing request header');
    req.staff = { id: u.id, email: u.email, role: u.role, mustChangePassword: u.must_change_password, twoFactor: u.two_factor };
    const own = `${req.baseUrl}${req.path}`.startsWith('/api/admin/auth/');
    // A temporary password allows nothing but choosing a new one.
    if (u.must_change_password && !own) throw new HttpError(403, 'Choose a new password first', 'PASSWORD_CHANGE_REQUIRED');
    // When the owner requires it, an administrator without two-step sign-in can only set it up.
    if (!own && !u.two_factor && ADMIN_ROLES.includes(u.role) && (await db.value("SELECT value = 'true'::jsonb FROM settings WHERE key = 'twoFactorForAdmins'")))
      throw new HttpError(403, 'Set up two-step sign-in first', 'TWO_FACTOR_REQUIRED');
    next();
  } catch (e) {
    next(e);
  }
}

/** The permission is kept on the middleware, so the tests can check every route has one. */
export const requirePermission = (p: Permission) =>
  Object.assign((req: AuthedRequest, _res: Response, next: NextFunction) => (req.staff && can(req.staff.role, p) ? next() : next(forbidden())), {
    permission: p,
  });

export const actorOf = (req: AuthedRequest): Actor => ({ id: req.staff?.id ?? null, email: req.staff?.email ?? 'system', ip: req.ip });

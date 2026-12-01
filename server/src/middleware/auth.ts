import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { getDb, getSetting } from '../db/index.js';
import type { Actor } from '../lib/audit.js';
import { HttpError, forbidden } from '../lib/errors.js';
import { can, type Permission, type Role } from '../lib/permissions.js';

export const COOKIE_NAME = 'ims_session';

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  email: string | null;
  role: Role;
  is_active: number;
  token_version: number;
  must_change_password: number;
  /** 1 when the user signs in with a code from an authenticator app too (routes/auth.ts). */
  two_factor: number;
}

/** The columns of AuthUser, for queries that load a signed-in user. */
export const AUTH_USER_COLS =
  'id, username, full_name, email, role, is_active, token_version, must_change_password, (totp_enabled_at IS NOT NULL) AS two_factor';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

interface TokenPayload {
  sub: number;
  tv: number;
}

export function issueSession(res: Response, user: { id: number; token_version: number }) {
  const token = jwt.sign({ sub: user.id, tv: user.token_version } satisfies TokenPayload, config.jwtSecret, {
    expiresIn: `${config.sessionHours}h`,
  });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    maxAge: config.sessionHours * 3600 * 1000,
    path: '/',
  });
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

/** Verifies the session cookie and re-loads the user on every request so
 *  deactivation, role changes and password resets take effect immediately. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE_NAME] as string | undefined;
  if (!token) return next(new HttpError(401, 'Authentication required', 'UNAUTHENTICATED'));
  let payload: TokenPayload;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as unknown as TokenPayload;
  } catch {
    return next(new HttpError(401, 'Session expired, please sign in again', 'UNAUTHENTICATED'));
  }
  // Only what issueSession signs: no other kind of token (with an audience) counts as a session.
  if (typeof payload.sub !== 'number' || typeof payload.tv !== 'number' || 'aud' in payload)
    return next(new HttpError(401, 'Session expired, please sign in again', 'UNAUTHENTICATED'));
  let user: AuthUser | undefined;
  try {
    user = await getDb().get<AuthUser>(`SELECT ${AUTH_USER_COLS} FROM users WHERE id = ?`, payload.sub);
  } catch (e) {
    return next(e);
  }
  if (!user || !user.is_active || user.token_version !== payload.tv)
    return next(new HttpError(401, 'Session is no longer valid', 'UNAUTHENTICATED'));
  req.user = user;
  next();
}

/**
 * A temporary password (the built-in first password, or one an administrator set) only opens
 * the password change: /api/auth (me, change-password, logout) is mounted before this.
 */
export function requirePasswordChanged(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.must_change_password)
    return next(new HttpError(403, 'Change your temporary password to continue', 'PASSWORD_CHANGE_REQUIRED'));
  next();
}

/** Settings → Security: who must use two-step sign-in ('none', 'admins', or 'managers' = admins and managers). */
export const TWO_FACTOR_LEVELS = ['none', 'admins', 'managers'] as const;
export type TwoFactorLevel = (typeof TWO_FACTOR_LEVELS)[number];

export function twoFactorRequiredFor(role: Role, level: string): boolean {
  if (level === 'admins') return role === 'ADMIN';
  if (level === 'managers') return role === 'ADMIN' || role === 'MANAGER';
  return false;
}

/**
 * When two-step sign-in is required for the user's role and is not set up yet, the account can
 * only set it up (and sign out): /api/auth is mounted before this.
 */
export async function requireTwoFactorSetUp(req: Request, _res: Response, next: NextFunction) {
  const u = req.user;
  if (!u || u.two_factor || u.role === 'WAREHOUSE_USER') return next();
  try {
    if (twoFactorRequiredFor(u.role, await getSetting('two_factor_required')))
      return next(new HttpError(403, 'Set up two-step sign-in to continue', 'TWO_FACTOR_REQUIRED'));
  } catch (e) {
    return next(e);
  }
  next();
}

/** The permissions are kept on the middleware, so the tests can check every route has them. */
export function requirePermission(...permissions: Permission[]) {
  const check = (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Authentication required', 'UNAUTHENTICATED'));
    if (!permissions.every((p) => can(req.user!.role, p))) return next(forbidden());
    next();
  };
  return Object.assign(check, { permissions });
}

/**
 * Defence against cross-site requests, on top of the SameSite=Strict session cookie: a changing
 * request sent by a page of another origin (a sibling subdomain is "same-site" for cookies) is
 * refused. Programs that send no Origin (the desktop app's own calls, scripts) are not affected.
 */
export function sameOrigin(req: Request, _res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.get('origin');
  if (origin === undefined) return next();
  let host = '';
  try {
    host = new URL(origin).host;
  } catch {
    host = '';
  }
  if (!host || host !== req.get('host')) return next(new HttpError(403, 'Request from another site refused', 'CROSS_SITE'));
  next();
}

export function actorOf(req: Request): Actor {
  const u = req.user!;
  return {
    id: u.id,
    username: u.username,
    fullName: u.full_name,
    role: u.role,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  };
}

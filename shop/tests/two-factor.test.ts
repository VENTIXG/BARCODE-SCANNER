/**
 * Two-step sign-in for the shop's staff: RFC 6238 codes, set-up with a QR code, a ticket between
 * the password and the code, codes that work once, recovery codes, lockout, turning it off,
 * the owner requiring it for administrators, and resetting it for someone who lost the phone.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { base32Decode, base32Encode, hashRecoveryCode, hotp, stepAt, verifyTotp } from '../src/lib/totp.js';
import { login } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
const code = (secret: string, step = stepAt()) => hotp(base32Decode(secret), step);
const signIn = (email: string, password: string) => request(app).post('/api/admin/auth/login').send({ email, password });
const verify = (ticket: string, c: string) => request(app).post('/api/admin/auth/login/verify').send({ ticket, code: c });
const cookieOf = (res: request.Response) => ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? []).find((c) => c.startsWith('shop_session='));

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
});

describe('the codes (RFC 6238)', () => {
  it('match the RFC test vector', () => {
    const secret = Buffer.from('12345678901234567890');
    // T = 59 s → counter 1 → 94287082 (8 digits) → 287082 (6 digits).
    expect(hotp(secret, 1)).toBe('287082');
    expect(verifyTotp(base32Encode(secret), '287082', { now: 59_000 })).toBe(1);
  });

  it('base32 goes both ways', () => {
    const b = Buffer.from([0, 1, 2, 250, 255, 128, 64]);
    expect(base32Decode(base32Encode(b))).toEqual(b);
  });

  it('a code is accepted one step either side, once, and nothing else is', () => {
    const secret = base32Encode(Buffer.from('a-secret-of-20-bytes'));
    const now = 1_800_000_000_000;
    const s = stepAt(now);
    expect(verifyTotp(secret, code(secret, s - 1), { now })).toBe(s - 1);
    expect(verifyTotp(secret, code(secret, s + 1), { now })).toBe(s + 1);
    expect(verifyTotp(secret, code(secret, s + 2), { now })).toBeNull();
    expect(verifyTotp(secret, code(secret, s), { now, lastStep: s })).toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef', ' 12345']) expect(verifyTotp(secret, bad, { now })).toBeNull();
  });

  it('recovery codes ignore case, spaces and dashes', () => {
    expect(hashRecoveryCode('Abcd-EFGH 2345')).toBe(hashRecoveryCode('abcdefgh2345'));
  });
});

describe('setting it up and signing in', () => {
  let secret = '';
  let recovery: string[] = [];

  it('set-up needs the password; the secret is stored encrypted', async () => {
    expect((await owner.post('/api/admin/auth/two-factor/setup', { password: 'wrong' })).body.error.code).toBe('BAD_CREDENTIALS');
    const r = await owner.post('/api/admin/auth/two-factor/setup', { password: 'Owner-Passw0rd' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    secret = r.body.data.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(r.body.data.uri).toMatch(/^otpauth:\/\/totp\/.+\?secret=[A-Z2-7]+&issuer=/);
    expect(r.body.data.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(Buffer.from(r.body.data.qr.split(',')[1], 'base64').toString()).toContain('<svg');
    const stored = await getDb().value<string>("SELECT totp_secret_enc FROM users WHERE email = 'owner@example.com'");
    expect(stored).not.toContain(secret);
    // Not on yet: signing in still needs only the password.
    expect((await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.secondStep).toBeUndefined();
  });

  it('a wrong first code does not turn it on; the right one does, and other sessions end', async () => {
    const other = await login(app, 'owner@example.com', 'Owner-Passw0rd');
    expect((await owner.post('/api/admin/auth/two-factor/enable', { code: '000000' })).body.error.code).toBe('BAD_CODE');
    const r = await owner.post('/api/admin/auth/two-factor/enable', { code: code(secret) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    recovery = r.body.data.recoveryCodes;
    expect(recovery).toHaveLength(10);
    expect(new Set(recovery).size).toBe(10);
    expect((await owner.get('/api/admin/auth/me')).body.data).toMatchObject({ twoFactor: true, recoveryCodesLeft: 10 });
    expect((await other.get('/api/admin/auth/me')).status).toBe(401);
    expect(JSON.stringify(await getDb().value("SELECT recovery_codes FROM users WHERE email = 'owner@example.com'"))).not.toContain(recovery[0]);
  });

  it('the password alone now gives a ticket, not a session', async () => {
    const r = await signIn('owner@example.com', 'Owner-Passw0rd');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ secondStep: true });
    expect(cookieOf(r)).toBeUndefined();
    // The ticket is not a session.
    expect((await request(app).get('/api/admin/auth/me').set('Cookie', `shop_session=${r.body.data.ticket}`)).status).toBe(401);
  });

  it('the code completes the sign-in, and cannot be used twice', async () => {
    // The step after the one used to turn it on (still within the accepted window).
    const c = code(secret, stepAt() + 1);
    const t1 = (await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.ticket;
    const ok = await verify(t1, c);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(cookieOf(ok)).toBeTruthy();
    const t2 = (await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.ticket;
    expect((await verify(t2, c)).body.error.code).toBe('BAD_CODE');
  });

  it('a recovery code works once', async () => {
    const t1 = (await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.ticket;
    const ok = await verify(t1, recovery[0].toUpperCase());
    expect(ok.status).toBe(200);
    const t2 = (await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.ticket;
    expect((await verify(t2, recovery[0])).body.error.code).toBe('BAD_CODE');
    owner = await (async () => {
      const t = (await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.ticket;
      const agent = request.agent(app);
      expect((await agent.post('/api/admin/auth/login/verify').send({ ticket: t, code: recovery[1] })).status).toBe(200);
      return {
        ...owner,
        agent,
        get: (p: string) => agent.get(p),
        post: (p: string, b?: unknown) => agent.post(p).set('x-shop-csrf', '1').send(b as object),
        patch: (p: string, b?: unknown) => agent.patch(p).set('x-shop-csrf', '1').send(b as object),
        put: (p: string, b?: unknown) => agent.put(p).set('x-shop-csrf', '1').send(b as object),
      };
    })();
    expect((await owner.get('/api/admin/auth/me')).body.data.recoveryCodesLeft).toBe(8);
  });

  it('a forged or stale ticket is refused', async () => {
    const forged = jwt.sign({ sub: '1', tv: 99 }, config.jwtSecret, { algorithm: 'HS256', audience: 'staff-second-step', expiresIn: '5m' });
    expect((await verify(forged, '123456')).body.error.code).toBe('TICKET_EXPIRED');
    const session = jwt.sign({ sub: '1', tv: 0 }, config.jwtSecret, { algorithm: 'HS256', audience: 'staff' });
    expect((await verify(session, '123456')).body.error.code).toBe('TICKET_EXPIRED');
    const expired = jwt.sign({ sub: '1', tv: 0, exp: Math.floor(Date.now() / 1000) - 10 }, config.jwtSecret, { algorithm: 'HS256', audience: 'staff-second-step' });
    expect((await verify(expired, '123456')).body.error.code).toBe('TICKET_EXPIRED');
  });

  it('new recovery codes need the password and replace the old ones', async () => {
    expect((await owner.post('/api/admin/auth/two-factor/recovery-codes', { password: 'nope' })).body.error.code).toBe('BAD_CREDENTIALS');
    const r = await owner.post('/api/admin/auth/two-factor/recovery-codes', { password: 'Owner-Passw0rd' });
    expect(r.body.data.recoveryCodes).toHaveLength(10);
    const t = (await signIn('owner@example.com', 'Owner-Passw0rd')).body.data.ticket;
    expect((await verify(t, recovery[2])).body.error.code).toBe('BAD_CODE');
    recovery = r.body.data.recoveryCodes;
  });

  it('guessing codes locks the account like guessing passwords', async () => {
    await owner.post('/api/admin/users', { email: 'guess@example.com', fullName: 'G', role: 'ADMIN', password: 'Temp-pass-123' });
    const g = await login(app, 'guess@example.com', 'Temp-pass-123');
    await g.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Guess-pass-1234' });
    const g2 = await login(app, 'guess@example.com', 'Guess-pass-1234');
    const s = (await g2.post('/api/admin/auth/two-factor/setup', { password: 'Guess-pass-1234' })).body.data.secret;
    expect((await g2.post('/api/admin/auth/two-factor/enable', { code: code(s) })).status).toBe(200);
    const t = (await signIn('guess@example.com', 'Guess-pass-1234')).body.data.ticket;
    for (let i = 0; i < 5; i++) expect((await verify(t, String(100000 + i))).body.error.code).toBe('BAD_CODE');
    expect((await verify(t, code(s, stepAt() + 1))).body.error.code).toBe('LOCKED');
    await getDb().run("UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE email = 'guess@example.com'");
  });

  it('turning it off needs the password; then the password alone is enough again', async () => {
    expect((await owner.post('/api/admin/auth/two-factor/disable', { password: 'nope' })).body.error.code).toBe('BAD_CREDENTIALS');
    expect((await owner.post('/api/admin/auth/two-factor/disable', { password: 'Owner-Passw0rd' })).status).toBe(200);
    const r = await signIn('owner@example.com', 'Owner-Passw0rd');
    expect(cookieOf(r)).toBeTruthy();
    expect(await getDb().value("SELECT totp_secret_enc FROM users WHERE email = 'owner@example.com'")).toBeNull();
  });
});

describe('the owner requires it for administrators', () => {
  it('only an administrator who uses it can require it (otherwise they would lock themselves out)', async () => {
    owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
    const refused = await owner.put('/api/admin/settings', { twoFactorForAdmins: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('TWO_FACTOR_SELF_FIRST');
    expect((await owner.put('/api/admin/settings', { twoFactorForAdmins: false })).status).toBe(200);
    const s = (await owner.post('/api/admin/auth/two-factor/setup', { password: 'Owner-Passw0rd' })).body.data.secret;
    expect((await owner.post('/api/admin/auth/two-factor/enable', { code: code(s) })).status).toBe(200);
    expect((await owner.put('/api/admin/settings', { twoFactorForAdmins: true })).status).toBe(200);
  });

  it('an administrator without it can only set it up; other staff are not affected', async () => {
    await owner.post('/api/admin/users', { email: 'orders@example.com', fullName: 'O', role: 'ORDER_MANAGER', password: 'Temp-pass-123' });
    const o = await login(app, 'orders@example.com', 'Temp-pass-123');
    await o.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Orders-pass-1234' });
    const orders = await login(app, 'orders@example.com', 'Orders-pass-1234');
    await owner.post('/api/admin/users', { email: 'admin2@example.com', fullName: 'A2', role: 'ADMIN', password: 'Temp-pass-123' });
    const a = await login(app, 'admin2@example.com', 'Temp-pass-123');
    await a.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Admin2-pass-1234' });
    const admin2 = await login(app, 'admin2@example.com', 'Admin2-pass-1234');
    const blocked = await admin2.get('/api/admin/dashboard');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    expect((await admin2.get('/api/admin/auth/me')).body.data).toMatchObject({ twoFactor: false, twoFactorRequired: true });
    expect((await orders.get('/api/admin/orders')).status).toBe(200);
    // Setting it up opens the admin again.
    const s = (await admin2.post('/api/admin/auth/two-factor/setup', { password: 'Admin2-pass-1234' })).body.data.secret;
    expect((await admin2.post('/api/admin/auth/two-factor/enable', { code: code(s) })).status).toBe(200);
    expect((await admin2.get('/api/admin/dashboard')).status).toBe(200);
    // While it is required, it cannot be turned off.
    const off = await admin2.post('/api/admin/auth/two-factor/disable', { password: 'Admin2-pass-1234' });
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe('TWO_FACTOR_MANDATORY');
  });

  it('an administrator resets it for someone who lost the phone: their sessions end', async () => {
    const victim = await getDb().value<number>("SELECT id FROM users WHERE email = 'guess@example.com'");
    const g = await (async () => {
      const t = (await signIn('guess@example.com', 'Guess-pass-1234')).body.data.ticket;
      expect(t).toBeTruthy();
      return t;
    })();
    expect(g).toBeTruthy();
    expect((await owner.post(`/api/admin/users/${victim}/reset-two-factor`)).status).toBe(200);
    expect((await owner.get('/api/admin/users')).body.data.find((u: { id: number }) => u.id === victim).two_factor).toBe(false);
    expect((await verify(g, '123456')).body.error.code).toBe('TICKET_EXPIRED');
    const me = (await owner.get('/api/admin/auth/me')).body.data.id;
    expect((await owner.post(`/api/admin/users/${me}/reset-two-factor`)).status).toBe(400);
    await owner.put('/api/admin/settings', { twoFactorForAdmins: false });
  });
});

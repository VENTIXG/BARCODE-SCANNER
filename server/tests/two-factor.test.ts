/**
 * Two-step sign-in in the warehouse app: RFC 6238 codes, set-up with a QR code, a ticket between
 * the password and the code (never usable as a session), codes that work once, recovery codes,
 * locking after wrong codes, turning it off, requiring it for a role, an administrator resetting
 * it for someone who lost the phone, and backups that keep it working.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { getDb, initDb } from '../src/db/index.js';
import { dumpTables, loadTables } from '../src/db/dump.js';
import { decrypt, encrypt } from '../src/lib/secrets.js';
import { base32Decode, base32Encode, hashRecoveryCode, hotp, newRecoveryCodes, otpauthUri, stepAt, verifyTotp } from '../src/lib/totp.js';
import { addUser } from './users.js';

const app = createApp();
const admin = request.agent(app);
const code = (secret: string, step = stepAt()) => hotp(base32Decode(secret), step);
const signIn = (username: string, password: string, agent: request.Agent | ReturnType<typeof request> = request(app)) =>
  (agent as request.Agent).post('/api/auth/login').send({ username, password });
const verify = (ticket: string, c: string, agent: request.Agent | ReturnType<typeof request> = request(app)) =>
  (agent as request.Agent).post('/api/auth/login/verify').send({ ticket, code: c });
const cookieOf = (res: request.Response) =>
  ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? []).find((c) => c.startsWith('ims_session='));
const userId = async (username: string) => (await getDb().value<number>('SELECT id FROM users WHERE username = ?', username))!;
/** Codes of steps already used are refused: lets one test sign in several times in 30 seconds. */
const forgetLastStep = (username: string) => getDb().run('UPDATE users SET totp_last_step = NULL WHERE username = ?', username);

/** A user with two-step sign-in on: their agent (signed in), secret and recovery codes. */
async function withTwoFactor(username: string, role: string, password: string) {
  const agent = request.agent(app);
  await addUser(admin, agent, { username, role, password });
  const setup = await agent.post('/api/auth/two-factor/setup').send({ password });
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  const on = await agent.post('/api/auth/two-factor/enable').send({ code: code(setup.body.data.secret) });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  return { agent, secret: setup.body.data.secret as string, recovery: on.body.data.recoveryCodes as string[] };
}

beforeAll(async () => {
  await initDb();
  expect((await admin.post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).status).toBe(200);
});

describe('the codes (RFC 6238) and the stored secrets', () => {
  it('match the RFC test vector', () => {
    const secret = Buffer.from('12345678901234567890');
    // T = 59 s → counter 1 → 94287082 (8 digits) → 287082 (6 digits).
    expect(hotp(secret, 1)).toBe('287082');
    expect(verifyTotp(base32Encode(secret), '287082', { now: 59_000 })).toBe(1);
    // T = 1111111109 s → 07081804 → 081804.
    expect(hotp(secret, Math.floor(1111111109 / 30))).toBe('081804');
  });

  it('accept one step either side, once, and nothing else', () => {
    const secret = base32Encode(Buffer.from('a-secret-of-20-bytes'));
    const now = 1_800_000_000_000;
    const s = stepAt(now);
    expect(verifyTotp(secret, code(secret, s), { now })).toBe(s);
    expect(verifyTotp(secret, code(secret, s - 1), { now })).toBe(s - 1);
    expect(verifyTotp(secret, code(secret, s + 1), { now })).toBe(s + 1);
    expect(verifyTotp(secret, code(secret, s - 2), { now })).toBeNull();
    expect(verifyTotp(secret, code(secret, s + 2), { now })).toBeNull();
    expect(verifyTotp(secret, code(secret, s), { now, lastStep: s })).toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef', ' 12345', '12345\n']) expect(verifyTotp(secret, bad, { now })).toBeNull();
  });

  it('recovery codes: ten different ones, typed in any case, with or without dashes and spaces', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
    expect(hashRecoveryCode('Abcd-EFGH 2345')).toBe(hashRecoveryCode('abcdefgh2345'));
    expect(hashRecoveryCode('abcd-efgh-2345')).not.toBe(hashRecoveryCode('abcd-efgh-2346'));
  });

  it('the address for the app names the company and the user, with the secret', () => {
    const uri = otpauthUri('Acme – Warehouse', 'maria', 'JBSWY3DPEHPK3PXP');
    expect(uri).toMatch(/^otpauth:\/\/totp\/Acme%20%E2%80%93%20Warehouse%3Amaria\?/);
    expect(new URL(uri).searchParams.get('secret')).toBe('JBSWY3DPEHPK3PXP');
    expect(new URL(uri).searchParams.get('digits')).toBe('6');
  });

  it('secrets are encrypted with a fresh nonce; tampering or another format is detected', () => {
    const a = encrypt('JBSWY3DPEHPK3PXP');
    const b = encrypt('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(a).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decrypt(a)).toBe('JBSWY3DPEHPK3PXP');
    const raw = Buffer.from(a.slice(3), 'base64');
    raw[raw.length - 1] ^= 1;
    expect(decrypt(`v1:${raw.toString('base64')}`)).toBeNull();
    for (const bad of ['', 'v1:', 'v1:AAAA', 'JBSWY3DPEHPK3PXP', `v2:${a.slice(3)}`]) expect(decrypt(bad)).toBeNull();
  });
});

describe('setting it up and signing in', () => {
  let secret = '';
  let recovery: string[] = [];
  const me = request.agent(app);

  beforeAll(async () => {
    await addUser(admin, me, { username: 'tf_maria', role: 'MANAGER', password: 'Maria-pass-123' });
  });

  it('set-up needs the password; the secret is stored encrypted; nothing changes until the first code', async () => {
    expect((await me.post('/api/auth/two-factor/setup').send({ password: 'wrong' })).body.error.code).toBe('BAD_PASSWORD');
    const r = await me.post('/api/auth/two-factor/setup').send({ password: 'Maria-pass-123' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    secret = r.body.data.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(r.body.data.uri).toMatch(/^otpauth:\/\/totp\/Warehouse%20IMS%3Atf_maria\?secret=[A-Z2-7]+&issuer=/);
    expect(r.body.data.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(Buffer.from(r.body.data.qr.split(',')[1], 'base64').toString()).toContain('<svg');
    const stored = await getDb().value<string>("SELECT totp_secret_enc FROM users WHERE username = 'tf_maria'");
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain(secret);
    expect(decrypt(stored!)).toBe(secret);
    // Not on yet: signing in still needs only the password.
    const plain = await signIn('tf_maria', 'Maria-pass-123');
    expect(plain.body.data.secondStep).toBeUndefined();
    expect(cookieOf(plain)).toBeTruthy();
  });

  it('a wrong first code does not turn it on; the right one does, and the other sessions end', async () => {
    const other = request.agent(app);
    expect((await signIn('tf_maria', 'Maria-pass-123', other)).status).toBe(200);
    expect((await me.post('/api/auth/two-factor/enable').send({ code: '000000' })).body.error.code).toBe('BAD_CODE');
    expect((await me.post('/api/auth/two-factor/enable').send({ code: 'abcdef' })).status).toBe(400);
    const r = await me.post('/api/auth/two-factor/enable').send({ code: code(secret) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    recovery = r.body.data.recoveryCodes;
    expect(recovery).toHaveLength(10);
    // This session continues (a new cookie), the other one ended.
    expect(cookieOf(r)).toBeTruthy();
    expect((await me.get('/api/auth/me')).body.data).toMatchObject({ twoFactor: true, recoveryCodesLeft: 10, twoFactorRequired: false });
    expect((await other.get('/api/auth/me')).status).toBe(401);
    // Only hashes are stored.
    const stored = await getDb().value<string>("SELECT recovery_codes FROM users WHERE username = 'tf_maria'");
    for (const c of recovery) expect(stored).not.toContain(c);
    expect(JSON.parse(stored!)).toEqual(recovery.map(hashRecoveryCode));
  });

  it('cannot be set up twice', async () => {
    expect((await me.post('/api/auth/two-factor/setup').send({ password: 'Maria-pass-123' })).body.error.code).toBe('TWO_FACTOR_ON');
    expect((await me.post('/api/auth/two-factor/enable').send({ code: code(secret) })).body.error.code).toBe('TWO_FACTOR_ON');
  });

  it('the password alone now gives a ticket, not a session', async () => {
    const r = await signIn('tf_maria', 'Maria-pass-123');
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ secondStep: true, ticket: expect.any(String) });
    expect(cookieOf(r)).toBeUndefined();
    // The ticket used as a session cookie opens nothing.
    for (const path of ['/api/auth/me', '/api/products', '/api/dashboard'])
      expect((await request(app).get(path).set('Cookie', `ims_session=${r.body.data.ticket}`)).status).toBe(401);
    // A wrong password still gets the same answer as before.
    expect((await signIn('tf_maria', 'wrong-password')).body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('the code completes the sign-in, and the same code cannot be used twice', async () => {
    // The step after the one that turned it on (still inside the accepted window).
    const c = code(secret, stepAt() + 1);
    const t1 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    const ok = await verify(t1, c);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({ username: 'tf_maria', twoFactor: true });
    expect(cookieOf(ok)).toBeTruthy();
    const t2 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    expect((await verify(t2, c)).body.error.code).toBe('BAD_CODE');
    const log = await getDb().all<{ action: string; description: string }>(
      "SELECT action, description FROM audit_logs WHERE username = 'tf_maria' AND action LIKE 'AUTH.LOGIN%' ORDER BY id DESC LIMIT 2",
    );
    expect(log[0]).toMatchObject({ action: 'AUTH.LOGIN_FAILED', description: expect.stringContaining('Wrong sign-in code') });
    expect(log[1]).toMatchObject({ action: 'AUTH.LOGIN', description: expect.stringContaining('authenticator app') });
  });

  it('a recovery code works once, typed in capitals too', async () => {
    const t1 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    expect((await verify(t1, recovery[0].toUpperCase())).status).toBe(200);
    const t2 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    expect((await verify(t2, recovery[0])).body.error.code).toBe('BAD_CODE');
    const t3 = (await signIn('tf_maria', 'Maria-pass-123', me)).body.data.ticket;
    expect((await verify(t3, recovery[1].replace(/-/g, ' '), me)).status).toBe(200);
    expect((await me.get('/api/auth/me')).body.data.recoveryCodesLeft).toBe(8);
  });

  it('forged, stale and expired tickets are refused', async () => {
    const id = await userId('tf_maria');
    const tv = (await getDb().value<number>('SELECT token_version FROM users WHERE id = ?', id))!;
    // Signed with the session key (known to an attacker who stole it, not the ticket key).
    const withSessionKey = jwt.sign({ sub: String(id), tv }, config.jwtSecret, { algorithm: 'HS256', audience: 'ims-second-step', expiresIn: '5m' });
    expect((await verify(withSessionKey, code(secret))).body.error.code).toBe('TICKET_EXPIRED');
    // A session cookie is not a ticket.
    const session = jwt.sign({ sub: id, tv }, config.jwtSecret, { algorithm: 'HS256' });
    expect((await verify(session, code(secret))).body.error.code).toBe('TICKET_EXPIRED');
    // Not a JWT at all, or an unsigned one.
    expect((await verify('x'.repeat(40), code(secret))).body.error.code).toBe('TICKET_EXPIRED');
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: String(id), tv, aud: 'ims-second-step' })).toString('base64url')}.`;
    expect((await verify(none, code(secret))).body.error.code).toBe('TICKET_EXPIRED');
    // A real ticket stops working when the sessions of the user are ended (new token version).
    const t = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    await getDb().run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', id);
    expect((await verify(t, code(secret))).body.error.code).toBe('TICKET_EXPIRED');
    // Extra fields are refused.
    const t2 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    expect((await request(app).post('/api/auth/login/verify').send({ ticket: t2, code: '123456', username: 'admin' })).status).toBe(400);
  });

  it('a session token with an audience, or a text user id, is not a session', async () => {
    const id = await userId('tf_maria');
    const tv = (await getDb().value<number>('SELECT token_version FROM users WHERE id = ?', id))!;
    const withAudience = jwt.sign({ sub: id, tv }, config.jwtSecret, { algorithm: 'HS256', audience: 'ims-second-step' });
    expect((await request(app).get('/api/auth/me').set('Cookie', `ims_session=${withAudience}`)).status).toBe(401);
    const textId = jwt.sign({ sub: String(id), tv }, config.jwtSecret, { algorithm: 'HS256' });
    expect((await request(app).get('/api/auth/me').set('Cookie', `ims_session=${textId}`)).status).toBe(401);
    const real = jwt.sign({ sub: id, tv }, config.jwtSecret, { algorithm: 'HS256' });
    expect((await request(app).get('/api/auth/me').set('Cookie', `ims_session=${real}`)).status).toBe(200);
  });

  it('new recovery codes need the password and replace the old ones', async () => {
    const fresh = request.agent(app);
    await forgetLastStep('tf_maria');
    const t = (await signIn('tf_maria', 'Maria-pass-123', fresh)).body.data.ticket;
    expect((await verify(t, code(secret), fresh)).status).toBe(200);
    expect((await fresh.post('/api/auth/two-factor/recovery-codes').send({ password: 'nope' })).body.error.code).toBe('BAD_PASSWORD');
    const r = await fresh.post('/api/auth/two-factor/recovery-codes').send({ password: 'Maria-pass-123' });
    expect(r.body.data.recoveryCodes).toHaveLength(10);
    const t2 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    expect((await verify(t2, recovery[2])).body.error.code).toBe('BAD_CODE');
    recovery = r.body.data.recoveryCodes;
    const t3 = (await signIn('tf_maria', 'Maria-pass-123')).body.data.ticket;
    expect((await verify(t3, recovery[0])).status).toBe(200);
  });

  it('turning it off needs the password; then the password alone is enough again', async () => {
    const fresh = request.agent(app);
    const t = (await signIn('tf_maria', 'Maria-pass-123', fresh)).body.data.ticket;
    expect((await verify(t, recovery[1], fresh)).status).toBe(200);
    expect((await fresh.post('/api/auth/two-factor/disable').send({ password: 'nope' })).body.error.code).toBe('BAD_PASSWORD');
    expect((await fresh.post('/api/auth/two-factor/disable').send({ password: 'Maria-pass-123' })).status).toBe(200);
    expect((await fresh.get('/api/auth/me')).body.data).toMatchObject({ twoFactor: false, recoveryCodesLeft: null });
    const r = await signIn('tf_maria', 'Maria-pass-123');
    expect(cookieOf(r)).toBeTruthy();
    const row = await getDb().get("SELECT totp_secret_enc, totp_enabled_at, recovery_codes FROM users WHERE username = 'tf_maria'");
    expect(row).toEqual({ totp_secret_enc: null, totp_enabled_at: null, recovery_codes: '[]' });
    expect((await fresh.post('/api/auth/two-factor/disable').send({ password: 'Maria-pass-123' })).body.error.code).toBe('TWO_FACTOR_OFF');
    expect((await fresh.post('/api/auth/two-factor/recovery-codes').send({ password: 'Maria-pass-123' })).body.error.code).toBe('TWO_FACTOR_OFF');
    expect((await fresh.post('/api/auth/two-factor/enable').send({ code: '123456' })).body.error.code).toBe('TWO_FACTOR_NOT_STARTED');
  });
});

describe('guessing codes', () => {
  it('five wrong codes stop the codes of the account for 15 minutes, even the right one', async () => {
    const { secret } = await withTwoFactor('tf_guess', 'WAREHOUSE_USER', 'Guess-pass-123');
    const t = (await signIn('tf_guess', 'Guess-pass-123')).body.data.ticket;
    for (let i = 0; i < 5; i++) expect((await verify(t, String(100000 + i))).body.error.code).toBe('BAD_CODE');
    const locked = await verify(t, code(secret, stepAt() + 1));
    expect(locked.status).toBe(401);
    expect(locked.body.error.code).toBe('CODES_LOCKED');
    const until = await getDb().value<string>("SELECT codes_locked_until FROM users WHERE username = 'tf_guess'");
    expect(new Date(until!).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    // A wrong code during the lock does not extend it, and the password step still answers the same.
    expect((await signIn('tf_guess', 'Guess-pass-123')).body.data.secondStep).toBe(true);
    // After the lock: the right code works, and the count starts again.
    await getDb().run("UPDATE users SET codes_locked_until = '2000-01-01T00:00:00.000Z' WHERE username = 'tf_guess'");
    const ok = await verify((await signIn('tf_guess', 'Guess-pass-123')).body.data.ticket, code(secret, stepAt() + 1));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await getDb().get("SELECT failed_codes, codes_locked_until FROM users WHERE username = 'tf_guess'")).toEqual({ failed_codes: 0, codes_locked_until: null });
  });

  it('a disabled account gets no session from a ticket it already had', async () => {
    const { secret } = await withTwoFactor('tf_leaver', 'WAREHOUSE_USER', 'Leaver-pass-123');
    const t = (await signIn('tf_leaver', 'Leaver-pass-123')).body.data.ticket;
    await getDb().run("UPDATE users SET is_active = 0 WHERE username = 'tf_leaver'");
    expect((await verify(t, code(secret, stepAt() + 1))).body.error.code).toBe('TICKET_EXPIRED');
  });

  it('a temporary password is changed before two-step sign-in can be set up', async () => {
    const agent = request.agent(app);
    expect((await admin.post('/api/users').send({ username: 'tf_new', fullName: 'New', role: 'MANAGER', password: 'Temp-pass-123', isActive: true })).status).toBe(201);
    expect((await signIn('tf_new', 'Temp-pass-123', agent)).status).toBe(200);
    expect((await agent.post('/api/auth/two-factor/setup').send({ password: 'Temp-pass-123' })).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('the secret unreadable after moving to a server with another key: recovery codes still work', async () => {
    const { recovery } = await withTwoFactor('tf_moved', 'MANAGER', 'Moved-pass-123');
    await getDb().run("UPDATE users SET totp_secret_enc = ? WHERE username = 'tf_moved'", `v1:${Buffer.alloc(40, 7).toString('base64')}`);
    const t = (await signIn('tf_moved', 'Moved-pass-123')).body.data.ticket;
    expect((await verify(t, '123456')).body.error.code).toBe('BAD_CODE');
    expect((await verify(t, recovery[0])).status).toBe(200);
  });
});

describe('requiring it for a role', () => {
  let managerAgent: request.Agent;
  let workerAgent: request.Agent;

  beforeAll(async () => {
    managerAgent = request.agent(app);
    workerAgent = request.agent(app);
    await addUser(admin, managerAgent, { username: 'tf_manager', role: 'MANAGER', password: 'Manager-pass-123' });
    await addUser(admin, workerAgent, { username: 'tf_worker', role: 'WAREHOUSE_USER', password: 'Worker-pass-123' });
  });

  it('cannot be required by an administrator who does not use it (they would lock themselves out)', async () => {
    const r = await admin.put('/api/settings').send({ two_factor_required: 'admins' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('TWO_FACTOR_SELF_FIRST');
    expect((await admin.put('/api/settings').send({ two_factor_required: 'everyone' })).status).toBe(400);
    expect((await admin.put('/api/settings').send({ two_factor_required: 'none' })).status).toBe(200);
  });

  it('admins: an administrator without it can only set it up; managers and warehouse staff are not affected', async () => {
    const second = request.agent(app);
    await addUser(admin, second, { username: 'tf_admin2', role: 'ADMIN', password: 'Admin2-pass-123' });
    // The acting administrator sets it up first.
    const s = (await admin.post('/api/auth/two-factor/setup').send({ password: 'admin123' })).body.data.secret;
    expect((await admin.post('/api/auth/two-factor/enable').send({ code: code(s) })).status).toBe(200);
    expect((await admin.put('/api/settings').send({ two_factor_required: 'admins' })).status).toBe(200);

    const blocked = await second.get('/api/products');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    expect((await second.post('/api/products').send({ sku: 'X', name: 'X' })).body.error.code).toBe('TWO_FACTOR_REQUIRED');
    expect((await second.get('/api/auth/me')).body.data).toMatchObject({ twoFactor: false, twoFactorRequired: true });
    expect((await managerAgent.get('/api/products')).status).toBe(200);
    expect((await workerAgent.get('/api/products')).status).toBe(200);
    expect((await admin.get('/api/products')).status).toBe(200);

    // Setting it up opens the app again.
    const s2 = (await second.post('/api/auth/two-factor/setup').send({ password: 'Admin2-pass-123' })).body.data.secret;
    expect((await second.post('/api/auth/two-factor/enable').send({ code: code(s2) })).status).toBe(200);
    expect((await second.get('/api/products')).status).toBe(200);
    // While it is required, it cannot be turned off.
    const off = await second.post('/api/auth/two-factor/disable').send({ password: 'Admin2-pass-123' });
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe('TWO_FACTOR_MANDATORY');
  });

  it('managers: managers too, warehouse staff never', async () => {
    expect((await admin.put('/api/settings').send({ two_factor_required: 'managers' })).status).toBe(200);
    expect((await managerAgent.get('/api/products')).body.error.code).toBe('TWO_FACTOR_REQUIRED');
    expect((await managerAgent.get('/api/auth/me')).body.data.twoFactorRequired).toBe(true);
    expect((await workerAgent.get('/api/products')).status).toBe(200);
    expect((await workerAgent.get('/api/auth/me')).body.data.twoFactorRequired).toBe(false);
    expect((await admin.put('/api/settings').send({ two_factor_required: 'none' })).status).toBe(200);
    expect((await managerAgent.get('/api/products')).status).toBe(200);
  });
});

describe('an administrator resets it for someone who lost the phone', () => {
  it('turns it off and ends their sessions; their pending ticket stops working', async () => {
    const { agent, secret } = await withTwoFactor('tf_lost', 'MANAGER', 'Lost-pass-123');
    const id = await userId('tf_lost');
    const ticket = (await signIn('tf_lost', 'Lost-pass-123')).body.data.ticket;
    const r = await admin.post(`/api/users/${id}/reset-two-factor`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ username: 'tf_lost', two_factor: 0 });
    expect((await admin.get('/api/users')).body.data.find((u: { id: number }) => u.id === id).two_factor).toBe(0);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    expect((await verify(ticket, code(secret, stepAt() + 1))).body.error.code).toBe('TICKET_EXPIRED');
    expect(cookieOf(await signIn('tf_lost', 'Lost-pass-123'))).toBeTruthy();
    const log = await getDb().get<{ username: string; description: string }>(
      "SELECT username, description FROM audit_logs WHERE action = 'USER.TWO_FACTOR_RESET' ORDER BY id DESC LIMIT 1",
    );
    expect(log).toMatchObject({ username: 'admin', description: expect.stringContaining('tf_lost') });
  });

  it('not for yourself, not twice, not for someone unknown, and only by administrators', async () => {
    const self = await userId('admin');
    expect((await admin.post(`/api/users/${self}/reset-two-factor`)).body.error.code).toBe('OWN_ACCOUNT');
    const lost = await userId('tf_lost');
    expect((await admin.post(`/api/users/${lost}/reset-two-factor`)).body.error.code).toBe('TWO_FACTOR_OFF');
    expect((await admin.post('/api/users/999999/reset-two-factor')).status).toBe(404);
    expect((await admin.post('/api/users/abc/reset-two-factor')).status).toBe(400);
    const manager = request.agent(app);
    await addUser(admin, manager, { username: 'tf_nosy', role: 'MANAGER', password: 'Nosy-pass-123' });
    await withTwoFactor('tf_target', 'WAREHOUSE_USER', 'Target-pass-123');
    expect((await manager.post(`/api/users/${await userId('tf_target')}/reset-two-factor`)).status).toBe(403);
    expect((await request(app).post(`/api/users/${await userId('tf_target')}/reset-two-factor`)).status).toBe(401);
  });
});

describe('backups', () => {
  it('a restored backup keeps two-step sign-in working (same server key)', async () => {
    const { secret, recovery } = await withTwoFactor('tf_backup', 'MANAGER', 'Backup-pass-123');
    const { tables } = await dumpTables(getDb());
    // The backup holds the secret encrypted and the recovery codes hashed.
    const row = (tables.users as Record<string, unknown>[]).find((u) => u.username === 'tf_backup')!;
    expect(String(row.totp_secret_enc)).toMatch(/^v1:/);
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(recovery[0]);
    await getDb().run("UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, recovery_codes = '[]' WHERE username = 'tf_backup'");
    await getDb().tx((t) => loadTables(t, tables));
    await forgetLastStep('tf_backup');
    const t = (await signIn('tf_backup', 'Backup-pass-123')).body.data.ticket;
    expect(t).toBeTruthy();
    expect((await verify(t, code(secret))).status).toBe(200);
    const t2 = (await signIn('tf_backup', 'Backup-pass-123')).body.data.ticket;
    expect((await verify(t2, recovery[3])).status).toBe(200);
  });
});

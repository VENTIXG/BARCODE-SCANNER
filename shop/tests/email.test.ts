/**
 * Real e-mail: the mail server set in the admin (checked before it is saved, password kept
 * encrypted and never shown), the sending queue (sent within seconds, retried when the server
 * is down or busy, given up with a notification when refused for good or too old), messages
 * sent again from the admin, and the server environment winning over the admin.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { processEmailQueue, resetQueuePause, sendEmail } from '../src/lib/email.js';
import { explain } from '../src/lib/mailer.js';
import { login } from './helpers.js';
import { fakeSmtp } from './fakeSmtp.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
const PUBLIC = 'https://shop.example.gr';
const ACCOUNT = { user: 'shop@mail.example.gr', pass: 'σωστός-κωδικός-1' };
const server = (over: Record<string, unknown> = {}) => ({
  host: '127.0.0.1',
  port: smtp.port,
  security: 'none',
  username: ACCOUNT.user,
  password: ACCOUNT.pass,
  fromAddress: 'shop@mail.example.gr',
  fromName: '',
  ...over,
});
const lastEmail = () => getDb().get('SELECT * FROM emails ORDER BY id DESC LIMIT 1');
const run = () => processEmailQueue(getDb());

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  smtp = await fakeSmtp({ auth: ACCOUNT });
});

afterAll(async () => {
  await smtp.close();
});

beforeEach(() => resetQueuePause());

describe('no mail server set', () => {
  it('messages are kept in the admin only, never reported as sent', async () => {
    await getDb().tx((t) => sendEmail(t, 'a@example.com', 'password_reset', { link: '/account/reset?token=x' }));
    expect(await lastEmail()).toMatchObject({ status: 'captured', attempts: 0 });
    expect(await run()).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect(smtp.received).toHaveLength(0);
    const view = (await owner.get('/api/admin/email-settings')).body.data;
    expect(view).toMatchObject({ configured: false, source: null, passwordSaved: false });
  });
});

describe('setting the mail server in the admin', () => {
  it('needs the public address first (links in e-mails)', async () => {
    const r = await owner.put('/api/admin/email-settings', server());
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('NO_PUBLIC_URL');
    expect((await owner.put('/api/admin/settings', { publicUrl: PUBLIC, storeName: 'Κατάστημα Δοκιμής', storeEmail: 'info@example.gr' })).status).toBe(200);
  });

  it('wrong values are explained and nothing is saved', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ password: 'λάθος' }, 'SMTP_AUTH'],
      [{ port: 1 }, 'SMTP_UNREACHABLE'],
      [{ host: 'mail.example.com' }, 'SMTP_PLAINTEXT_PASSWORD'],
      [{ password: '' }, 'SMTP_NO_PASSWORD'],
      [{ host: 'not a host' }, 'VALIDATION_ERROR'],
    ];
    for (const [over, code] of cases) {
      const r = await owner.put('/api/admin/email-settings', server(over));
      expect(r.status, `${code} ${JSON.stringify(r.body)}`).toBe(400);
      expect(r.body.error.code).toBe(code);
    }
    expect((await owner.get('/api/admin/email-settings')).body.data.configured).toBe(false);
  });

  it('the right values are saved; the password is stored encrypted and never sent back', async () => {
    const r = await owner.put('/api/admin/email-settings', server());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ configured: true, source: 'settings', host: '127.0.0.1', passwordSaved: true, passwordUnreadable: false, publicUrl: PUBLIC });
    expect(JSON.stringify(r.body)).not.toContain(ACCOUNT.pass);
    expect(await getDb().value("SELECT value_enc FROM secrets WHERE name = 'smtp_password'")).not.toContain(ACCOUNT.pass);
    // Saved again without a password: the saved one is kept (and still works).
    expect((await owner.put('/api/admin/email-settings', server({ password: null, fromName: 'Το κατάστημα' }))).status).toBe(200);
  });

  it('a test message arrives, from the shop, with replies going to the shop', async () => {
    const r = await owner.post('/api/admin/email-settings/test', { to: 'owner@example.com' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const m = smtp.received.at(-1)!;
    expect(m.to).toEqual(['owner@example.com']);
    expect(m.from).toBe('shop@mail.example.gr');
    expect(m.subject).toBe('Δοκιμαστικό μήνυμα από Κατάστημα Δοκιμής');
    expect(m.headers.from).toContain('shop@mail.example.gr');
    expect(m.headers['reply-to']).toContain('info@example.gr');
    expect(m.headers['auto-submitted']).toBe('auto-generated');
    expect(m.text).toContain('το κατάστημα στέλνει e-mail σωστά');
    expect(m.text).toContain(PUBLIC);
    expect(await lastEmail()).toMatchObject({ template: 'test', status: 'sent' });
  });
});

describe('the sending queue', () => {
  it('a customer registers: the e-mail goes out within the next round, with an absolute link', async () => {
    const before = smtp.received.length;
    const s = request.agent(app);
    const reg = await s.post('/api/v1/store/account/register').set('x-shop-csrf', '1').send({ email: 'maria@example.com', fullName: 'Μαρία', password: 'Kalimera-2026' });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    expect(await lastEmail()).toMatchObject({ status: 'pending', to_address: 'maria@example.com' });
    expect(await run()).toMatchObject({ sent: 1 });
    const m = smtp.received.at(-1)!;
    expect(smtp.received.length).toBe(before + 1);
    expect(m.subject).toBe('Επιβεβαίωση e-mail');
    expect(m.text).toMatch(new RegExp(`${PUBLIC}/account/verify\\?token=[A-Za-z0-9_-]{20,}`));
    expect(await lastEmail()).toMatchObject({ status: 'sent', attempts: 1, error: null });
    expect((await lastEmail())!.sent_at).toBeTruthy();
  });

  it('the server is busy: tried again later, then sent', async () => {
    let refusals = 1;
    smtp.options.data = () => (refusals-- > 0 ? '451 4.3.0 Try again later' : null);
    await getDb().tx((t) => sendEmail(t, 'busy@example.com', 'order_cancelled', { number: 'W-1001', reason: '' }));
    expect(await run()).toMatchObject({ retrying: 1, sent: 0 });
    const e = await lastEmail();
    expect(e).toMatchObject({ status: 'pending', attempts: 1 });
    expect(e!.error).toContain('δεν μπόρεσε να το δεχτεί');
    expect(e!.error).toContain('451');
    expect(new Date(e!.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 30_000);
    expect(await run()).toMatchObject({ sent: 0 }); // not due yet
    await getDb().run('UPDATE emails SET next_attempt_at = now() WHERE id = ?', e!.id);
    expect(await run()).toMatchObject({ sent: 1 });
    expect(await lastEmail()).toMatchObject({ status: 'sent', attempts: 2, error: null });
    smtp.options.data = undefined;
  });

  it('the address is refused for good: given up at once, the owner is notified', async () => {
    smtp.options.rcpt = (a) => (a === 'nobody@example.com' ? '550 5.1.1 No such user' : null);
    await getDb().tx((t) => sendEmail(t, 'nobody@example.com', 'order_shipped', { number: 'W-1002', carrier: 'ACS', tracking: '123' }));
    expect(await run()).toMatchObject({ failed: 1 });
    const e = await lastEmail();
    expect(e).toMatchObject({ status: 'failed', attempts: 1 });
    expect(e!.error).toContain('απέρριψε');
    expect(e!.error).toContain('No such user');
    const n = await getDb().get("SELECT * FROM notifications WHERE type = 'EMAIL_FAILED' ORDER BY id DESC LIMIT 1");
    expect(n).toMatchObject({ entity_type: 'email', entity_id: String(e!.id) });
    expect(n!.message).toContain('nobody@example.com');
    smtp.options.rcpt = undefined;
  });

  it('sent again from the admin once the cause is fixed', async () => {
    const failed = await lastEmail();
    const r = await owner.post(`/api/admin/emails/${failed!.id}/send`);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect((await owner.post(`/api/admin/emails/${failed!.id}/send`)).status).toBe(409); // already waiting
    expect(await run()).toMatchObject({ sent: 1 });
    expect(smtp.received.at(-1)!.to).toEqual(['nobody@example.com']);
    const list = await owner.get('/api/admin/emails?status=sent');
    expect(list.body.data.some((m: { id: number }) => m.id === failed!.id)).toBe(true);
  });

  it('the server is down: the message waits, the rest are not counted, and the queue rests', async () => {
    await smtp.close();
    for (const to of ['d1@example.com', 'd2@example.com', 'd3@example.com']) await getDb().tx((t) => sendEmail(t, to, 'payment_received', { number: 'W-1003', total: '10,00' }));
    expect(await run()).toMatchObject({ retrying: 1, sent: 0 });
    const rows = await getDb().all("SELECT to_address, attempts, error FROM emails WHERE to_address LIKE 'd_@example.com' ORDER BY id");
    expect(rows.map((r) => r.attempts)).toEqual([1, 0, 0]);
    expect(rows[0].error).toContain('δεν απαντά');
    const status = (await owner.get('/api/admin/email-settings')).body.data.queue;
    expect(status.pending).toBe(3);
    expect(status.paused?.reason).toContain('δεν απαντά');
    expect(await run()).toMatchObject({ retrying: 0, sent: 0 }); // resting: no new try
    // Back up (same port): after the rest, everything goes.
    smtp = await fakeSmtp({ auth: ACCOUNT });
    await getDb().run("UPDATE settings SET value = jsonb_set(value, '{port}', ?::jsonb) WHERE key = 'smtp'", String(smtp.port));
    resetQueuePause();
    await getDb().run("UPDATE emails SET next_attempt_at = now() WHERE status = 'pending'");
    expect(await run()).toMatchObject({ sent: 3 });
  });

  it('a message that could not go within 48 hours is given up, the owner is told once', async () => {
    await getDb().run("UPDATE notifications SET read_at = now() WHERE type = 'EMAIL_FAILED'");
    const ids: number[] = [];
    for (const to of ['old1@example.com', 'old2@example.com'])
      ids.push(await getDb().tx((t) => sendEmail(t, to, 'password_reset', { link: '/account/reset?token=y' })));
    await getDb().run("UPDATE emails SET queued_at = now() - interval '49 hours' WHERE id = ANY(?::bigint[])", `{${ids.join(',')}}`);
    expect(await run()).toMatchObject({ failed: 2, sent: 0 });
    expect(await getDb().column('SELECT status FROM emails WHERE id = ANY(?::bigint[])', `{${ids.join(',')}}`)).toEqual(['failed', 'failed']);
    expect(await getDb().value("SELECT COUNT(*) FROM notifications WHERE type = 'EMAIL_FAILED' AND read_at IS NULL")).toBe(1);
  });

  it('a wrong password stops the queue, without counting tries against every message', async () => {
    await getDb().run("UPDATE settings SET value = jsonb_set(value, '{username}', '\"other@mail.example.gr\"') WHERE key = 'smtp'");
    for (const to of ['p1@example.com', 'p2@example.com']) await getDb().tx((t) => sendEmail(t, to, 'payment_received', { number: 'W-1004', total: '5,00' }));
    expect(await run()).toMatchObject({ retrying: 1 });
    const rows = await getDb().all("SELECT attempts, error FROM emails WHERE to_address LIKE 'p_@example.com' ORDER BY id");
    expect(rows.map((r) => r.attempts)).toEqual([1, 0]);
    expect(rows[0].error).toContain('όνομα χρήστη ή τον κωδικό');
    await getDb().run(`UPDATE settings SET value = jsonb_set(value, '{username}', '"${ACCOUNT.user}"') WHERE key = 'smtp'`);
    resetQueuePause();
    await getDb().run("UPDATE emails SET next_attempt_at = now() WHERE status = 'pending'");
    expect(await run()).toMatchObject({ sent: 2 });
  });

  it('removing the mail server: new messages are kept only', async () => {
    const r = await owner.del('/api/admin/email-settings');
    expect(r.status).toBe(200);
    expect(r.body.data.configured).toBe(false);
    expect(await getDb().value("SELECT COUNT(*) FROM secrets WHERE name = 'smtp_password'")).toBe(0);
    await getDb().tx((t) => sendEmail(t, 'later@example.com', 'verify_email', { link: '/account/verify?token=z' }));
    expect(await lastEmail()).toMatchObject({ status: 'captured' });
    const resend = await owner.post(`/api/admin/emails/${(await lastEmail())!.id}/send`);
    expect(resend.body.error.code).toBe('SMTP_NOT_SET');
  });
});

describe('the server environment', () => {
  it('wins over the admin, which can then not change it', async () => {
    process.env.SHOP_SMTP_HOST = '127.0.0.1';
    process.env.SHOP_SMTP_PORT = String(smtp.port);
    process.env.SHOP_SMTP_SECURITY = 'none';
    process.env.SHOP_SMTP_FROM = 'env@example.gr';
    process.env.SHOP_SMTP_USER = ACCOUNT.user;
    process.env.SHOP_SMTP_PASSWORD = ACCOUNT.pass;
    try {
      const view = (await owner.get('/api/admin/email-settings')).body.data;
      expect(view).toMatchObject({ configured: true, source: 'environment', host: '127.0.0.1', fromAddress: 'env@example.gr', passwordSaved: true });
      expect(JSON.stringify(view)).not.toContain(ACCOUNT.pass);
      expect((await owner.put('/api/admin/email-settings', server())).status).toBe(409);
      await getDb().tx((t) => sendEmail(t, 'env-user@example.com', 'verify_email', { link: '/account/verify?token=e' }));
      expect(await run()).toMatchObject({ sent: 1 });
      expect(smtp.received.at(-1)!.from).toBe('env@example.gr');
    } finally {
      for (const k of ['SHOP_SMTP_HOST', 'SHOP_SMTP_PORT', 'SHOP_SMTP_SECURITY', 'SHOP_SMTP_FROM', 'SHOP_SMTP_USER', 'SHOP_SMTP_PASSWORD']) delete process.env[k];
    }
  });
});

describe('failures in words the owner can act on', () => {
  const err = (props: Record<string, unknown>) => Object.assign(new Error(String(props.message ?? 'x')), props);
  it.each([
    [{ code: 'EAUTH', response: '535 5.7.8 bad' }, 'SMTP_AUTH', false, true],
    [{ code: 'EENVELOPE', responseCode: 530, permanent: true, response: '530 5.7.0 Authentication required' }, 'SMTP_AUTH', false, true],
    [{ code: 'EDNS', originalCode: 'ENOTFOUND' }, 'SMTP_HOST', false, true],
    [{ code: 'ESOCKET', message: 'routines:ssl3_get_record:wrong version number' }, 'SMTP_TLS', false, true],
    [{ code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT' }, 'SMTP_TIMEOUT', false, true],
    [{ code: 'ESOCKET', originalCode: 'ECONNREFUSED' }, 'SMTP_UNREACHABLE', false, true],
    [{ code: 'EENVELOPE', responseCode: 550, permanent: true, response: '550 no such user' }, 'SMTP_REJECTED', true, false],
    [{ code: 'EMESSAGE', responseCode: 452, permanent: false, response: '452 mailbox full' }, 'SMTP_TEMPORARY', false, false],
    [{ code: 'EMESSAGE', responseCode: 421, response: '421 closing' }, 'SMTP_TEMPORARY', false, true],
  ])('%j → %s', (props, code, permanent, connection) => {
    const x = explain(err(props));
    expect([x.code, x.permanent, x.connection]).toEqual([code, permanent, connection]);
  });

  it('a port that does not match the security setting is pointed out', () => {
    expect(explain(err({ code: 'ETIMEDOUT' }), { port: 465, security: 'starttls' }).message).toContain('port 465 is used with TLS');
    expect(explain(err({ code: 'ETIMEDOUT' }), { port: 587, security: 'starttls' }).message).not.toContain('port 465');
  });
});

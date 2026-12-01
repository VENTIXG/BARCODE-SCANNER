/** Warehouse integration keys created and revoked in the admin; secrets encrypted at rest. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { decrypt, encrypt, getSecret, setSecret } from '../src/lib/secrets.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
});

describe('stored secrets', () => {
  it('are encrypted, readable back, and unreadable when altered', async () => {
    const enc = encrypt('κωδικός-123');
    expect(enc).not.toContain('κωδικός');
    expect(decrypt(enc)).toBe('κωδικός-123');
    expect(decrypt(`${enc.slice(0, -4)}AAAA`)).toBeNull();
    await setSecret(getDb(), 'smtp_password', 'pass-1');
    expect(await getSecret(getDb(), 'smtp_password')).toBe('pass-1');
    expect(await getDb().value('SELECT value_enc FROM secrets WHERE name = ?', 'smtp_password')).not.toContain('pass-1');
  });
});

describe('integration keys made in the admin', () => {
  let key: { keyId: string; secret: string; shopUrl: string };

  it('a new key is shown once; the list never shows secrets; the database holds it encrypted', async () => {
    const res = await owner.post('/api/admin/integration/keys', { name: 'Κεντρική αποθήκη' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    key = res.body.data;
    expect(key.keyId).toMatch(/^wh-[0-9a-f]{10}$/);
    expect(key.secret.length).toBeGreaterThanOrEqual(40);
    expect(key.shopUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const list = await owner.get('/api/admin/integration/keys');
    expect(JSON.stringify(list.body)).not.toContain(key.secret);
    expect(list.body.data.map((k: { id: string }) => k.id)).toEqual(expect.arrayContaining(['wh-test', 'wh-next', key.keyId]));
    expect(await getDb().value('SELECT secret_enc FROM integration_keys WHERE id = ?', key.keyId)).not.toContain(key.secret);
  });

  it('the warehouse can send with it; after revoking, it cannot', async () => {
    const ok = await signed(app, 'post', EVENTS, { events: [upsert(product({ externalId: 'k1', sku: 'KEY 1' }))] }, { key: { id: key.keyId, secret: key.secret } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.results[0].status).toBe('applied');
    const wrong = await signed(app, 'post', EVENTS, { events: [] }, { key: { id: key.keyId, secret: 'x'.repeat(43) } });
    expect(wrong.body.error.code).toBe('BAD_SIGNATURE');
    expect((await owner.post(`/api/admin/integration/keys/${key.keyId}/revoke`)).status).toBe(200);
    const after = await signed(app, 'post', EVENTS, { events: [upsert(product({ externalId: 'k2', sku: 'KEY 2' }))] }, { key: { id: key.keyId, secret: key.secret } });
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe('BAD_KEY');
    expect((await owner.post(`/api/admin/integration/keys/${key.keyId}/revoke`)).status).toBe(404);
  });

  it('only administrators create keys', async () => {
    await owner.post('/api/admin/users', { email: 'wm@example.com', fullName: 'WM', role: 'WAREHOUSE_MANAGER', password: 'Temp-pass-123' });
    const wm = await login(app, 'wm@example.com', 'Temp-pass-123');
    await wm.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Manager-pass-456' });
    expect((await wm.get('/api/admin/integration/keys')).status).toBe(200);
    expect((await wm.post('/api/admin/integration/keys', { name: 'x' })).status).toBe(403);
  });

  it('the public address set in the admin is used for the connection instructions', async () => {
    await owner.put('/api/admin/settings', { publicUrl: 'https://shop.example.gr/' });
    const res = await owner.post('/api/admin/integration/keys', { name: 'Δεύτερη' });
    expect(res.body.data.shopUrl).toBe('https://shop.example.gr');
    expect((await owner.put('/api/admin/settings', { publicUrl: 'ftp://x' })).status).toBe(400);
  });
});

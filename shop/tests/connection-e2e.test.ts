/**
 * Connecting the warehouse to the shop the way a person does: a key is created in the shop's
 * admin, its three values are entered in the warehouse's Settings → E-shop (checked first),
 * and products flow. Wrong values give a clear message; the connection survives a restart.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const shopDb = await import('../src/db/index.js');
const { createApp: createShop } = await import('../src/app.js');
const { ensureFirstAdmin } = await import('../src/lib/users.js');
const { login } = await import('./helpers.js');
const wh = {
  app: (await import('../../server/src/app.js')).createApp(),
  db: await import('../../server/src/db/index.js'),
  sync: await import('../../server/src/lib/shopSync.js'),
  config: (await import('../../server/src/config.js')).config,
};

const shopApp = createShop();
const warehouse = request.agent(wh.app);
let shopServer: http.Server;
let shopUrl = '';
let key: { keyId: string; secret: string };

beforeAll(async () => {
  await shopDb.initDb();
  await ensureFirstAdmin(shopDb.getDb(), () => {});
  shopServer = http.createServer(shopApp);
  await new Promise<void>((r) => shopServer.listen(0, '127.0.0.1', () => r()));
  shopUrl = `http://127.0.0.1:${(shopServer.address() as AddressInfo).port}`;
  await wh.db.initDb();
  expect((await warehouse.post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).status).toBe(200);
  const owner = await login(shopApp, 'owner@example.com', 'Owner-Passw0rd');
  key = (await owner.post('/api/admin/integration/keys', { name: 'Αποθήκη' })).body.data;
});

afterAll(async () => {
  wh.sync.stopShopSync();
  shopServer.closeAllConnections();
  await new Promise((r) => shopServer.close(r));
  await shopDb.closeDb();
  await wh.db.closeDb();
});

describe('Settings → E-shop in the warehouse', () => {
  it('not connected at first', async () => {
    const s = (await warehouse.get('/api/shop-sync')).body.data;
    expect(s).toMatchObject({ configured: false, source: null, url: null });
  });

  it('wrong values are explained, nothing is saved', async () => {
    const test = (body: Record<string, unknown>) => warehouse.post('/api/shop-sync/test').send(body);
    const cases: [Record<string, unknown>, string, RegExp][] = [
      [{ url: shopUrl, keyId: 'wh-nope', secret: key.secret }, 'BAD_KEY', /does not know this key/],
      [{ url: shopUrl, keyId: key.keyId, secret: 'x'.repeat(43) }, 'BAD_SIGNATURE', /secret does not match/],
      [{ url: 'http://127.0.0.1:1', keyId: key.keyId, secret: key.secret }, 'UNREACHABLE', /does not answer/],
      [{ url: 'http://shop.example.com', keyId: key.keyId, secret: key.secret }, 'NOT_HTTPS', /https/],
      [{ url: 'not an address', keyId: key.keyId, secret: key.secret }, 'BAD_URL', /not valid/],
      [{ url: shopUrl, keyId: key.keyId }, 'NO_SECRET', /secret/],
    ];
    for (const [body, code, msg] of cases) {
      const r = await test(body);
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.error.code).toBe(code);
      expect(r.body.error.message).toMatch(msg);
    }
    expect((await warehouse.put('/api/shop-sync/connection').send({ url: shopUrl, keyId: key.keyId, secret: 'bad' })).status).toBe(400);
    expect((await warehouse.get('/api/shop-sync')).body.data.configured).toBe(false);
  });

  it('the right values connect; products reach the shop; the secret is never shown', async () => {
    const t = await warehouse.post('/api/shop-sync/test').send({ url: shopUrl, keyId: key.keyId, secret: key.secret });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body.data.ok).toBe(true);
    const c = await warehouse.put('/api/shop-sync/connection').send({ url: `${shopUrl}/`, keyId: key.keyId, secret: key.secret });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.data).toMatchObject({ configured: true, source: 'settings', url: shopUrl, keyId: key.keyId });
    expect(JSON.stringify(c.body)).not.toContain(key.secret);
    const p = await warehouse.post('/api/products').send({ sku: 'CONN 1', name: 'Connected product', sellingPrice: 9.9, initialQuantity: 4 });
    expect(p.status).toBe(201);
    const r = await wh.sync.syncNow();
    expect(r.error, JSON.stringify(r)).toBeUndefined();
    expect(await shopDb.getDb().value("SELECT COUNT(*) FROM products WHERE sku = 'CONN 1'")).toBe(1);
  });

  it('saved again without the secret keeps the saved one', async () => {
    const c = await warehouse.put('/api/shop-sync/connection').send({ url: shopUrl, keyId: key.keyId });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.data.configured).toBe(true);
  });

  it('after a restart the saved connection is used again; disconnecting stops it', async () => {
    Object.assign(wh.config.shopSync, { url: '', keyId: '', secret: '' });
    expect(wh.sync.shopSyncConfigured()).toBe(false);
    await wh.sync.loadStoredConnection();
    expect(wh.sync.shopSyncConfigured()).toBe(true);
    expect((await warehouse.delete('/api/shop-sync/connection')).body.data.configured).toBe(false);
    Object.assign(wh.config.shopSync, { url: '', keyId: '', secret: '' });
    await wh.sync.loadStoredConnection();
    expect(wh.sync.shopSyncConfigured()).toBe(false);
  });

  it('a revoked key is reported as such', async () => {
    const owner = await login(shopApp, 'owner@example.com', 'Owner-Passw0rd');
    await owner.post(`/api/admin/integration/keys/${key.keyId}/revoke`);
    const r = await warehouse.post('/api/shop-sync/test').send({ url: shopUrl, keyId: key.keyId, secret: key.secret });
    expect(r.body.error.code).toBe('BAD_KEY');
  });
});

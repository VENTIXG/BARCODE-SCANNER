/**
 * End to end: the real warehouse server (server/) and the real shop server, over HTTP with
 * signed requests. Changes are made through the warehouse's own API (as its screens do); the
 * warehouse's outbox and sender deliver them; the shop is checked through its admin and
 * public APIs. Acceptance tests A-G, I, J, M and P of the specification.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

// The shop on disk (not in memory), so the restart test reopens the same files; or the
// PostgreSQL server database the setup created (TEST_DATABASE_URL).
if (!process.env.TEST_DATABASE_URL) {
  process.env.SHOP_DATABASE_URL = '';
  process.env.SHOP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-e2e-'));
}

const shopDb = await import('../src/db/index.js');
const { createApp: createShop } = await import('../src/app.js');
const { ensureFirstAdmin } = await import('../src/lib/users.js');
const { login, PNG } = await import('./helpers.js');
const wh = {
  app: (await import('../../server/src/app.js')).createApp(),
  db: await import('../../server/src/db/index.js'),
  sync: await import('../../server/src/lib/shopSync.js'),
  config: (await import('../../server/src/config.js')).config,
};

const shopApp = createShop();
let shopServer: http.Server;
let port = 0;
const startShop = () =>
  new Promise<void>((resolve) => {
    shopServer = http.createServer(shopApp).listen(port, '127.0.0.1', () => {
      port = (shopServer.address() as AddressInfo).port;
      resolve();
    });
  });
const stopShop = () =>
  new Promise<void>((resolve) => {
    shopServer.closeAllConnections();
    shopServer.close(() => resolve());
  });

const warehouse = request.agent(wh.app);
let owner: Awaited<ReturnType<typeof login>>;

/** Deliver what the warehouse has queued, and expect it all confirmed. */
async function deliver() {
  const round = await wh.sync.syncNow();
  expect(round.error, JSON.stringify(round)).toBeUndefined();
  expect((await wh.sync.shopSyncStatus()).pending).toBe(0);
  return round;
}
const inShop = async (warehouseId: number) => {
  const id = await shopDb.getDb().value<number>('SELECT id FROM products WHERE external_id = ?', String(warehouseId));
  if (!id) return null;
  return (await owner.get(`/api/admin/products/${id}`)).body.data;
};
const publicSearch = async (q: string) => (await request(shopApp).get('/api/v1/store/products').query({ q })).body.data;
const count = (id: number, qty: number) =>
  warehouse.post('/api/stock/adjust').send({ mode: 'count', productId: id, countedQuantity: qty, reason: 'test count' });

/** Edit a product the way the warehouse's product form does: the whole form, with some fields changed. */
async function edit(id: number, patch: Record<string, unknown>) {
  const p = (await warehouse.get(`/api/products/${id}`)).body.data;
  const res = await warehouse.put(`/api/products/${id}`).send({
    sku: p.sku,
    barcode: p.barcode,
    name: p.name,
    purchasePrice: p.purchasePrice,
    sellingPrice: p.sellingPrice,
    status: p.status,
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res;
}

let A: number; // the warehouse id of product A

beforeAll(async () => {
  await shopDb.initDb();
  await ensureFirstAdmin(shopDb.getDb(), () => {});
  await startShop();
  Object.assign(wh.config.shopSync, {
    url: `http://127.0.0.1:${port}`,
    keyId: 'wh-test',
    secret: 'test-secret-0123456789abcdefghijklmnop',
  });
  await wh.db.initDb();
  expect((await warehouse.post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).status).toBe(200);
  owner = await login(shopApp, 'owner@example.com', 'Owner-Passw0rd');
  // A new warehouse database: the first connection sends its (demo) products and the full list.
  await deliver();
});

afterAll(async () => {
  await stopShop();
  await shopDb.closeDb();
  await wh.db.closeDb();
});

describe('acceptance tests', () => {
  it('A: a product created in the warehouse appears in the shop with every value exact', async () => {
    const res = await warehouse.post('/api/products').send({
      sku: 'ABC 123',
      barcode: '0012345678905',
      name: 'Premium Product Black',
      purchasePrice: 12.5,
      sellingPrice: 19.9,
      initialQuantity: 15,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    A = res.body.data.id;
    expect((await wh.sync.shopSyncStatus()).pending).toBe(1); // queued in the same transaction
    await deliver();
    const p = await inShop(A);
    expect(p.sku).toBe('ABC 123');
    expect(p.warehouse).toMatchObject({ barcode: '0012345678905', name: 'Premium Product Black', sellingPrice: '19.90', status: 'ACTIVE' });
    expect(p.purchasePrice).toBe('12.5000');
    expect(p.stock.physical).toBe(15);
    expect(p.status).toBe('DRAFT');
    // Published by the owner: on the public site, without the purchase price.
    expect((await owner.post(`/api/admin/products/${p.id}/publish`)).status).toBe(200);
    const pub = await publicSearch('ABC 123');
    expect(pub.items).toHaveLength(1);
    expect(pub.items[0]).toMatchObject({ sku: 'ABC 123', price: '19.90', available: 15 });
    const detail = await request(shopApp).get(`/api/v1/store/products/${pub.items[0].slug}`);
    expect(detail.body.data.barcode).toBe('0012345678905');
    expect(JSON.stringify(detail.body)).not.toMatch(/purchase|12\.5/i);
  });

  it('P: shop content set by the owner survives the warehouse changes that follow', async () => {
    const p = await inShop(A);
    const cat = (await owner.post('/api/admin/categories', { name: 'Premium' })).body.data;
    await owner.patch(`/api/admin/products/${p.id}`, { title: 'Premium Μαύρο', description: 'Κείμενο καταστήματος', seoTitle: 'SEO', categoryId: cat.id });
    expect((await owner.raw(`/api/admin/products/${p.id}/images`, PNG)).status).toBe(201);
    expect((await count(A, 14)).status).toBe(200);
    await edit(A, { name: 'Premium Product Black v2' });
    await deliver();
    const after = await inShop(A);
    expect(after).toMatchObject({ title: 'Premium Μαύρο', description: 'Κείμενο καταστήματος', seoTitle: 'SEO', categoryId: cat.id, images: 1, status: 'PUBLISHED', slug: p.slug });
    expect(after.warehouse.name).toBe('Premium Product Black v2');
    expect(after.stock.physical).toBe(14);
  });

  it('B: stock 15 -> 8 in the warehouse; available stock follows, minus reservations', async () => {
    expect((await count(A, 8)).status).toBe(200);
    await deliver();
    const p = await inShop(A);
    expect(p.stock).toEqual({ physical: 8, reserved: 0, available: 8 });
    // Reservations will come from orders (not built yet): set directly to check the formula.
    await shopDb.getDb().run('UPDATE inventory SET reserved = 2 WHERE product_id = ?', p.id);
    expect((await inShop(A)).stock.available).toBe(6);
    expect((await publicSearch('ABC 123')).items[0].available).toBe(6);
    await shopDb.getDb().run('UPDATE inventory SET reserved = 0 WHERE product_id = ?', p.id);
  });

  it('C: stock 0 -> shown as unavailable, or hidden when the owner chose so', async () => {
    expect((await count(A, 0)).status).toBe(200);
    await deliver();
    expect((await publicSearch('ABC 123')).items[0]).toMatchObject({ inStock: false, available: 0 });
    await owner.put('/api/admin/settings', { outOfStock: 'hide' });
    expect((await publicSearch('ABC 123')).total).toBe(0);
  });

  it('D: restocked to 20 -> available again', async () => {
    expect((await count(A, 20)).status).toBe(200);
    await deliver();
    expect((await publicSearch('ABC 123')).items[0]).toMatchObject({ inStock: true, available: 20 });
    await owner.put('/api/admin/settings', { outOfStock: 'show' });
  });

  it('E: selling price 19.90 -> 24.90 in the warehouse -> 24.90 in the shop', async () => {
    await edit(A, { sellingPrice: 24.9 });
    await deliver();
    expect((await publicSearch('ABC 123')).items[0].price).toBe('24.90');
    const history = await shopDb.getDb().column<string>(
      "SELECT old_value::numeric(12,2) || '>' || new_value::numeric(12,2) FROM price_history WHERE product_id = (SELECT id FROM products WHERE external_id = ?) AND field = 'selling_price'",
      String(A),
    );
    expect(history).toEqual(['19.90>24.90']);
  });

  it('every stock change of A is one movement in the shop, in order', async () => {
    const m = await shopDb.getDb().column<string>(
      "SELECT quantity_before::int || '>' || quantity_after::int FROM inventory_movements WHERE product_id = (SELECT id FROM products WHERE external_id = ?) ORDER BY id",
      String(A),
    );
    expect(m).toEqual(['0>15', '15>14', '14>8', '8>0', '0>20']);
  });

  it('I: everything sent again (full comparison) changes nothing and adds no movements', async () => {
    const before = await shopDb.getDb().value<number>('SELECT COUNT(*) FROM inventory_movements');
    const res = await warehouse.post('/api/shop-sync/full-sync');
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.round.snapshot).toBe(true);
    expect(res.body.data.status.pending).toBe(0);
    expect(await shopDb.getDb().value<number>('SELECT COUNT(*) FROM inventory_movements')).toBe(before);
    expect((await inShop(A)).stock.physical).toBe(20);
  });

  it('F: a product set inactive leaves the public site; a deleted one is archived, its history kept', async () => {
    await edit(A, { status: 'INACTIVE' });
    await deliver();
    expect((await publicSearch('ABC 123')).total).toBe(0);
    expect((await inShop(A)).warehouse.status).toBe('INACTIVE');
    await edit(A, { status: 'ACTIVE' });
    await deliver();
    expect((await publicSearch('ABC 123')).total).toBe(1);

    const tmp = (await warehouse.post('/api/products').send({ sku: 'TEMP 1', name: 'Temporary', sellingPrice: 5, initialQuantity: 2 })).body.data.id;
    await deliver();
    const shopId = (await inShop(tmp)).id;
    await owner.post(`/api/admin/products/${shopId}/publish`);
    expect((await publicSearch('TEMP 1')).total).toBe(1);
    expect((await warehouse.delete(`/api/products/${tmp}`)).status).toBe(204);
    await deliver();
    const archived = await inShop(tmp);
    expect(archived).toMatchObject({ status: 'ARCHIVED', archivedByWarehouse: true });
    expect(archived.warehouse.status).toBe('DELETED');
    expect((await publicSearch('TEMP 1')).total).toBe(0);
    expect(await shopDb.getDb().value('SELECT COUNT(*) FROM inventory_movements WHERE product_id = ?', shopId)).toBe(1);
  });

  it('G: an Excel import in the warehouse (five columns) reaches the shop with every value', async () => {
    const rows = [
      { rowNumber: 2, sku: 'XL 001', barcode: '0001112223334', quantity: 7, purchasePrice: '2,10', sellingPrice: '3,50' },
      { rowNumber: 3, sku: 'XL 002', barcode: '5201234567890', quantity: 1250, purchasePrice: 0.85, sellingPrice: null },
      { rowNumber: 4, sku: 'ΧΥΜΟΣ 1L', barcode: '0099887766554', quantity: 3, purchasePrice: 1, sellingPrice: 1.99 },
    ];
    const res = await warehouse.post('/api/import/products/commit').send({ rows, options: {}, fileName: 'stock.xlsx' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.imported).toBe(3);
    await deliver();
    const got = await shopDb.getDb().all<{ sku: string; barcode: string; physical: string; purchase_price: string; wh_selling_price: string | null }>(
      `SELECT p.sku::text AS sku, p.barcode, i.physical::text AS physical, p.purchase_price::text AS purchase_price, p.wh_selling_price::text AS wh_selling_price
         FROM products p JOIN inventory i ON i.product_id = p.id WHERE p.sku IN ('XL 001', 'XL 002', 'ΧΥΜΟΣ 1L') ORDER BY p.sku`,
    );
    expect(got).toEqual([
      { sku: 'XL 001', barcode: '0001112223334', physical: '7.000', purchase_price: '2.1000', wh_selling_price: '3.50' },
      { sku: 'XL 002', barcode: '5201234567890', physical: '1250.000', purchase_price: '0.8500', wh_selling_price: null },
      { sku: 'ΧΥΜΟΣ 1L', barcode: '0099887766554', physical: '3.000', purchase_price: '1.0000', wh_selling_price: '1.99' },
    ]);
  });

  it('J: the shop is offline: changes wait in the warehouse, retried, then delivered once it is back', async () => {
    await stopShop();
    expect((await count(A, 11)).status).toBe(200);
    const failed = await wh.sync.syncNow();
    expect(failed.error).toBeTruthy();
    let status = await wh.sync.shopSyncStatus();
    expect(status).toMatchObject({ pending: 1, failing: 1 });
    expect(status.failures[0].next_attempt_at).toBeTruthy(); // a pause before the next try
    // More changes while offline: still one pending row, with the newest state.
    expect((await count(A, 12)).status).toBe(200);
    status = await wh.sync.shopSyncStatus();
    expect(status.pending).toBe(1);
    await startShop();
    const res = await warehouse.post('/api/shop-sync/retry');
    expect(res.status).toBe(200);
    expect(res.body.data.status.pending).toBe(0);
    expect((await inShop(A)).stock.physical).toBe(12);
  });

  it('M: the shop restarts (database closed and reopened): products, stock and history are intact', async () => {
    const before = await shopDb.getDb().all('SELECT id, external_id, sku::text, status, source_version::text FROM products ORDER BY id');
    const events = await shopDb.getDb().value<number>('SELECT COUNT(*) FROM sync_events');
    await stopShop();
    await shopDb.closeDb();
    await shopDb.initDb();
    await startShop();
    expect(await shopDb.getDb().all('SELECT id, external_id, sku::text, status, source_version::text FROM products ORDER BY id')).toEqual(before);
    expect(await shopDb.getDb().value<number>('SELECT COUNT(*) FROM sync_events')).toBe(events);
    expect((await inShop(A)).stock.physical).toBe(12);
    // And it keeps receiving.
    expect((await count(A, 13)).status).toBe(200);
    await deliver();
    expect((await inShop(A)).stock.physical).toBe(13);
  });

  it('the warehouse refuses a shop address over plain http to another computer', async () => {
    const url = wh.config.shopSync.url;
    wh.config.shopSync.url = 'http://shop.example.com';
    await expect(wh.sync.postEvents([])).rejects.toThrow(/https/);
    wh.config.shopSync.url = url;
  });

  it('the warehouse connection screen data: only administrators', async () => {
    const res = await warehouse.get('/api/shop-sync');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ configured: true, pending: 0, failing: 0 });
    expect(JSON.stringify(res.body)).not.toContain('test-secret');
  });
});

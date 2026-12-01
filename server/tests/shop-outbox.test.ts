/**
 * The e-shop outbox (migration 103): every change the shop must know about is queued in the
 * same transaction, whatever screen or import made it; nothing else is.
 */
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { dumpTables, loadTables } from '../src/db/dump.js';
import { backoffSeconds, requestFullSync, shopSyncStatus, sign } from '../src/lib/shopSync.js';

const app = createApp();
const admin = request.agent(app);
const row = (id: number) => getDb().get<{ sku: string; version: string }>('SELECT sku, version::text AS version FROM shop_sync_outbox WHERE product_id = ?', id);
const clear = () => getDb().run('DELETE FROM shop_sync_outbox');

beforeAll(async () => {
  await initDb();
  expect((await admin.post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).status).toBe(200);
});

describe('what is queued for the shop', () => {
  let id: number;

  it('a new product, with its initial stock, in one queued row', async () => {
    await clear();
    const res = await admin.post('/api/products').send({ sku: 'OUT 1', name: 'Outbox one', sellingPrice: 3, initialQuantity: 4 });
    expect(res.status).toBe(201);
    id = res.body.data.id;
    expect(await getDb().value('SELECT COUNT(*) FROM shop_sync_outbox')).toBe(1);
    expect((await row(id))?.sku).toBe('OUT 1');
  });

  it('every later stock or price change gives a newer version; versions only grow', async () => {
    const v1 = BigInt((await row(id))!.version);
    expect((await admin.post('/api/stock/adjust').send({ mode: 'count', productId: id, countedQuantity: 9, reason: 'count' })).status).toBe(200);
    const v2 = BigInt((await row(id))!.version);
    expect(v2 > v1).toBe(true);
    const p = (await admin.get(`/api/products/${id}`)).body.data;
    await admin.put(`/api/products/${id}`).send({ sku: p.sku, name: p.name, sellingPrice: 3.5 });
    expect(BigInt((await row(id))!.version) > v2).toBe(true);
    // Versions start at the time of the database's creation in microseconds.
    expect(v1 > BigInt(Date.UTC(2026, 0, 1)) * 1000n).toBe(true);
  });

  it('a change the shop does not receive (minimum stock) queues nothing', async () => {
    await clear();
    const p = (await admin.get(`/api/products/${id}`)).body.data;
    await admin.put(`/api/products/${id}`).send({ sku: p.sku, name: p.name, minStock: 5 });
    expect(await row(id)).toBeUndefined();
  });

  it('a category rename reaches its products', async () => {
    const cat = (await admin.post('/api/categories').send({ name: 'Outbox cat' })).body.data;
    const p = (await admin.get(`/api/products/${id}`)).body.data;
    await admin.put(`/api/products/${id}`).send({ sku: p.sku, name: p.name, categoryId: cat.id });
    await clear();
    expect((await admin.put(`/api/categories/${cat.id}`).send({ name: 'Outbox category' })).status).toBe(200);
    expect(await row(id)).toBeDefined();
  });

  it('a deleted product stays queued with its SKU (the shop archives it)', async () => {
    const tmp = (await admin.post('/api/products').send({ sku: 'OUT GONE', name: 'Gone' })).body.data.id;
    await clear();
    expect((await admin.delete(`/api/products/${tmp}`)).status).toBe(204);
    expect((await row(tmp))?.sku).toBe('OUT GONE');
  });

  it('a failed transaction queues nothing', async () => {
    await clear();
    await expect(
      getDb().tx(async (t) => {
        await t.run("UPDATE products SET selling_price = 99 WHERE id = ?", id);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await row(id)).toBeUndefined();
  });

  it('restoring a backup asks for the full product list (deleted products get archived)', async () => {
    await getDb().run('DELETE FROM shop_sync_state');
    const { tables } = await dumpTables(getDb());
    await getDb().tx((t) => loadTables(t, tables));
    expect((await shopSyncStatus()).snapshotRequested).toBeTruthy();
    expect(await row(id)).toBeDefined();
  });

  it('a full comparison queues every product', async () => {
    await clear();
    await requestFullSync();
    const products = await getDb().value<number>('SELECT COUNT(*) FROM products');
    expect(await getDb().value('SELECT COUNT(*) FROM shop_sync_outbox')).toBe(products);
  });
});

describe('the sender', () => {
  it('pauses grow 5 s, 10 s, 20 s ... and stop at one hour', () => {
    expect([1, 2, 3, 4, 20].map(backoffSeconds)).toEqual([5, 10, 20, 40, 3600]);
  });

  it('signs timestamp, request id and body (the shop computes the same)', () => {
    expect(sign('secret', '1700000000', 'req-1', '{"a":1}')).toBe(
      'v1=' + crypto.createHmac('sha256', 'secret').update('1700000000.req-1.{"a":1}').digest('hex'),
    );
  });

  it('the connection screen is for administrators only, and works without a shop configured', async () => {
    const res = await admin.get('/api/shop-sync');
    expect(res.status).toBe(200);
    expect(res.body.data.configured).toBe(false);
  });
});

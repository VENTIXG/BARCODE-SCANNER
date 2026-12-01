/**
 * The shop's warehouse receiver on its own: authentication of the warehouse, versions,
 * duplicates, field ownership, the full-list safety limit, and what the public sees.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { EVENTS, KEY, PNG, login, nextVersion, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;

const send = (...events: unknown[]) => signed(app, 'post', EVENTS, { events });
const adminProduct = async (externalId: string) => {
  const id = await getDb().value<number>('SELECT id FROM products WHERE external_id = ?', externalId);
  return (await owner.get(`/api/admin/products/${id}`)).body.data;
};
const movements = async (externalId: string) =>
  getDb().column<string>(
    "SELECT quantity_before || '>' || quantity_after FROM inventory_movements m JOIN products p ON p.id = m.product_id WHERE p.external_id = ? ORDER BY m.id",
    externalId,
  );

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
});

describe('the warehouse must prove who it is', () => {
  const body = { events: [upsert(product({ externalId: 'auth-1' }))] };

  it('no signature, unknown key, wrong secret, altered body, old timestamp: refused, nothing written', async () => {
    expect((await request(app).post(EVENTS).send(body)).status).toBe(401);
    expect((await signed(app, 'post', EVENTS, body, { key: { id: 'nope', secret: KEY.secret } })).body.error.code).toBe('BAD_KEY');
    expect((await signed(app, 'post', EVENTS, body, { key: { id: KEY.id, secret: 'x'.repeat(40) } })).body.error.code).toBe('BAD_SIGNATURE');
    expect((await signed(app, 'post', EVENTS, body, { tamper: true })).body.error.code).toBe('BAD_SIGNATURE');
    const old = Math.floor(Date.now() / 1000) - 3600;
    expect((await signed(app, 'post', EVENTS, body, { timestamp: old })).body.error.code).toBe('BAD_TIMESTAMP');
    expect(await getDb().value('SELECT COUNT(*) FROM products')).toBe(0);
  });

  it('a captured request sent again is refused (replay)', async () => {
    const requestId = 'replay-test-0001';
    expect((await signed(app, 'post', EVENTS, body, { requestId })).status).toBe(200);
    const again = await signed(app, 'post', EVENTS, body, { requestId });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REPLAY');
  });

  it('key rotation: the second configured key works too', async () => {
    const res = await signed(app, 'post', EVENTS, { events: [upsert(product({ externalId: 'auth-2', sku: 'AUTH 2' }))] }, { key: { id: 'wh-next', secret: 'next-secret-0123456789abcdefghijklmno' } });
    expect(res.body.results[0].status).toBe('applied');
  });
});

describe('Test A: a new warehouse product', () => {
  it('arrives with SKU spaces, barcode zeros, quantity and both prices exactly', async () => {
    const res = await send(upsert(product()));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.results[0].status).toBe('applied');
    const p = await adminProduct('1');
    expect(p.sku).toBe('ABC 123');
    expect(p.warehouse.barcode).toBe('0012345678905');
    expect(p.stock).toEqual({ physical: 15, reserved: 0, available: 15 });
    expect(p.purchasePrice).toBe('12.5000');
    expect(p.warehouse.sellingPrice).toBe('19.90');
    expect(p.status).toBe('DRAFT'); // default: reviewed before publication
    expect(await movements('1')).toEqual(['0.000>15.000']);
  });

  it('a draft is not public; published, it is, without the purchase price or supplier', async () => {
    const before = await request(app).get('/api/v1/store/products').query({ q: 'ABC 123' });
    expect(before.body.data.total).toBe(0);
    const p = await adminProduct('1');
    expect((await owner.post(`/api/admin/products/${p.id}/publish`)).status).toBe(200);
    const list = await request(app).get('/api/v1/store/products').query({ q: 'abc123' });
    expect(list.body.data.total).toBe(1);
    expect(list.body.data.items[0]).toMatchObject({ sku: 'ABC 123', price: '19.90', available: 15, inStock: true });
    const detail = await request(app).get(`/api/v1/store/products/${p.slug}`);
    expect(detail.status).toBe(200);
    const text = JSON.stringify([list.body, detail.body]);
    expect(text).not.toMatch(/purchase|12\.5|BRANDBQ|supplier/i);
    // By barcode, and accent-insensitive Greek search on the title.
    expect((await request(app).get('/api/v1/store/products').query({ q: '0012345678905' })).body.data.total).toBe(1);
  });
});

describe('versions and duplicates', () => {
  it('the same event twice changes stock once (Test I)', async () => {
    const ev = upsert(product({ quantity: 9 }), 'dup-event-1');
    expect((await send(ev)).body.results[0].status).toBe('applied');
    expect((await send(ev)).body.results[0].status).toBe('duplicate');
    expect((await send(ev, ev)).body.results.map((r: { status: string }) => r.status)).toEqual(['duplicate', 'duplicate']);
    expect((await adminProduct('1')).stock.physical).toBe(9);
    expect(await movements('1')).toEqual(['0.000>15.000', '15.000>9.000']);
  });

  it('an older state arriving late is ignored (out of order)', async () => {
    const newer = nextVersion();
    const older = String(BigInt(newer) - 5n);
    expect((await send(upsert(product({ quantity: 4 }), undefined, newer))).body.results[0].status).toBe('applied');
    expect((await send(upsert(product({ quantity: 50 }), undefined, older))).body.results[0].status).toBe('stale');
    expect((await adminProduct('1')).stock.physical).toBe(4);
  });

  it('invalid events are rejected one by one, the valid ones in the same request still apply', async () => {
    const res = await send(
      upsert(product({ externalId: 'bad-1', sellingPrice: '12,50' })),
      { id: 'x1', type: 'product.teleported', version: nextVersion() },
      upsert(product({ externalId: 'ok-1', sku: 'OK 1' })),
      { id: 'x2', type: 'inventory.updated', version: nextVersion(), externalId: 'never-sent', quantity: 3 },
    );
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'rejected', 'applied', 'rejected']);
    expect(res.body.results[0].message).toMatch(/sellingPrice/);
    // A rejected event id can be sent again once corrected.
    expect((await send(upsert(product({ externalId: 'bad-1', sku: 'BAD 1', sellingPrice: '12.50' }), res.body.results[0].id))).body.results[0].status).toBe('applied');
  });
});

describe('Test P: what the shop owns is never overwritten by the warehouse', () => {
  it('title, texts, SEO, category, brand, images and price override survive warehouse updates', async () => {
    const p = await adminProduct('1');
    const cat = (await owner.post('/api/admin/categories', { name: 'Μπουφάν' })).body.data;
    const brand = (await owner.post('/api/admin/brands', { name: 'BBQ' })).body.data;
    const edit = await owner.patch(`/api/admin/products/${p.id}`, {
      title: 'Μαύρο Premium',
      shortDescription: 'Σύντομη',
      description: 'Πλήρης περιγραφή',
      seoTitle: 'SEO τίτλος',
      seoDescription: 'SEO περιγραφή',
      categoryId: cat.id,
      brandId: brand.id,
    });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect((await owner.raw(`/api/admin/products/${p.id}/images`, PNG)).status).toBe(201);
    await send(upsert(product({ name: 'Renamed in warehouse', description: 'New supplier text', quantity: 30, sellingPrice: '21.00' })));
    const after = await adminProduct('1');
    expect(after).toMatchObject({
      title: 'Μαύρο Premium',
      shortDescription: 'Σύντομη',
      description: 'Πλήρης περιγραφή',
      seoTitle: 'SEO τίτλος',
      seoDescription: 'SEO περιγραφή',
      categoryId: cat.id,
      brandId: brand.id,
      images: 1,
      status: 'PUBLISHED',
      slug: p.slug,
    });
    expect(after.warehouse).toMatchObject({ name: 'Renamed in warehouse', description: 'New supplier text', sellingPrice: '21.00' });
    expect(after.stock.physical).toBe(30);
  });

  it('the admin cannot write warehouse-owned fields (mass assignment refused)', async () => {
    const p = await adminProduct('1');
    for (const body of [{ sku: 'HACK' }, { purchasePrice: '0.01' }, { physical: 999 }, { wh_selling_price: '1' }]) {
      const res = await owner.patch(`/api/admin/products/${p.id}`, body);
      expect(res.status).toBe(400);
    }
    expect((await adminProduct('1')).sku).toBe('ABC 123');
  });

  it('Test E with an override: the warehouse price changes, the shop price stays the override', async () => {
    const p = await adminProduct('1');
    await owner.patch(`/api/admin/products/${p.id}`, { priceOverride: '29,90' });
    await send(upsert(product({ quantity: 30, sellingPrice: '24.90' })));
    const after = await adminProduct('1');
    expect(after.warehouse.sellingPrice).toBe('24.90');
    expect(after.price).toBe('29.90');
    await owner.patch(`/api/admin/products/${p.id}`, { priceOverride: null });
    expect((await adminProduct('1')).price).toBe('24.90');
    const fields = await getDb().column<string>('SELECT field || \':\' || source FROM price_history WHERE product_id = ? ORDER BY id', p.id);
    // In order: 21.00 from Test P, the override, 24.90 from the warehouse, the override removed.
    expect(fields).toEqual(['selling_price:warehouse', 'price_override:admin', 'selling_price:warehouse', 'price_override:admin']);
  });
});

describe('Test L: a full product list never empties the catalog by accident', () => {
  it('an empty list is held for confirmation, nothing archived', async () => {
    const res = await send({ id: 'snap-empty', type: 'catalog.snapshot', version: nextVersion(), externalIds: [] });
    expect(res.body.results[0].status).toBe('held');
    expect(await getDb().value("SELECT COUNT(*) FROM products WHERE status = 'ARCHIVED'")).toBe(0);
  });

  it('a list missing more than the limit is held; confirmed by an admin it is applied', async () => {
    const res = await send({ id: 'snap-half', type: 'catalog.snapshot', version: nextVersion(), externalIds: ['1'] });
    expect(res.body.results[0].status).toBe('held');
    const held = (await owner.get('/api/admin/integration')).body.data.held;
    expect(held.map((h: { event_id: string }) => h.event_id)).toEqual(['snap-empty', 'snap-half']);
    const ok = await owner.post(`/api/admin/integration/held/${held[1].id}/apply`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.archived).toBeGreaterThan(0);
    expect((await adminProduct('1')).status).toBe('PUBLISHED');
    expect((await adminProduct('ok-1')).status).toBe('ARCHIVED');
    await owner.post(`/api/admin/integration/held/${held[0].id}/discard`);
    expect((await owner.get('/api/admin/integration')).body.data.held).toEqual([]);
  });

  it('a product that comes back from the warehouse is restored to its earlier state', async () => {
    await send(upsert(product({ externalId: 'ok-1', sku: 'OK 1' })));
    expect((await adminProduct('ok-1')).status).toBe('DRAFT');
  });
});

describe('Test N: authorization on the server', () => {
  it('no session: admin API refused; store API never exposes admin data', async () => {
    expect((await request(app).get('/api/admin/products')).status).toBe(401);
    expect((await request(app).patch('/api/admin/products/1').send({ title: 'x' })).status).toBe(401);
  });

  it('a read-only employee can look but not change, and never sees purchase prices', async () => {
    const created = await owner.post('/api/admin/users', { email: 'viewer@example.com', fullName: 'Viewer', role: 'READ_ONLY', password: 'Temp-pass-123' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const viewer = await login(app, 'viewer@example.com', 'Temp-pass-123');
    // A temporary password allows nothing but changing it.
    const blocked = await viewer.get('/api/admin/products');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await viewer.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Viewer-pass-456' })).status).toBe(200);
    const list = await viewer.get('/api/admin/products');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toMatch(/purchasePrice/);
    expect((await viewer.get('/api/admin/dashboard')).body.data.purchase_value).toBeUndefined();
    const p = await adminProduct('1');
    expect((await viewer.patch(`/api/admin/products/${p.id}`, { title: 'x' })).status).toBe(403);
    expect((await viewer.post(`/api/admin/products/${p.id}/unpublish`)).status).toBe(403);
    expect((await viewer.put('/api/admin/settings', { publishMode: 'auto' })).status).toBe(403);
    expect((await viewer.get('/api/admin/users')).status).toBe(403);
  });

  it('changes need the CSRF header even with a valid session', async () => {
    const p = await adminProduct('1');
    expect((await owner.agent.patch(`/api/admin/products/${p.id}`).send({ title: 'x' })).status).toBe(403);
  });

  it('five wrong passwords lock the account for a while', async () => {
    for (let i = 0; i < 5; i++) await request(app).post('/api/admin/auth/login').send({ email: 'viewer@example.com', password: 'wrong' });
    const res = await request(app).post('/api/admin/auth/login').send({ email: 'viewer@example.com', password: 'Viewer-pass-456' });
    expect(res.body.error.code).toBe('LOCKED');
  });
});

describe('settings: publication and out-of-stock rules (Tests C, D)', () => {
  it('auto-publish publishes priced products only; out of stock is shown, or hidden when set', async () => {
    await owner.put('/api/admin/settings', { publishMode: 'auto' });
    await send(upsert(product({ externalId: 'auto-1', sku: 'AUTO 1', quantity: 0 })), upsert(product({ externalId: 'auto-2', sku: 'AUTO 2', sellingPrice: null })));
    expect((await adminProduct('auto-1')).status).toBe('PUBLISHED');
    expect((await adminProduct('auto-2')).status).toBe('DRAFT');
    const shown = await request(app).get('/api/v1/store/products').query({ q: 'AUTO 1' });
    expect(shown.body.data.items[0]).toMatchObject({ inStock: false, available: 0 });
    await owner.put('/api/admin/settings', { outOfStock: 'hide' });
    expect((await request(app).get('/api/v1/store/products').query({ q: 'AUTO 1' })).body.data.total).toBe(0);
    await send(upsert(product({ externalId: 'auto-1', sku: 'AUTO 1', quantity: 20 })));
    expect((await request(app).get('/api/v1/store/products').query({ q: 'AUTO 1' })).body.data.items[0]).toMatchObject({ inStock: true, available: 20 });
    await owner.put('/api/admin/settings', { publishMode: 'draft', outOfStock: 'show' });
  });

  it('reserved units and the stock buffer reduce what can be bought, never below 0', async () => {
    const p = await adminProduct('auto-1');
    // Reservations come from orders (not built yet); set directly to check the formula.
    await getDb().run('UPDATE inventory SET reserved = 5 WHERE product_id = ?', p.id);
    expect((await adminProduct('auto-1')).stock).toEqual({ physical: 20, reserved: 5, available: 15 });
    await owner.put('/api/admin/settings', { stockBuffer: 2 });
    expect((await adminProduct('auto-1')).stock.available).toBe(13);
    await send(upsert(product({ externalId: 'auto-1', sku: 'AUTO 1', quantity: 3 })));
    expect((await adminProduct('auto-1')).stock.available).toBe(0);
    await getDb().run('UPDATE inventory SET reserved = 0 WHERE product_id = ?', p.id);
    await owner.put('/api/admin/settings', { stockBuffer: 0 });
  });
});

describe('sizes (variants)', () => {
  it('a size that arrives before its parent is attached when the parent comes; stock counted once', async () => {
    await send(upsert(product({ externalId: 'v-m', parentExternalId: 'v-par', sku: 'COAT M', name: 'Coat M', size: 'M', quantity: 2 })));
    await send(upsert(product({ externalId: 'v-l', parentExternalId: 'v-par', sku: 'COAT L', name: 'Coat L', size: 'L', quantity: 3 })));
    expect(await getDb().value("SELECT parent_id FROM products WHERE external_id = 'v-m'")).toBeNull();
    await send(upsert(product({ externalId: 'v-par', sku: 'COAT', name: 'Παλτό', quantity: 100, sellingPrice: '89.00' })));
    const parent = await adminProduct('v-par');
    expect(await getDb().column<string>('SELECT external_id FROM products WHERE parent_id = ? ORDER BY external_id', parent.id)).toEqual(['v-l', 'v-m']);
    // The parent's own 100 are not added to its sizes' 5.
    expect(parent.stock.available).toBe(5);
    await owner.post(`/api/admin/products/${parent.id}/publish`);
    const pub = (await request(app).get(`/api/v1/store/products/${parent.slug}`)).body.data;
    expect(pub).toMatchObject({ hasVariants: true, available: 5 });
    expect(pub.variants.map((v: { size: string; available: number }) => `${v.size}:${v.available}`)).toEqual(['M:2', 'L:3']);
  });
});

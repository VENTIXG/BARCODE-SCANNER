/**
 * GDPR (lib/privacy.ts): a customer downloads everything the shop holds about them, and deletes
 * the account; staff do the same on a customer's request. Orders stay, detached, as tax law
 * requires; no secret ever leaves in an export.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
const address = { fullName: 'Ελένη Παπά', phone: '6900000001', street: 'Πατησίων 1', city: 'Αθήνα', postalCode: '10434', country: 'GR' };
let productId = 0;

const shopper = () => {
  const a = request.agent(app);
  return {
    agent: a,
    get: (p: string) => a.get(`/api/v1/store${p}`),
    post: (p: string, b?: unknown) => a.post(`/api/v1/store${p}`).set('x-shop-csrf', '1').send(b as object),
  };
};

/** A customer with an address, an order (with its link token) and something in the cart. */
async function customer(email: string) {
  const s = shopper();
  expect((await s.post('/account/register', { email, fullName: 'Ελένη Παπά', password: 'Kalimera-2026' })).status).toBe(201);
  expect((await s.post('/account/addresses', { ...address, isDefault: true })).status).toBe(201);
  await s.post('/cart/items', { productId, quantity: 1 });
  const q = await s.post('/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' });
  const o = await s.post('/checkout', { email, shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: q.body.data.grandTotal });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  await s.post('/cart/items', { productId, quantity: 2 });
  const id = (await getDb().value<number>('SELECT id FROM customers WHERE email = ?', email))!;
  return { s, id, order: o.body.data as { number: string; accessToken: string } };
}

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  await signed(app, 'post', EVENTS, { events: [upsert(product({ externalId: 'gdpr-1', sku: 'GDPR 1', barcode: null, name: 'Προϊόν', sellingPrice: '20.00', quantity: 50 }))] });
  productId = (await getDb().value<number>("SELECT id FROM products WHERE external_id = 'gdpr-1'"))!;
  expect((await owner.post(`/api/admin/products/${productId}/publish`)).status).toBe(200);
  expect((await owner.post('/api/admin/shipping-methods', { code: 'courier', name: 'Courier', kind: 'flat', price: '3.00', freeOver: null, countries: 'GR', codAllowed: true, codFee: '1', active: true, sort: 0 })).status).toBe(201);
});

describe('my data (download)', () => {
  it('everything about the account, as a file; never a password, token or internal id', async () => {
    const c = await customer('eleni@example.com');
    const res = await c.s.get('/account/export');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="ta-dedomena-mou.json"');
    expect(res.headers['cache-control']).toBe('no-store');
    const data = JSON.parse(res.text);
    expect(data.profile).toMatchObject({ email: 'eleni@example.com', fullName: 'Ελένη Παπά' });
    expect(data.addresses).toEqual([expect.objectContaining({ street: 'Πατησίων 1', postalCode: '10434', isDefault: true })]);
    expect(data.orders).toHaveLength(1);
    expect(data.orders[0]).toMatchObject({ number: c.order.number, paymentMethod: 'cod', shippingAddress: expect.objectContaining({ city: 'Αθήνα' }) });
    expect(data.orders[0].items).toEqual([expect.objectContaining({ sku: 'GDPR 1', quantity: 1 })]);
    expect(data.cart).toEqual([expect.objectContaining({ sku: 'GDPR 1', quantity: 2 })]);
    expect(data.emails.map((e: { subject: string }) => e.subject)).toEqual(expect.arrayContaining([`Λάβαμε την παραγγελία σας ${c.order.number}`]));
    const text = res.text.toLowerCase();
    for (const secret of ['password', 'hash', 'token', '"id"', 'customer_id', 'purchase', c.order.accessToken.toLowerCase()]) expect(text, secret).not.toContain(secret);
    const log = await getDb().get<{ details: { by: string } }>("SELECT details FROM audit_logs WHERE action = 'CUSTOMER.EXPORT' ORDER BY id DESC LIMIT 1");
    expect(log?.details).toEqual({ by: 'customer' });
  });

  it('only for the signed-in customer', async () => {
    expect((await request(app).get('/api/v1/store/account/export')).status).toBe(401);
  });
});

describe('deleting my account', () => {
  it('needs the password and the CSRF header', async () => {
    const c = await customer('nikos@example.com');
    const wrong = await c.s.post('/account/delete', { password: 'wrong' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.message).toBe('The current password is wrong');
    expect((await c.s.agent.post('/api/v1/store/account/delete').send({ password: 'Kalimera-2026' })).status).toBe(403);
    expect((await c.s.post('/account/delete', { password: 'Kalimera-2026', extra: 1 })).status).toBe(400);
    expect(await getDb().value('SELECT COUNT(*) FROM customers WHERE id = ?', c.id)).toBe(1);
  });

  it('deletes the account, its addresses, links and cart; the order stays, detached, and still opens by its link', async () => {
    const c = await customer('maria@example.com');
    await c.s.post('/account/request-reset', { email: 'maria@example.com' });
    expect(await getDb().value('SELECT COUNT(*) FROM customer_tokens WHERE customer_id = ?', c.id)).toBeGreaterThan(0);
    const res = await c.s.post('/account/delete', { password: 'Kalimera-2026' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ ordersKept: 1 });
    expect(String(res.headers['set-cookie'])).toMatch(/shop_customer=;/);
    expect((await c.s.get('/account/me')).status).toBe(401);
    expect((await shopper().post('/account/login', { email: 'maria@example.com', password: 'Kalimera-2026' })).body.error.code).toBe('BAD_CREDENTIALS');
    const db = getDb();
    expect(await db.value('SELECT COUNT(*) FROM customers WHERE id = ?', c.id)).toBe(0);
    expect(await db.value('SELECT COUNT(*) FROM customer_addresses WHERE customer_id = ?', c.id)).toBe(0);
    expect(await db.value('SELECT COUNT(*) FROM customer_tokens WHERE customer_id = ?', c.id)).toBe(0);
    expect(await db.value('SELECT COUNT(*) FROM carts WHERE customer_id = ?', c.id)).toBe(0);
    expect(await db.get('SELECT customer_id, email::text AS email FROM orders WHERE number = ?', c.order.number)).toEqual({ customer_id: null, email: 'maria@example.com' });
    const page = await shopper().get(`/orders/${c.order.number}?token=${encodeURIComponent(c.order.accessToken)}`);
    expect(page.status).toBe(200);
    const mail = await db.get<{ subject: string; body: string }>("SELECT subject, body FROM emails WHERE template = 'account_deleted' ORDER BY id DESC LIMIT 1");
    expect(mail?.subject).toMatch(/Ο λογαριασμός σας στο .+ διαγράφηκε/);
    expect(mail?.body).toContain('Οι παραγγελίες σας φυλάσσονται');
    const log = await db.get<{ entity_id: string; details: unknown }>("SELECT entity_id, details FROM audit_logs WHERE action = 'CUSTOMER.DELETED' ORDER BY id DESC LIMIT 1");
    expect(log).toEqual({ entity_id: String(c.id), details: { by: 'customer', ordersKept: 1 } });
    // The address is free again.
    expect((await shopper().post('/account/register', { email: 'maria@example.com', fullName: 'Μαρία', password: 'Kalimera-2026' })).status).toBe(201);
  });
});

describe('staff, on a customer\'s request', () => {
  let support: Awaited<ReturnType<typeof login>>;
  let orders: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    for (const [email, role] of [['support-gdpr@example.com', 'SUPPORT'], ['orders-gdpr@example.com', 'ORDER_MANAGER']] as const) {
      expect((await owner.post('/api/admin/users', { email, fullName: role, role, password: 'Temp-pass-123' })).status).toBe(201);
      const first = await login(app, email, 'Temp-pass-123');
      await first.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Own-pass-123456' });
    }
    support = await login(app, 'support-gdpr@example.com', 'Own-pass-123456');
    orders = await login(app, 'orders-gdpr@example.com', 'Own-pass-123456');
  });

  it('customer service downloads a customer\'s data; the export is recorded with who made it', async () => {
    const c = await customer('kostas@example.com');
    const res = await support.get(`/api/admin/customers/${c.id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="customer-${c.id}.json"`);
    expect(JSON.parse(res.text).profile.email).toBe('kostas@example.com');
    const log = await getDb().get<{ email: string; details: unknown }>(
      "SELECT u.email::text AS email, a.details FROM audit_logs a JOIN users u ON u.id = a.user_id WHERE a.action = 'CUSTOMER.EXPORT' ORDER BY a.id DESC LIMIT 1",
    );
    expect(log).toEqual({ email: 'support-gdpr@example.com', details: { by: 'staff' } });
    expect((await support.get('/api/admin/customers/999999/export')).status).toBe(404);
  });

  it('only administrators delete an account; the customer is told by e-mail', async () => {
    const c = await customer('anna@example.com');
    expect((await support.post(`/api/admin/customers/${c.id}/delete`)).status).toBe(403);
    expect((await orders.post(`/api/admin/customers/${c.id}/delete`)).status).toBe(403);
    const res = await owner.post(`/api/admin/customers/${c.id}/delete`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ordersKept: 1 });
    expect(await getDb().value('SELECT COUNT(*) FROM customers WHERE id = ?', c.id)).toBe(0);
    expect(await getDb().value("SELECT COUNT(*) FROM emails WHERE template = 'account_deleted' AND to_address = 'anna@example.com'")).toBe(1);
    expect((await owner.post(`/api/admin/customers/${c.id}/delete`)).status).toBe(404);
    expect((await c.s.get('/account/me')).status).toBe(401);
  });
});

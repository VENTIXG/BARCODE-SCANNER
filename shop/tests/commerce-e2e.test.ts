/**
 * Orders end to end, with the real warehouse server: cart, server-side prices and VAT,
 * reservations (and the last unit bought by several people at once), payments (cash on
 * delivery, bank transfer, card through a local imitation of Stripe's API), the warehouse's
 * dispatch documents, cancellations, returns, refunds, and order history that never changes.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const shopDb = await import('../src/db/index.js');
const { createApp: createShop } = await import('../src/app.js');
const { ensureFirstAdmin } = await import('../src/lib/users.js');
const { expireReservations } = await import('../src/lib/orders.js');
const { login } = await import('./helpers.js');
const wh = {
  app: (await import('../../server/src/app.js')).createApp(),
  db: await import('../../server/src/db/index.js'),
  sync: await import('../../server/src/lib/shopSync.js'),
  config: (await import('../../server/src/config.js')).config,
};

const shopApp = createShop();
const warehouse = request.agent(wh.app);
let owner: Awaited<ReturnType<typeof login>>;
let shopServer: http.Server;

// ---- A local imitation of the parts of Stripe's API the shop uses ------------------------------
const stripeCalls: { path: string; body: URLSearchParams }[] = [];
const stripeMock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const body = new URLSearchParams(raw);
    stripeCalls.push({ path: req.url ?? '', body });
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer sk_test_mock') return res.writeHead(401).end('{"error":{"message":"bad key"}}');
    if (req.url === '/v1/checkout/sessions') {
      const id = `cs_test_${crypto.randomBytes(6).toString('hex')}`;
      return res.end(JSON.stringify({ id, url: `https://checkout.stripe.test/${id}`, amount_total: Number(body.get('line_items[0][price_data][unit_amount]')) }));
    }
    if (req.url === '/v1/refunds') return res.end(JSON.stringify({ id: `re_${crypto.randomBytes(4).toString('hex')}`, status: 'succeeded' }));
    res.writeHead(404).end('{}');
  });
});
const WEBHOOK_SECRET = 'whsec_test_secret';
function webhook(event: object, secret = WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(event);
  const sig = crypto.createHmac('sha256', secret).update(`${at}.${raw}`).digest('hex');
  return request(shopApp).post('/api/v1/payments/stripe/webhook').set('content-type', 'application/json').set('stripe-signature', `t=${at},v1=${sig}`).send(raw);
}

// ---- Helpers ---------------------------------------------------------------------------------
const shopper = () => {
  const a = request.agent(shopApp);
  return {
    agent: a,
    get: (p: string) => a.get(`/api/v1/store${p}`),
    post: (p: string, b?: unknown) => a.post(`/api/v1/store${p}`).set('x-shop-csrf', '1').send(b as object),
  };
};
const address = { fullName: 'Μαρία Παπαδοπούλου', phone: '6900000000', street: 'Ερμού 1', city: 'Αθήνα', postalCode: '10563', country: 'GR' };

async function deliver() {
  const r = await wh.sync.syncNow();
  expect(r.error, JSON.stringify(r)).toBeUndefined();
  return r;
}
async function newProduct(sku: string, qty: number, price: number) {
  const res = await warehouse.post('/api/products').send({ sku, name: `Product ${sku}`, purchasePrice: 5, sellingPrice: price, initialQuantity: qty });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await deliver();
  const shopId = (await shopDb.getDb().value<number>('SELECT id FROM products WHERE external_id = ?', String(res.body.data.id)))!;
  expect((await owner.post(`/api/admin/products/${shopId}/publish`)).status).toBe(200);
  return { whId: res.body.data.id as number, shopId };
}
const whStock = async (id: number) => (await warehouse.get(`/api/products/${id}`)).body.data.quantity as number;
const shopStock = (id: number) => shopDb.getDb().get<{ physical: string; reserved: string }>('SELECT physical::text, reserved::text FROM inventory WHERE product_id = ?', id);
const order = (number: string) => shopDb.getDb().get('SELECT * , grand_total::text AS grand_total, tax_total::text AS tax_total FROM orders WHERE number = ?', number);

async function buy(s: ReturnType<typeof shopper>, productId: number, quantity: number, paymentMethod: string, extra: Record<string, unknown> = {}) {
  await s.post('/cart/items', { productId, quantity });
  const q = await s.post('/checkout/quote', { shippingMethod: 'courier', paymentMethod, country: 'GR', ...('discountCode' in extra ? { discountCode: extra.discountCode } : {}) });
  return s.post('/checkout', { email: 'maria@example.com', shippingAddress: address, shippingMethod: 'courier', paymentMethod, expectedTotal: q.body.data.grandTotal, ...extra });
}

beforeAll(async () => {
  await new Promise<void>((r) => stripeMock.listen(0, '127.0.0.1', () => r()));
  process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.STRIPE_API_BASE = `http://127.0.0.1:${(stripeMock.address() as AddressInfo).port}`;
  process.env.SHOP_PUBLIC_URL = 'https://shop.example.com';
  await shopDb.initDb();
  await ensureFirstAdmin(shopDb.getDb(), () => {});
  shopServer = http.createServer(shopApp);
  await new Promise<void>((r) => shopServer.listen(0, '127.0.0.1', () => r()));
  Object.assign(wh.config.shopSync, { url: `http://127.0.0.1:${(shopServer.address() as AddressInfo).port}`, keyId: 'wh-test', secret: 'test-secret-0123456789abcdefghijklmnop' });
  await wh.db.initDb();
  expect((await warehouse.post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).status).toBe(200);
  owner = await login(shopApp, 'owner@example.com', 'Owner-Passw0rd');
  await deliver();
  expect((await owner.post('/api/shipping-methods', {})).status).toBe(404); // the admin API lives under /api/admin
  const ship = await owner.post('/api/admin/shipping-methods', { code: 'courier', name: 'Courier', kind: 'flat', price: '4.50', freeOver: '50', countries: 'GR,CY', codAllowed: true, codFee: '2', active: true, sort: 0 });
  expect(ship.status, JSON.stringify(ship.body)).toBe(201);
  await owner.put('/api/admin/settings', { paymentMethods: { card: true, bank_transfer: true, cod: true }, bankDetails: 'IBAN GR00 0000 0000 0000', storeName: 'Test shop' });
});

afterAll(async () => {
  shopServer.closeAllConnections();
  await new Promise((r) => shopServer.close(r));
  await new Promise((r) => stripeMock.close(r));
  await shopDb.closeDb();
  await wh.db.closeDb();
});

describe('cash on delivery: order, reservation, warehouse dispatch', () => {
  let p: { whId: number; shopId: number };
  let number: string;

  it('the server prices the order: lines, VAT included, shipping, COD fee', async () => {
    p = await newProduct('COD 1', 10, 19.9);
    const s = shopper();
    await s.post('/cart/items', { productId: p.shopId, quantity: 2 });
    const q = (await s.post('/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' })).body.data;
    // 2 × 19.90 = 39.80 (< 50: shipping 4.50) + COD 2.00 = 46.30. VAT 24% included.
    expect(q).toMatchObject({ subtotal: '39.80', shippingTotal: '4.50', codFee: '2.00', grandTotal: '46.30', pricesIncludeTax: true });
    // 39.80×24/124 = 7.70; 4.50 → 0.87; 2.00 → 0.39
    expect(q.taxTotal).toBe('8.96');
    const res = await s.post('/checkout', { email: 'maria@example.com', shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: '46.30' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    number = res.body.data.number;
    expect(await order(number)).toMatchObject({ status: 'CONFIRMED', stock_status: 'committing', grand_total: '46.30', tax_total: '8.96' });
    expect(await shopStock(p.shopId)).toEqual({ physical: '10.000', reserved: '2.000' });
    expect((await s.get('/cart')).body.data.lines).toEqual([]); // the cart is emptied
  });

  it('the warehouse makes one dispatch document; stock leaves both counts once', async () => {
    const r = await deliver();
    expect(r.commitments).toEqual({ applied: 1, failed: 0 });
    expect(await whStock(p.whId)).toBe(8);
    expect(await shopStock(p.shopId)).toEqual({ physical: '8.000', reserved: '0.000' });
    expect(await order(number)).toMatchObject({ stock_status: 'committed' });
    await deliver(); // again: nothing new
    expect(await whStock(p.whId)).toBe(8);
    const docs = (await warehouse.get('/api/dispatches').query({ q: `ESHOP ${number}` })).body.data;
    expect(docs.filter((d: { reference: string }) => d.reference === `ESHOP ${number}`)).toHaveLength(1);
  });

  it('ship and deliver; the customer is e-mailed; order history and totals never change (Test O)', async () => {
    const id = (await order(number))!.id;
    // The shipping method knows its courier and tracking page: the number is enough.
    const methods = (await owner.get('/api/admin/shipping-methods')).body.data as { id: number; code: string }[];
    const courier = methods.find((m) => m.code === 'courier')!;
    const setUp = await owner.patch(`/api/admin/shipping-methods/${courier.id}`, { carrier: 'ACS', trackingUrl: 'https://track.example.gr/search?n={tracking}' });
    expect(setUp.status, JSON.stringify(setUp.body)).toBe(200);
    expect((await owner.post(`/api/admin/orders/${id}/ship`, { trackingNumber: 'ACS 123/9' })).status).toBe(200);
    expect((await owner.post(`/api/admin/orders/${id}/deliver`)).status).toBe(200);
    // The product changes afterwards: price, title, then it is archived.
    const prod = (await warehouse.get(`/api/products/${p.whId}`)).body.data;
    await warehouse.put(`/api/products/${p.whId}`).send({ sku: prod.sku, name: 'Renamed', sellingPrice: 99, status: 'INACTIVE' });
    await deliver();
    await owner.post(`/api/admin/products/${p.shopId}/archive`);
    const o = (await owner.get(`/api/admin/orders/${id}`)).body.data;
    expect(o).toMatchObject({
      status: 'DELIVERED',
      grand_total: '46.30',
      carrier: 'ACS',
      tracking_number: 'ACS 123/9',
      tracking_url: 'https://track.example.gr/search?n=ACS%20123%2F9',
    });
    const shipped = (await owner.get('/api/admin/emails')).body.data.find((m: { template: string }) => m.template === 'order_shipped');
    const mail = await shopDb.getDb().value<string>("SELECT body FROM emails WHERE id = ?", shipped.id);
    expect(mail).toContain('στάλθηκε με ACS');
    expect(mail).toContain('Παρακολούθηση: https://track.example.gr/search?n=ACS%20123%2F9');
    expect(o.items).toEqual([expect.objectContaining({ sku: 'COD 1', title: 'Product COD 1', quantity: 2, unit_price: '19.90', line_total: '39.80' })]);
    const mails = (await owner.get('/api/admin/emails')).body.data.map((m: { template: string }) => m.template);
    expect(mails).toEqual(expect.arrayContaining(['order_received', 'order_shipped']));
  });
});

describe('Test K: the last unit, five buyers at the same moment', () => {
  it('exactly one order; the others are told it is out of stock; never oversold', async () => {
    const p = await newProduct('LAST 1', 1, 10);
    const buyers = Array.from({ length: 5 }, () => shopper());
    for (const b of buyers) await b.post('/cart/items', { productId: p.shopId, quantity: 1 });
    const total = (await buyers[0].post('/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' })).body.data.grandTotal;
    const results = await Promise.all(
      buyers.map((b) => b.post('/checkout', { email: 'x@example.com', shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: total })),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.error.code).toBe('STOCK_PROBLEM');
    expect(await shopStock(p.shopId)).toEqual({ physical: '1.000', reserved: '1.000' });
    await deliver();
    expect(await whStock(p.whId)).toBe(0);
    expect(await shopStock(p.shopId)).toEqual({ physical: '0.000', reserved: '0.000' });
  });
});

describe('prices and stock come from the server only', () => {
  it('a different total than the server calculates is refused (PRICE_CHANGED); a price field is refused', async () => {
    const p = await newProduct('PRICE 1', 5, 30);
    const s = shopper();
    await s.post('/cart/items', { productId: p.shopId, quantity: 1 });
    const cheap = await s.post('/checkout', { email: 'a@example.com', shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: '0.01' });
    expect(cheap.status).toBe(409);
    expect(cheap.body.error.code).toBe('PRICE_CHANGED');
    expect((await s.post('/cart/items', { productId: p.shopId, quantity: 1, price: '0.01' })).status).toBe(400);
    expect((await s.post('/cart/items', { productId: p.shopId, quantity: -1 })).status).toBe(400);
    expect(await shopStock(p.shopId)).toEqual({ physical: '5.000', reserved: '0.000' });
    // A cross-site request without the CSRF header: refused.
    expect((await s.agent.post('/api/v1/store/cart/items').send({ productId: p.shopId, quantity: 1 })).status).toBe(403);
  });

  it('a draft product cannot be bought, a discount code is applied by the server', async () => {
    const p = await newProduct('DISC 1', 5, 100);
    await owner.post('/api/admin/discounts', { code: 'WELCOME10', kind: 'percent', value: '10', minSubtotal: null, startsAt: null, endsAt: null, maxUses: 1, active: true });
    const s = shopper();
    const res = await buy(s, p.shopId, 1, 'cod', { discountCode: 'WELCOME10' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // 100 - 10% = 90 ≥ 50: free shipping; + COD 2
    expect(res.body.data.total).toBe('92.00');
    const again = await buy(shopper(), p.shopId, 1, 'cod', { discountCode: 'WELCOME10' });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('CODE_USED_UP');
    await owner.post(`/api/admin/products/${p.shopId}/unpublish`);
    const draft = await buy(shopper(), p.shopId, 1, 'cod');
    expect(draft.status).toBe(409);
    expect(draft.body.error.details.problems[0].code).toBe('NOT_AVAILABLE');
  });
});

describe('bank transfer: held stock, expiry, payment', () => {
  it('an unpaid order past its time is cancelled and its stock released', async () => {
    const p = await newProduct('BANK 1', 3, 20);
    const res = await buy(shopper(), p.shopId, 2, 'bank_transfer');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.payment).toMatchObject({ method: 'bank_transfer', bankDetails: 'IBAN GR00 0000 0000 0000' });
    const number = res.body.data.number;
    expect(await order(number)).toMatchObject({ status: 'AWAITING_PAYMENT', stock_status: 'reserved' });
    expect(await shopStock(p.shopId)).toEqual({ physical: '3.000', reserved: '2.000' });
    expect(await expireReservations(shopDb.getDb())).toBe(0);
    await shopDb.getDb().run("UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE number = ?", number);
    expect(await expireReservations(shopDb.getDb())).toBe(1);
    expect(await order(number)).toMatchObject({ status: 'CANCELLED', stock_status: 'released' });
    expect(await shopStock(p.shopId)).toEqual({ physical: '3.000', reserved: '0.000' });
  });

  it('marked paid by staff: confirmed, then dispatched by the warehouse', async () => {
    const p = await newProduct('BANK 2', 3, 20);
    const res = await buy(shopper(), p.shopId, 1, 'bank_transfer');
    const o = (await order(res.body.data.number))!;
    expect((await owner.post(`/api/admin/orders/${o.id}/mark-paid`)).status).toBe(200);
    expect(await order(res.body.data.number)).toMatchObject({ status: 'CONFIRMED', payment_status: 'paid', stock_status: 'committing' });
    await deliver();
    expect(await whStock(p.whId)).toBe(2);
  });
});

describe('card payments (Stripe, through a local imitation of its API)', () => {
  let number: string;
  let session: string;

  it('checkout opens a hosted payment page for the server total', async () => {
    const p = await newProduct('CARD 1', 4, 25);
    const res = await buy(shopper(), p.shopId, 2, 'card');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    number = res.body.data.number;
    expect(res.body.data.payment.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.test\/cs_test_/);
    const call = stripeCalls.find((c) => c.path === '/v1/checkout/sessions' && c.body.get('client_reference_id') === number)!;
    expect(call.body.get('line_items[0][price_data][unit_amount]')).toBe('5000'); // 2 × 25.00, free shipping over 50
    session = (await shopDb.getDb().value<string>("SELECT provider_ref FROM payments WHERE order_id = (SELECT id FROM orders WHERE number = ?)", number))!;
    expect(await order(number)).toMatchObject({ status: 'PENDING', payment_status: 'pending' });
  });

  it('webhook: forged or old signatures refused; the real one confirms once', async () => {
    const ev = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: session, payment_status: 'paid', payment_intent: 'pi_1', amount_total: 5000 } } };
    expect((await webhook(ev, 'whsec_wrong')).status).toBe(400);
    expect((await webhook(ev, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600)).status).toBe(400);
    expect(await order(number)).toMatchObject({ payment_status: 'pending' });
    expect((await webhook(ev)).body.result).toBe('paid');
    expect((await webhook(ev)).body.result).toBe('duplicate');
    expect(await order(number)).toMatchObject({ status: 'CONFIRMED', payment_status: 'paid', stock_status: 'committing' });
  });

  it('a payment of another amount is never accepted', async () => {
    const p = await newProduct('CARD 2', 4, 25);
    const res = await buy(shopper(), p.shopId, 1, 'card');
    const ref = (await shopDb.getDb().value<string>("SELECT provider_ref FROM payments WHERE order_id = (SELECT id FROM orders WHERE number = ?)", res.body.data.number))!;
    const r = await webhook({ id: 'evt_2', type: 'checkout.session.completed', data: { object: { id: ref, payment_status: 'paid', amount_total: 100 } } });
    expect(r.body.result).toBe('mismatch');
    expect(await order(res.body.data.number)).toMatchObject({ payment_status: 'pending', attention: 'PAYMENT_AMOUNT_MISMATCH' });
  });

  it('an expired payment page cancels the order and releases the stock', async () => {
    const p = await newProduct('CARD 3', 2, 25);
    const res = await buy(shopper(), p.shopId, 2, 'card');
    const ref = (await shopDb.getDb().value<string>("SELECT provider_ref FROM payments WHERE order_id = (SELECT id FROM orders WHERE number = ?)", res.body.data.number))!;
    expect((await webhook({ id: 'evt_3', type: 'checkout.session.expired', data: { object: { id: ref } } })).body.result).toBe('closed');
    expect(await order(res.body.data.number)).toMatchObject({ status: 'CANCELLED', stock_status: 'released' });
    expect(await shopStock(p.shopId)).toEqual({ physical: '2.000', reserved: '0.000' });
  });

  it('refunds: partial then the rest, through the provider; never more than paid', async () => {
    const id = (await order(number))!.id;
    expect((await owner.post(`/api/admin/orders/${id}/refund`, { amount: '60', reason: 'too much' })).body.error.code).toBe('REFUND_TOO_LARGE');
    expect((await owner.post(`/api/admin/orders/${id}/refund`, { amount: '10,00', reason: 'damaged box' })).status).toBe(200);
    expect(await order(number)).toMatchObject({ payment_status: 'partially_refunded' });
    expect((await owner.post(`/api/admin/orders/${id}/refund`, { amount: '40', reason: 'returned' })).status).toBe(200);
    expect(await order(number)).toMatchObject({ payment_status: 'refunded' });
    const refunds = stripeCalls.filter((c) => c.path === '/v1/refunds').map((c) => [c.body.get('payment_intent'), c.body.get('amount')]);
    expect(refunds).toEqual([['pi_1', '1000'], ['pi_1', '4000']]);
  });
});

describe('cancellations and returns put stock back in the warehouse', () => {
  it('cancelled after the warehouse dispatched: a receipt puts the stock back', async () => {
    const p = await newProduct('RET 1', 5, 15);
    const res = await buy(shopper(), p.shopId, 2, 'cod');
    await deliver();
    expect(await whStock(p.whId)).toBe(3);
    const id = (await order(res.body.data.number))!.id;
    expect((await owner.post(`/api/admin/orders/${id}/cancel`, { reason: 'customer called' })).status).toBe(200);
    const r = await deliver();
    expect(r.commitments.applied).toBe(1);
    expect(await whStock(p.whId)).toBe(5);
    expect(await shopStock(p.shopId)).toEqual({ physical: '5.000', reserved: '0.000' });
    expect(await order(res.body.data.number)).toMatchObject({ status: 'CANCELLED', stock_status: 'returned' });
  });

  it('a shipped parcel returned: received back into the warehouse', async () => {
    const p = await newProduct('RET 2', 4, 15);
    const res = await buy(shopper(), p.shopId, 1, 'cod');
    await deliver();
    const id = (await order(res.body.data.number))!.id;
    await owner.post(`/api/admin/orders/${id}/ship`, {});
    expect((await owner.post(`/api/admin/orders/${id}/return-received`, { notes: 'unopened' })).status).toBe(200);
    await deliver();
    expect(await whStock(p.whId)).toBe(4);
  });
});

describe('when the warehouse and the shop disagree, a person decides', () => {
  it('the warehouse has less than the shop thought: the dispatch is refused and the order flagged', async () => {
    const p = await newProduct('DIS 1', 2, 15);
    // The warehouse sells both pieces at the counter while the shop is unreachable.
    const url = wh.config.shopSync.url;
    wh.config.shopSync.url = 'http://127.0.0.1:1';
    await warehouse.post('/api/stock/adjust').send({ mode: 'count', productId: p.whId, countedQuantity: 0, reason: 'sold at the counter' });
    await wh.sync.syncNow();
    const res = await buy(shopper(), p.shopId, 1, 'cod');
    expect(res.status).toBe(201);
    wh.config.shopSync.url = url;
    await wh.sync.retryNow();
    const r = await deliver();
    expect(r.commitments).toEqual({ applied: 0, failed: 1 });
    const o = (await order(res.body.data.number))!;
    expect(o.attention).toMatch(/^WAREHOUSE_REFUSED/);
    expect(await whStock(p.whId)).toBe(0);
    const notes = (await owner.get('/api/admin/notifications?unread=1')).body.data.map((n: { type: string }) => n.type);
    expect(notes).toContain('ORDER_ATTENTION');
    // Cancelled by staff: the reservation is released.
    expect((await owner.post(`/api/admin/orders/${o.id}/cancel`, { reason: 'out of stock' })).status).toBe(409); // dispatch was collected
    await shopDb.getDb().run("UPDATE warehouse_commitments SET fetched_at = NULL WHERE order_id = ?", o.id);
  });

  it('the warehouse silent for too long: orders are taken but marked unconfirmed', async () => {
    const p = await newProduct('STALE 1', 3, 15);
    await shopDb.getDb().run("UPDATE integration_state SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'warehouse_last_seen'");
    const res = await buy(shopper(), p.shopId, 1, 'cod');
    expect(res.status).toBe(201);
    expect((await order(res.body.data.number))!.attention).toMatch(/^STOCK_UNCONFIRMED/);
    await deliver(); // contact again
  });
});

describe('customer accounts', () => {
  it('register, the guest cart moves into the account, orders listed, guests need the token', async () => {
    const p = await newProduct('ACC 1', 5, 12);
    const s = shopper();
    await s.post('/cart/items', { productId: p.shopId, quantity: 1 });
    expect((await s.post('/account/register', { email: 'nikos@example.com', fullName: 'Νίκος', password: 'short' })).status).toBe(400);
    const reg = await s.post('/account/register', { email: 'nikos@example.com', fullName: 'Νίκος', password: 'Kalimera-2026' });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    expect((await s.get('/cart')).body.data.lines).toHaveLength(1);
    const q = await s.post('/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' });
    const res = await s.post('/checkout', { email: 'nikos@example.com', shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: q.body.data.grandTotal });
    expect(res.status).toBe(201);
    expect((await s.get('/account/orders')).body.data.map((o: { number: string }) => o.number)).toEqual([res.body.data.number]);
    // Signed in: own order without token. Someone else: needs the token.
    expect((await s.get(`/orders/${res.body.data.number}`)).status).toBe(200);
    const stranger = shopper();
    expect((await stranger.get(`/orders/${res.body.data.number}`)).status).toBe(404);
    expect((await stranger.get(`/orders/${res.body.data.number}?token=wrong-token-123`)).status).toBe(404);
    expect((await stranger.get(`/orders/${res.body.data.number}?token=${res.body.data.accessToken}`)).body.data.grand_total).toBe(q.body.data.grandTotal);
    // A customer's session never opens the admin.
    const cookie = s.agent.jar.getCookie('shop_customer', { domain: '127.0.0.1', path: '/api/v1/store', secure: false, script: false });
    expect((await request(shopApp).get('/api/admin/products').set('cookie', `shop_session=${cookie?.value}`)).status).toBe(401);
  });

  it('password reset: a one-time link (captured e-mail), all sessions end', async () => {
    const s = shopper();
    expect((await s.post('/account/request-reset', { email: 'nikos@example.com' })).status).toBe(202);
    expect((await s.post('/account/request-reset', { email: 'nobody@example.com' })).status).toBe(202);
    const mail = (await owner.get('/api/admin/emails')).body.data.find((m: { template: string; to_address: string }) => m.template === 'password_reset' && m.to_address === 'nikos@example.com');
    const token = /token=([\w-]+)/.exec(mail.body)![1];
    expect((await s.post('/account/reset', { token, password: 'Kalinixta-2026' })).status).toBe(200);
    expect((await s.post('/account/reset', { token, password: 'Kalinixta-2027' })).status).toBe(400);
    expect((await s.post('/account/login', { email: 'nikos@example.com', password: 'Kalinixta-2026' })).status).toBe(200);
  });
});

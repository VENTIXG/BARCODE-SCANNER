/**
 * Security of the shop, as tests.
 *
 * Every admin route, found by walking the Express routers (a route added later is covered by
 * itself):
 * - without a session: 401;
 * - without the CSRF header on a change: 403;
 * - for every role that lacks the route's permission: 403;
 * - no admin route without a permission.
 *
 * Then, one by one:
 * - customers cannot reach each other's data;
 * - forged, expired and borrowed tokens are refused;
 * - one-time links work once;
 * - cookies and headers are set as they should be;
 * - hostile input is refused without a crash;
 * - the request limits work;
 * - nothing private leaks into the store.
 */
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { can, ROLES, type Permission, type Role } from '../src/lib/permissions.js';
import { adminRouter } from '../src/routes/admin.js';
import { commerceRouter } from '../src/routes/adminCommerce.js';
import { importsRouter } from '../src/routes/imports.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

// ---- Finding the admin routes -------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Layer = { name: string; handle: any; route?: { path: string | string[]; methods: Record<string, boolean>; stack: Layer[] }; match(path: string): boolean };
interface Endpoint {
  method: string;
  path: string;
  permission: Permission | null;
}
const concrete = (p: string) => p.replace(/\{([^}]*)\}/g, '$1').replace(/:(\w+)/g, '1').replace(/\*(\w+)/g, 'x');

function routesOf(router: { stack: Layer[] }, prefix: string): Endpoint[] {
  const out: Endpoint[] = [];
  let routerWide: Permission | null = null;
  for (const l of router.stack) {
    if (l.route) {
      const own = l.route.stack.map((s) => s.handle?.permission as Permission | undefined).find(Boolean) ?? null;
      for (const path of ([] as unknown[]).concat(l.route.path)) {
        if (typeof path !== 'string') throw new Error(`A route has a path the security test cannot request: ${String(path)}`);
        for (const m of Object.keys(l.route.methods)) out.push({ method: m, path: prefix + concrete(path), permission: own ?? routerWide });
      }
    } else if (l.handle?.permission) routerWide = l.handle.permission;
    else if (Array.isArray(l.handle?.stack)) throw new Error('A nested router under the admin: teach the security test its mount path');
  }
  return out;
}

const app = createApp();
const endpoints = [adminRouter, commerceRouter, importsRouter].flatMap((r) => routesOf(r as never, '/api/admin'));
const changing = endpoints.filter((e) => !['get', 'head'].includes(e.method));
const OTHER_ROLES = ROLES.filter((r) => r !== 'SUPER_ADMIN');

// ---- Setup --------------------------------------------------------------------------------------

let owner: Awaited<ReturnType<typeof login>>;
const staff = {} as Record<Role, Awaited<ReturnType<typeof login>>>;
const shopper = () => {
  const a = request.agent(app);
  return {
    agent: a,
    get: (p: string) => a.get(`/api/v1/store${p}`),
    post: (p: string, b?: unknown) => a.post(`/api/v1/store${p}`).set('x-shop-csrf', '1').send(b as object),
    del: (p: string) => a.delete(`/api/v1/store${p}`).set('x-shop-csrf', '1'),
  };
};
const address = { fullName: 'Ελένη Παπά', phone: '6900000001', street: 'Πατησίων 1', city: 'Αθήνα', postalCode: '10434', country: 'GR' };
let productId = 0;
let draftSlug = '';

async function placeOrder(s: ReturnType<typeof shopper>, email: string) {
  await s.post('/cart/items', { productId, quantity: 1 });
  const q = await s.post('/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' });
  const r = await s.post('/checkout', { email, shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: q.body.data.grandTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data as { number: string; accessToken: string };
}

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  staff.SUPER_ADMIN = owner;
  for (const role of OTHER_ROLES) {
    const email = `${role.toLowerCase()}@example.com`;
    const created = await owner.post('/api/admin/users', { email, fullName: role, role, password: 'Temp-pass-123' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const first = await login(app, email, 'Temp-pass-123');
    expect((await first.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Own-pass-123456' })).status).toBe(200);
    staff[role] = await login(app, email, 'Own-pass-123456');
  }
  // A published product with stock, an unpublished one, and a shipping method.
  const sent = await signed(app, 'post', EVENTS, {
    events: [
      upsert(product({ externalId: 'sec-1', sku: 'SEC 1', barcode: null, name: 'Ασφαλές προϊόν', purchasePrice: '7.7700', sellingPrice: '20.00', quantity: 50 })),
      upsert(product({ externalId: 'sec-2', sku: 'SEC 2', barcode: null, name: 'Μη δημοσιευμένο', sellingPrice: '30.00', quantity: 5 })),
    ],
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  productId = (await getDb().value<number>("SELECT id FROM products WHERE external_id = 'sec-1'"))!;
  expect((await owner.post(`/api/admin/products/${productId}/publish`)).status).toBe(200);
  draftSlug = (await getDb().value<string>("SELECT slug FROM products WHERE external_id = 'sec-2'"))!;
  const ship = await owner.post('/api/admin/shipping-methods', { code: 'courier', name: 'Courier', kind: 'flat', price: '3.00', freeOver: null, countries: 'GR', codAllowed: true, codFee: '1', active: true, sort: 0 });
  expect(ship.status, JSON.stringify(ship.body)).toBe(201);
});

// ---- Every admin route ------------------------------------------------------------------------------

describe('the admin route list', () => {
  it('is found, and big enough to be the whole admin', () => {
    expect(endpoints.length).toBeGreaterThan(60);
  });
  it('every admin route requires a permission', () => {
    expect(endpoints.filter((e) => !e.permission).map((e) => `${e.method} ${e.path}`)).toEqual([]);
  });
});

describe('without a session', () => {
  it.each(endpoints.map((e) => [`${e.method.toUpperCase()} ${e.path}`, e] as const))('%s → 401', async (_n, e) => {
    expect((await (request(app) as any)[e.method](e.path).set('x-shop-csrf', '1').send({})).status).toBe(401);
  });
});

describe('a change without the CSRF header is refused, even for the owner', () => {
  it.each(changing.map((e) => [`${e.method.toUpperCase()} ${e.path}`, e] as const))('%s → 403', async (_n, e) => {
    const res = await (owner.agent as any)[e.method](e.path).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe('Missing request header');
  });
});

describe('a role without the permission gets 403', () => {
  const cases = OTHER_ROLES.flatMap((role) =>
    endpoints.filter((e) => e.permission && !can(role, e.permission)).map((e) => [`${role}: ${e.method.toUpperCase()} ${e.path}`, role, e] as const),
  );
  it('read-only staff can change nothing at all', () => {
    expect(changing.every((e) => cases.some(([, role, c]) => role === 'READ_ONLY' && c === e) || (e.permission && can('READ_ONLY', e.permission)))).toBe(true);
    expect(changing.filter((e) => e.permission && can('READ_ONLY', e.permission)).map((e) => `${e.method} ${e.path}`)).toEqual(['post /api/admin/notifications/read']);
  });
  it.each(cases)('%s → 403', async (_n, role, e) => {
    const res = await (staff[role].agent as any)[e.method](e.path).set('x-shop-csrf', '1').send({});
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

// ---- Customers --------------------------------------------------------------------------------------

describe('customers cannot reach each other', () => {
  const a = shopper();
  const b = shopper();
  let orderA: { number: string; accessToken: string };
  let addressA = 0;

  beforeAll(async () => {
    expect((await a.post('/account/register', { email: 'a@example.com', fullName: 'A', password: 'Kalimera-2026' })).status).toBe(201);
    expect((await b.post('/account/register', { email: 'b@example.com', fullName: 'B', password: 'Kalimera-2026' })).status).toBe(201);
    orderA = await placeOrder(a, 'a@example.com');
    addressA = (await a.post('/account/addresses', { ...address, isDefault: true })).body.data.id;
  });

  it("B does not see A's orders, by list or by number", async () => {
    expect((await b.get('/account/orders')).body.data).toEqual([]);
    expect((await b.get(`/orders/${orderA.number}`)).status).toBe(404);
    expect((await a.get(`/orders/${orderA.number}`)).status).toBe(200);
  });

  it("B cannot see or delete A's addresses", async () => {
    expect((await b.get('/account/addresses')).body.data).toEqual([]);
    expect((await b.del(`/account/addresses/${addressA}`)).status).toBe(404);
    expect(await getDb().value('SELECT COUNT(*) FROM customer_addresses WHERE id = ?', addressA)).toBe(1);
  });

  it('a guest needs the exact token; a wrong one looks like a missing order', async () => {
    const guest = shopper();
    const missing = await guest.get('/orders/2099-999999?token=x');
    const wrong = await guest.get(`/orders/${orderA.number}?token=${'A'.repeat(32)}`);
    expect(wrong.status).toBe(404);
    expect(wrong.body).toEqual(missing.body);
    expect((await guest.get(`/orders/${orderA.number}?token=${orderA.accessToken}`)).status).toBe(200);
    expect((await guest.get(`/orders/${orderA.number}`)).status).toBe(404);
  });

  it("a customer's session never opens the admin, and staff sessions never act as a customer", async () => {
    const cookie = (await a.agent.post('/api/v1/store/account/login').set('x-shop-csrf', '1').send({ email: 'a@example.com', password: 'Kalimera-2026' })).headers['set-cookie'] as unknown as string[];
    const token = cookie.find((c) => c.startsWith('shop_customer='))!.split(';')[0].split('=')[1];
    expect((await request(app).get('/api/admin/auth/me').set('Cookie', `shop_session=${token}`)).status).toBe(401);
    const staffToken = jwt.sign({ sub: '1', tv: 0 }, config.jwtSecret, { algorithm: 'HS256', audience: 'staff', expiresIn: '1h' });
    expect((await request(app).get('/api/v1/store/account/me').set('Cookie', `shop_customer=${staffToken}`)).status).toBe(401);
  });

  it('odd ids are refused without a crash', async () => {
    for (const id of ['abc', '1e9999', '-1', '99999999999999999999']) expect((await a.del(`/account/addresses/${id}`)).status).toBeLessThan(500);
  });
});

describe('tokens', () => {
  const forge = (payload: object, opts: jwt.SignOptions, secret = config.jwtSecret) => jwt.sign(payload, secret, opts);
  it.each([
    ['signed with another secret', () => forge({ sub: '1', tv: 0 }, { algorithm: 'HS256', audience: 'staff' }, 'x'.repeat(48))],
    ['expired', () => forge({ sub: '1', tv: 0, exp: Math.floor(Date.now() / 1000) - 60 }, { algorithm: 'HS256', audience: 'staff' })],
    ['for customers', () => forge({ sub: '1', tv: 0 }, { algorithm: 'HS256', audience: 'customer' })],
    ['without an audience', () => forge({ sub: '1', tv: 0 }, { algorithm: 'HS256' })],
    ['an old token version', () => forge({ sub: '1', tv: -1 }, { algorithm: 'HS256', audience: 'staff' })],
    ['"alg: none"', () => `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"1","tv":0,"aud":"staff"}').toString('base64url')}.`],
    ['garbage', () => 'not.a.token'],
  ])('an admin token %s is refused', async (_n, make) => {
    expect((await request(app).get('/api/admin/auth/me').set('Cookie', `shop_session=${make()}`)).status).toBe(401);
  });

  it('a password-reset link works once, and only for a reset', async () => {
    const s = shopper();
    await s.post('/account/register', { email: 'reset@example.com', fullName: 'R', password: 'Kalimera-2026' });
    const verify = (await getDb().value<string>("SELECT body FROM emails WHERE to_address = 'reset@example.com' AND template = 'verify_email'"))!;
    const verifyToken = /token=([A-Za-z0-9_-]+)/.exec(verify)![1];
    expect((await s.post('/account/reset', { token: verifyToken, password: 'Kalinixta-2026' })).body.error.code).toBe('BAD_TOKEN');
    await s.post('/account/request-reset', { email: 'reset@example.com' });
    const mail = (await getDb().value<string>("SELECT body FROM emails WHERE to_address = 'reset@example.com' AND template = 'password_reset' ORDER BY id DESC LIMIT 1"))!;
    const token = /token=([A-Za-z0-9_-]+)/.exec(mail)![1];
    expect((await s.post('/account/reset', { token, password: 'Kalinixta-2026' })).status).toBe(200);
    expect((await s.post('/account/reset', { token, password: 'Kalimera-2027' })).body.error.code).toBe('BAD_TOKEN');
    expect((await s.get('/account/me')).status).toBe(401); // the reset ended every session
  });

  it('signing in says the same for an unknown e-mail and a wrong password', async () => {
    const unknown = await shopper().post('/account/login', { email: 'nobody-here@example.com', password: 'Kalimera-2026' });
    const wrong = await shopper().post('/account/login', { email: 'a@example.com', password: 'Wrong-pass-2026' });
    expect([unknown.status, unknown.body.error]).toEqual([wrong.status, wrong.body.error]);
  });

  it('a deactivated staff member is signed out at once', async () => {
    const support = staff.SUPPORT;
    expect((await support.get('/api/admin/auth/me')).status).toBe(200);
    const id = (await getDb().value<number>("SELECT id FROM users WHERE email = 'support@example.com'"))!;
    expect((await owner.patch(`/api/admin/users/${id}`, { isActive: false })).status).toBe(200);
    expect((await support.get('/api/admin/auth/me')).status).toBe(401);
    await owner.patch(`/api/admin/users/${id}`, { isActive: true });
  });
});

// ---- Cookies and headers ----------------------------------------------------------------------------

describe('cookies and headers', () => {
  it('the staff cookie is HttpOnly, SameSite=Strict and only for the admin API', async () => {
    const res = await request(app).post('/api/admin/auth/login').send({ email: 'owner@example.com', password: 'Owner-Passw0rd' });
    const c = (res.headers['set-cookie'] as unknown as string[]).find((x) => x.startsWith('shop_session='))!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Strict/i);
    expect(c).toMatch(/Path=\/api\/admin/);
  });

  it('the customer cookie is HttpOnly and only for the store API', async () => {
    const res = await request(app).post('/api/v1/store/account/login').set('x-shop-csrf', '1').send({ email: 'a@example.com', password: 'Kalimera-2026' });
    const c = (res.headers['set-cookie'] as unknown as string[]).find((x) => x.startsWith('shop_customer='))!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/Path=\/api\/v1\/store/);
  });

  it.each(['/health', '/api/v1/store/products', '/api/admin/auth/me', '/robots.txt', '/no-such-page'])('%s carries the security headers', async (path) => {
    const res = await request(app).get(path);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['referrer-policy']).toBeTruthy();
    const csp = res.headers['content-security-policy'] as string;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/https:|\*/);
  });

  it('only the configured storefront origins may read the store API from a browser', async () => {
    const res = await request(app).get('/api/v1/store/products').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

// ---- Hostile input --------------------------------------------------------------------------------

describe('hostile input', () => {
  it('a body over the limit is refused', async () => {
    const res = await shopper().post('/cart/items', { productId, quantity: 1, junk: 'x'.repeat(1_100_000) });
    expect(res.status).toBe(413);
  });

  it('malformed JSON is a 400, not a crash', async () => {
    const res = await request(app).post('/api/v1/store/cart/items').set('x-shop-csrf', '1').set('content-type', 'application/json').send('{"productId": 1,');
    expect(res.status).toBe(400);
  });

  it('__proto__ in a body pollutes nothing', async () => {
    const res = await owner.agent.put('/api/admin/settings').set('x-shop-csrf', '1').set('content-type', 'application/json').send('{"__proto__": {"polluted": true}, "storeName": "Ασφαλές"}');
    expect(res.status).toBeLessThan(500);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const reg = await shopper().agent.post('/api/v1/store/account/register').set('x-shop-csrf', '1').set('content-type', 'application/json')
      .send('{"email":"p@example.com","fullName":"P","password":"Kalimera-2026","constructor":{"prototype":{"polluted":true}}}');
    expect(reg.status).toBe(400);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each([
    ['repeated parameters', '/api/v1/store/products?q=a&q=b&page=1&page=2'],
    ['array syntax', '/api/v1/store/products?page[]=1&sort[x]=y'],
    ['SQL in the search', `/api/v1/store/products?q=${encodeURIComponent("' OR 1=1 --")}`],
    ['LIKE wildcards in the search', '/api/v1/store/products?q=%25%25_'],
    ['a NUL character', '/api/v1/store/products?q=a%00b'],
    ['a huge page number', '/api/v1/store/products?page=99999999999999999999'],
  ])('%s: answered without a crash, nothing leaks', async (_n, url) => {
    const res = await request(app).get(url);
    expect(res.status).toBeLessThan(500);
    if (res.status === 200) expect(res.body.data.items?.length ?? 0).toBeLessThanOrEqual(1);
  });

  it('a NUL character in a body is refused, not stored', async () => {
    const res = await shopper().post('/account/register', { email: 'nul@example.com', fullName: 'a\u0000b', password: 'Kalimera-2026' });
    expect(res.status).toBe(400);
    expect(await getDb().value("SELECT COUNT(*) FROM customers WHERE email = 'nul@example.com'")).toBe(0);
  });

  it.each([
    ['an SVG with a script', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['an HTML page', Buffer.from('<!doctype html><script>alert(1)</script>')],
    ['a PNG header and nothing else', Buffer.from('89504e470d0a1a0a', 'hex')],
  ])('an upload that is %s is refused as an image', async (_n, data) => {
    const res = await owner.raw(`/api/admin/products/${productId}/images`, data);
    expect(res.body.error?.code).toBe('BAD_IMAGE');
  });

  it.each(['/media/..%2f..%2fetc%2fpasswd', '/media/1%00.png', '/%2e%2e/%2e%2e/etc/passwd', '/admin/..%2f..%2fpackage.json', '/api/admin/backups/..%2f..%2fetc%2fpasswd'])(
    'path tricks lead nowhere: %s',
    async (path) => {
      const res = await owner.agent.get(path);
      // Either refused, or the page shell any unknown address gets: never a file from the disk.
      if (res.status === 200) expect(res.text).toMatch(/<!doctype html>/i);
      else expect([400, 401, 403, 404]).toContain(res.status);
      expect(res.text).not.toMatch(/root:|"dependencies"/);
    },
  );
});

// ---- Limits -----------------------------------------------------------------------------------------

describe('request limits', () => {
  it('one address cannot flood the shop: 429 with the standard headers', async () => {
    const before = config.requestsPerMinute;
    config.requestsPerMinute = 5;
    try {
      const small = createApp();
      const answers = [];
      for (let i = 0; i < 7; i++) answers.push(await request(small).get('/api/v1/store/settings'));
      expect(answers.slice(0, 5).every((r) => r.status === 200)).toBe(true);
      expect(answers[6].status).toBe(429);
      expect(answers[6].body.error.code).toBe('RATE_LIMITED');
      expect(answers[6].headers.ratelimit).toBeTruthy();
      expect((await request(small).get('/health')).status).toBe(200); // health checks are never limited
    } finally {
      config.requestsPerMinute = before;
    }
  });

  it('guessing a password is stopped after 30 tries', async () => {
    const fresh = createApp();
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await request(fresh).post('/api/admin/auth/login').send({ email: 'owner@example.com', password: `guess-${i}` })).status;
    expect(last).toBe(429);
  });
});

// ---- Nothing private in the store ------------------------------------------------------------------------

describe('nothing private reaches the store', () => {
  const PRIVATE = /purchase|cost_price|supplier|wh_status|external_id|reserved|password|token_version/i;
  const keysOf = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(keysOf) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : []);

  it.each(['/api/v1/store/products', '/api/v1/store/categories', '/api/v1/store/brands', '/api/v1/store/settings'])('%s has no private fields', async (path) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(200);
    expect(keysOf(res.body).filter((k) => PRIVATE.test(k))).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain('7.77');
  });

  it('the product page has no private fields, and an unpublished product is not there', async () => {
    const slug = (await getDb().value<string>('SELECT slug FROM products WHERE id = ?', productId))!;
    const res = await request(app).get(`/api/v1/store/products/${slug}`);
    expect(res.status).toBe(200);
    expect(keysOf(res.body).filter((k) => PRIVATE.test(k))).toEqual([]);
    expect((await request(app).get(`/api/v1/store/products/${draftSlug}`)).status).toBe(404);
  });

  it('a server error shows no internals', async () => {
    const id = crypto.randomUUID();
    const res = await request(app).get('/api/v1/store/products?sort=price_asc&page=0').set('x-request-id', `req-${id}`);
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.ts:|SELECT |stack/i);
  });
});

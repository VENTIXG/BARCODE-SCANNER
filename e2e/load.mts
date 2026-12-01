/**
 * Load test of the e-shop: the built server in production mode on a PostgreSQL server, many
 * shoppers at once. Not part of `npm run e2e`:
 *
 *   npm run shop:build
 *   TEST_DATABASE_URL=postgres://postgres:pw@localhost:5432/postgres npx tsx e2e/load.mts [shoppers=50] [seconds=60] [products=2000]
 *
 * Every shopper has its own address (X-Forwarded-For, the shop trusts one proxy as behind
 * Caddy) and cookies, so the per-address limits apply as for real people. A shopper browses
 * the catalog, searches, opens products, adds to the cart and sometimes checks out (cash on
 * delivery), with a short pause between steps. Reported per kind of request: count, errors,
 * p50/p95/p99/max and requests per second, and the server's memory.
 *
 * Then the last units: 40 shoppers buy one of a product with 10 left, at the same moment:
 * exactly 10 orders, and the stock is never oversold.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const SHOPPERS = Number(process.argv[2] ?? 50);
const SECONDS = Number(process.argv[3] ?? 60);
const PRODUCTS = Number(process.argv[4] ?? 2000);
const PORT = Number(process.env.LOAD_PORT ?? 4795);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const server = process.env.TEST_DATABASE_URL?.trim();
if (!server) throw new Error('Set TEST_DATABASE_URL (a PostgreSQL server)');
if (!fs.existsSync(path.join(ROOT, 'shop/dist/index.js'))) throw new Error('Build first: npm run shop:build');

const KEY = { id: 'wh-load', secret: crypto.randomBytes(24).toString('hex') };
const ADMIN = { email: 'owner@example.com', password: `Load-${crypto.randomBytes(6).toString('hex')}-1` };
const log = (...a: unknown[]) => console.log('[load]', ...a);

// ---- A database and a server of its own -------------------------------------------------------
const dbName = `shop_load_${crypto.randomBytes(4).toString('hex')}`;
const admin = new pg.Client({ connectionString: server });
await admin.connect();
await admin.query(`CREATE DATABASE ${dbName}`);
const url = new URL(server);
url.pathname = `/${dbName}`;

// LOAD_NODE_ARGS="--cpu-prof --cpu-prof-dir=/tmp/prof": a CPU profile of the server, written when it stops.
const child = spawn(process.execPath, [...(process.env.LOAD_NODE_ARGS?.split(' ').filter(Boolean) ?? []), 'shop/dist/index.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    SHOP_PORT: String(PORT),
    SHOP_DATABASE_URL: url.toString(),
    SHOP_JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    SHOP_ADMIN_EMAIL: ADMIN.email,
    SHOP_ADMIN_PASSWORD: ADMIN.password,
    WAREHOUSE_KEYS: `${KEY.id}:${KEY.secret}`,
    SHOP_PUBLIC_URL: 'https://shop.example.gr',
    SHOP_TRUST_PROXY: '1',
    SHOP_BACKUP_DIR: '',
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
child.stderr.on('data', (d) => process.env.LOAD_VERBOSE && process.stderr.write(d));
let stopped = false;
async function cleanup() {
  if (stopped) return;
  stopped = true;
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 1000));
  if (process.env.LOAD_KEEP_DB) console.log(`[load] database kept: ${url.toString().replace(/:[^:@/]+@/, ':***@')}`);
  else await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
  await admin.end();
}
process.on('SIGINT', () => void cleanup().then(() => process.exit(130)));
for (let i = 0; i < 120; i++) {
  try {
    if ((await fetch(`${BASE}/health`)).ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 500));
}

// ---- A client per shopper: own address, own cookies -------------------------------------------
class Client {
  cookies = new Map<string, string>();
  constructor(public ip: string) {}
  async req(method: string, p: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { 'X-Forwarded-For': this.ip, ...extra };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET') headers['x-shop-csrf'] = '1';
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${BASE}${p}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const v = pair.slice(i + 1);
      if (v) this.cookies.set(pair.slice(0, i), v);
      else this.cookies.delete(pair.slice(0, i));
    }
    const text = await res.text();
    let json: { data?: unknown; error?: { code?: string } } | null = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json };
  }
}

const owner = new Client('10.0.0.1');
const login = await owner.req('POST', '/api/admin/auth/login', ADMIN);
if (login.status !== 200) throw new Error(`admin login ${login.status}`);

async function events(list: unknown[]) {
  const raw = JSON.stringify({ events: list });
  const ts = String(Math.floor(Date.now() / 1000));
  const rid = crypto.randomUUID();
  const sig = `v1=${crypto.createHmac('sha256', KEY.secret).update(`${ts}.${rid}.`).update(raw).digest('hex')}`;
  const r = await fetch(`${BASE}/api/v1/integrations/warehouse/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-warehouse-key-id': KEY.id, 'x-warehouse-timestamp': ts, 'x-warehouse-request-id': rid, 'x-warehouse-signature': sig },
    body: raw,
  });
  if (!r.ok) throw new Error(`events ${r.status} ${await r.text()}`);
}

// ---- The catalog ------------------------------------------------------------------------------
const WORDS = ['πουκάμισο', 'τσάντα', 'κούπα', 'κερί', 'παπούτσι', 'φουλάρι', 'ρολόι', 'σακίδιο', 'πετσέτα', 'γυαλιά'];
const COLORS = ['μαύρο', 'λευκό', 'μπλε', 'κόκκινο', 'πράσινο'];
let version = BigInt(Date.now()) * 1000n;
const t0 = performance.now();
for (let start = 0; start < PRODUCTS; start += 500) {
  const batch = [];
  for (let i = start; i < Math.min(PRODUCTS, start + 500); i++) {
    batch.push({
      id: `e-${crypto.randomUUID()}`,
      type: 'product.updated',
      version: String(++version),
      product: {
        externalId: `L${i}`, sku: `LOAD-${i}`, barcode: null, name: `${WORDS[i % WORDS.length]} ${COLORS[i % COLORS.length]} ${i}`,
        description: 'Προϊόν για τη δοκιμή φόρτου.', category: 'Δοκιμή', supplier: 'Δοκιμή', unit: 'pcs', status: 'ACTIVE',
        purchasePrice: '5.0000', sellingPrice: (10 + (i % 90)).toFixed(2), quantity: 100_000,
      },
    });
  }
  await events(batch);
}
const ids: number[] = [];
for (let page = 1; ids.length < PRODUCTS; page++) {
  const r = await owner.req('GET', `/api/admin/products?pageSize=200&page=${page}`);
  const items = ((r.json?.data as { items?: { id: number }[] })?.items ?? []) as { id: number }[];
  if (!items.length) break;
  ids.push(...items.map((x) => x.id));
}
for (let i = 0; i < ids.length; i += 1000) await owner.req('POST', '/api/admin/products/bulk', { ids: ids.slice(i, i + 1000), action: 'publish' });
await owner.req('POST', '/api/admin/shipping-methods', { code: 'courier', name: 'Courier', kind: 'flat', price: '3.50', freeOver: '50', countries: 'GR', codAllowed: true, codFee: '2', active: true, sort: 0 });
await owner.req('PUT', '/api/admin/settings', { storeMode: 'open', paymentMethods: { card: false, bank_transfer: true, cod: true } });
const slugs = ((await owner.req('GET', '/api/v1/store/products?pageSize=48')).json?.data as { items: { slug: string; productId: number }[] }).items;
log(`${PRODUCTS} products ready in ${Math.round((performance.now() - t0) / 1000)} s`);

// ---- Shoppers ---------------------------------------------------------------------------------
const samples = new Map<string, number[]>();
const errors = new Map<string, number>();
let orders = 0;
async function timed(label: string, fn: () => Promise<{ status: number }>, ok = (s: number) => s < 400) {
  const t = performance.now();
  let status = 0;
  try {
    status = (await fn()).status;
  } catch {
    status = -1;
  }
  const ms = performance.now() - t;
  (samples.get(label) ?? samples.set(label, []).get(label)!).push(ms);
  if (!ok(status)) errors.set(`${label} ${status}`, (errors.get(`${label} ${status}`) ?? 0) + 1);
  return status;
}
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const pause = () => new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
const address = { fullName: 'Πελάτης Δοκιμής', phone: '6900000000', street: 'Οδός 1', city: 'Αθήνα', postalCode: '10431', country: 'GR' };

async function shopper(n: number, until: number) {
  const c = new Client(`10.1.${Math.floor(n / 250)}.${(n % 250) + 1}`);
  while (Date.now() < until) {
    await timed('list', () => c.req('GET', `/api/v1/store/products?page=${1 + Math.floor(Math.random() * 20)}&pageSize=24`));
    await pause();
    if (Math.random() < 0.4) {
      await timed('search', () => c.req('GET', `/api/v1/store/products?q=${encodeURIComponent(pick(WORDS))}&pageSize=24`));
      await pause();
    }
    const p = pick(slugs);
    await timed('product', () => c.req('GET', `/api/v1/store/products/${encodeURIComponent(p.slug)}`));
    await pause();
    if (Math.random() < 0.5) {
      await timed('cart add', () => c.req('POST', '/api/v1/store/cart/items', { productId: p.productId, quantity: 1 }));
      await timed('cart', () => c.req('GET', '/api/v1/store/cart'));
      await pause();
    }
    if (Math.random() < 0.15) {
      const q = await c.req('POST', '/api/v1/store/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' });
      const total = (q.json?.data as { grandTotal?: string; lines?: unknown[] })?.grandTotal;
      if (q.status === 200 && (q.json?.data as { lines: unknown[] }).lines.length) {
        const s = await timed(
          'checkout',
          () => c.req('POST', '/api/v1/store/checkout', { email: `load${n}@example.com`, shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: total }),
          (st) => st === 201,
        );
        if (s === 201) orders++;
      }
      await pause();
    }
  }
}

const rss = () => {
  try {
    return Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${child.pid}/status`, 'utf8'))?.[1]) / 1024);
  } catch {
    return null;
  }
};
// One request at a time first: what each costs without any waiting.
const alone: string[] = ['| Request alone | median ms |', '|---|---:|'];
{
  const c = new Client('10.3.0.1');
  const kinds: [string, () => Promise<unknown>][] = [
    ['list', () => c.req('GET', '/api/v1/store/products?page=7&pageSize=24')],
    ['search', () => c.req('GET', `/api/v1/store/products?q=${encodeURIComponent(WORDS[3])}&pageSize=24`)],
    ['product', () => c.req('GET', `/api/v1/store/products/${encodeURIComponent(slugs[5].slug)}`)],
    ['cart add', () => c.req('POST', '/api/v1/store/cart/items', { productId: slugs[5].productId, quantity: 1 })],
    ['cart', () => c.req('GET', '/api/v1/store/cart')],
  ];
  for (const [label, fn] of kinds) {
    const times: number[] = [];
    for (let i = 0; i < 25; i++) {
      const t = performance.now();
      await fn();
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    alone.push(`| ${label} | ${times[12].toFixed(1)} |`);
  }
  console.log(alone.join('\n'));
}

const before = rss();
const until = Date.now() + SECONDS * 1000;
const started = performance.now();
let peak = 0;
const watch = setInterval(() => (peak = Math.max(peak, rss() ?? 0)), 1000);
await Promise.all(Array.from({ length: SHOPPERS }, (_, i) => shopper(i, until)));
clearInterval(watch);
const elapsed = (performance.now() - started) / 1000;

// ---- The last units ---------------------------------------------------------------------------
await events([{ id: `e-${crypto.randomUUID()}`, type: 'product.updated', version: String(++version), product: { externalId: 'LAST', sku: 'LAST-10', barcode: null, name: 'Τελευταία κομμάτια', category: 'Δοκιμή', supplier: 'Δοκιμή', unit: 'pcs', status: 'ACTIVE', purchasePrice: '5.0000', sellingPrice: '30.00', quantity: 10 } }]);
const last = ((await owner.req('GET', '/api/admin/products?q=LAST-10')).json?.data as { items: { id: number }[] }).items[0].id;
await owner.req('POST', `/api/admin/products/${last}/publish`);
const racers = Array.from({ length: 40 }, (_, i) => new Client(`10.2.0.${i + 1}`));
for (const r of racers) await r.req('POST', '/api/v1/store/cart/items', { productId: last, quantity: 1 });
const totals = await Promise.all(racers.map(async (r) => (await r.req('POST', '/api/v1/store/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' })).json?.data as { grandTotal: string }));
const raced = await Promise.all(
  racers.map((r, i) => r.req('POST', '/api/v1/store/checkout', { email: `race${i}@example.com`, shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: totals[i].grandTotal })),
);
const won = raced.filter((r) => r.status === 201).length;
const refused = raced.filter((r) => r.json?.error?.code === 'STOCK_PROBLEM' || r.json?.error?.code === 'PRICE_CHANGED').length;
const db = new pg.Client({ connectionString: url.toString() });
await db.connect();
const stock = (await db.query("SELECT physical::int AS physical, reserved::int AS reserved FROM inventory WHERE product_id = $1", [last])).rows[0];
const reservedRows = (await db.query("SELECT COALESCE(SUM(quantity), 0)::int AS n FROM stock_reservations WHERE product_id = $1 AND status = 'active'", [last])).rows[0].n;
await db.end();

// ---- Report -----------------------------------------------------------------------------------
const pct = (a: number[], p: number) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const lines = ['| Request | Count | Errors | p50 ms | p95 ms | p99 ms | max ms |', '|---|---:|---:|---:|---:|---:|---:|'];
let all = 0;
for (const [label, a] of samples) {
  a.sort((x, y) => x - y);
  all += a.length;
  const errs = [...errors].filter(([k]) => k.startsWith(`${label} `)).reduce((s, [, v]) => s + v, 0);
  lines.push(`| ${label} | ${a.length} | ${errs} | ${pct(a, 50).toFixed(0)} | ${pct(a, 95).toFixed(0)} | ${pct(a, 99).toFixed(0)} | ${a.at(-1)!.toFixed(0)} |`);
}
console.log(`\n${SHOPPERS} shoppers for ${elapsed.toFixed(0)} s, ${PRODUCTS} products, PostgreSQL ${(await admin.query('SHOW server_version')).rows[0].server_version}`);
console.log(lines.join('\n'));
console.log(`\n${all} requests, ${(all / elapsed).toFixed(0)} per second; ${orders} orders placed.`);
console.log(`Errors: ${errors.size ? [...errors].map(([k, v]) => `${k} × ${v}`).join(', ') : 'none'}`);
console.log(`Server memory: ${before} MB before, ${peak} MB at most.`);
console.log(`Last units: 40 shoppers, 10 pieces: ${won} orders, ${refused} told the stock ran out; stock ${stock.physical}, reserved ${stock.reserved} (reservations ${reservedRows}).`);
const fine = won === 10 && stock.reserved === 10 && reservedRows === 10 && errors.size === 0;
await cleanup();
console.log(fine ? 'OK' : 'PROBLEMS: see above');
process.exit(fine ? 0 : 1);

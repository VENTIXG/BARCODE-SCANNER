/**
 * Sends product, stock and price changes to the e-shop.
 *
 * Database triggers (migration 103) put every changed product into shop_sync_outbox in the
 * same transaction as the change. This worker sends the CURRENT state of those products to
 * the shop (state, not deltas: sending the same state twice changes nothing), and removes a
 * row only after the shop confirmed it and only if no newer change arrived meanwhile.
 *
 *  - The shop is offline: rows stay, retried with growing pauses (5 s ... 1 h), never dropped.
 *  - This program is closed: rows are in the database and go out at the next start.
 *  - Versions only grow (a sequence), so the shop ignores a late, older state of a product.
 *  - A deleted product is sent as product.archived (the shop keeps its order history).
 *  - After a restore or a requested full comparison, the shop also receives the list of all
 *    products (catalog.snapshot), and archives the ones that no longer exist here, within
 *    safety limits it checks itself.
 *
 * Requests are signed (HMAC-SHA256 over timestamp, request id and body) with the key the shop
 * issued; the shop refuses unsigned, altered, old or repeated requests.
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { getDb, type DB } from '../db/index.js';
import { postDocument } from '../routes/documents.js';
import type { Actor } from './audit.js';
import { HttpError } from './errors.js';
import { subscribe } from './events.js';

export const SHOP_API = '/api/v1/integrations/warehouse';
export const SHOP_EVENTS_PATH = `${SHOP_API}/events`;
const BATCH = 200;
const TIMEOUT_MS = 20_000;

export interface ShopProductState {
  externalId: string;
  parentExternalId: string | null;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category: string | null;
  supplier: string | null;
  unit: string;
  size: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  /** Decimal strings: money is never sent as a binary floating-point number. */
  purchasePrice: string;
  sellingPrice: string | null;
  quantity: number;
}

export type ShopEvent =
  | { id: string; type: 'product.updated'; version: string; occurredAt: string; externalId: string; product: ShopProductState }
  | { id: string; type: 'product.archived'; version: string; occurredAt: string; externalId: string; sku: string }
  | { id: string; type: 'catalog.snapshot'; version: string; occurredAt: string; externalIds: string[] };

export interface ShopResult {
  id: string;
  status: 'applied' | 'duplicate' | 'stale' | 'held' | 'rejected';
  message?: string;
}

export const shopSyncConfigured = () => Boolean(config.shopSync.url && config.shopSync.keyId && config.shopSync.secret);

/** Same rule as the shop: an amount with at most `places` decimals, as text. */
const decimal = (n: number, places: number) => (Math.round((n + Number.EPSILON) * 10 ** places) / 10 ** places).toFixed(places);

/** Backoff after `attempts` failed deliveries: 5 s, 10 s, 20 s ... at most one hour. */
export const backoffSeconds = (attempts: number) => Math.min(3600, 5 * 2 ** Math.max(0, attempts - 1));

export function sign(secret: string, timestamp: string, requestId: string, body: string) {
  return `v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${requestId}.${body}`).digest('hex')}`;
}

async function state(key: string) {
  return (await getDb().value<string>('SELECT value FROM shop_sync_state WHERE key = ?', key)) ?? null;
}
async function setState(key: string, value: string | null) {
  await getDb().run(
    'INSERT INTO shop_sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    key,
    value,
  );
}

/** The products waiting to be sent whose time has come, oldest change first. */
async function dueEvents(): Promise<{ events: ShopEvent[]; rows: { product_id: number; version: string }[] }> {
  const rows = await getDb().all<{
    product_id: number;
    version: string;
    changed_at: string;
    outbox_sku: string;
    id: number | null;
    parent_id: number | null;
    sku: string;
    barcode: string | null;
    name: string;
    description: string | null;
    unit: string;
    size: string | null;
    status: 'ACTIVE' | 'INACTIVE';
    purchase_price: number;
    selling_price: number | null;
    category: string | null;
    supplier: string | null;
    quantity: number | null;
  }>(
    `SELECT o.product_id, o.version::text AS version, o.changed_at, o.sku AS outbox_sku,
            p.id, p.parent_id, p.sku::text AS sku, p.barcode::text AS barcode, p.name, p.description, p.unit, p.size,
            p.status, p.purchase_price, p.selling_price, c.name AS category, s.name AS supplier,
            (SELECT COALESCE(SUM(i.quantity), 0) FROM inventory i WHERE i.product_id = p.id) AS quantity
       FROM shop_sync_outbox o
       LEFT JOIN products p ON p.id = o.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
      WHERE o.next_attempt_at IS NULL OR o.next_attempt_at <= ims_now()
      ORDER BY o.version
      LIMIT ${BATCH}`,
  );
  const events = rows.map((r): ShopEvent => {
    const base = { id: `wh-${r.version}`, version: r.version, occurredAt: r.changed_at, externalId: String(r.product_id) };
    if (r.id == null) return { ...base, type: 'product.archived', sku: r.outbox_sku };
    return {
      ...base,
      type: 'product.updated',
      product: {
        externalId: String(r.id),
        parentExternalId: r.parent_id == null ? null : String(r.parent_id),
        sku: r.sku,
        barcode: r.barcode,
        name: r.name,
        description: r.description,
        category: r.category,
        supplier: r.supplier,
        unit: r.unit,
        size: r.size,
        status: r.status,
        purchasePrice: decimal(r.purchase_price, 4),
        sellingPrice: r.selling_price == null ? null : decimal(r.selling_price, 2),
        quantity: Number(r.quantity ?? 0),
      },
    };
  });
  return { events, rows: rows.map((r) => ({ product_id: r.product_id, version: r.version })) };
}

/** One signed request to the shop. Throws on network errors and on any answer but 200. */
export async function postEvents(events: ShopEvent[]): Promise<ShopResult[]> {
  const parsed = (await shopRequest('POST', SHOP_EVENTS_PATH, { source: 'warehouse-ims', sentAt: new Date().toISOString(), events })) as { results?: ShopResult[] };
  if (!Array.isArray(parsed.results)) throw new Error('Shop answer has no results');
  return parsed.results;
}

export interface ShopConnection {
  url: string;
  keyId: string;
  secret: string;
}

/** The shop's address as typed, checked: https, or plain http only to this computer (or when allowed). */
export function checkShopUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new ShopConnectionError('BAD_URL', 'The shop address is not valid (e.g. https://shop.example.com)');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (local || config.shopSync.allowHttp)))
    throw new ShopConnectionError('NOT_HTTPS', 'The shop address must start with https:// (plain http only to this computer)');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

export class ShopConnectionError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function shopRequest(method: 'GET' | 'POST', path: string, payload?: unknown, connection: ShopConnection = config.shopSync): Promise<unknown> {
  const { url, keyId, secret } = connection;
  const target = new URL(path, `${checkShopUrl(url)}/`);
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const requestId = crypto.randomUUID();
  const res = await fetch(target, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-warehouse-key-id': keyId,
      'x-warehouse-timestamp': timestamp,
      'x-warehouse-request-id': requestId,
      'x-warehouse-signature': sign(secret, timestamp, requestId, body),
    },
    body: method === 'GET' ? undefined : body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (res.status !== 200) {
    let code = '';
    try {
      code = (JSON.parse(text) as { error?: { code?: string } }).error?.code ?? '';
    } catch {
      /* not JSON */
    }
    throw new ShopConnectionError(code || `HTTP_${res.status}`, `Shop answered ${res.status}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text) as unknown;
}

// ---- The connection, set in Settings (or by the server's environment) ---------------------------

/** SHOP_SYNC_URL, SHOP_SYNC_KEY_ID and SHOP_SYNC_SECRET all set: the server's environment decides. */
export const connectionFromEnvironment = () =>
  Boolean(process.env.SHOP_SYNC_URL?.trim() && process.env.SHOP_SYNC_KEY_ID?.trim() && process.env.SHOP_SYNC_SECRET?.trim());

/** At start: the connection saved in Settings, unless the environment sets one. */
export async function loadStoredConnection() {
  if (connectionFromEnvironment()) return;
  Object.assign(config.shopSync, {
    url: (await state('config_url')) ?? '',
    keyId: (await state('config_key_id')) ?? '',
    secret: (await state('config_secret')) ?? '',
  });
}

/**
 * Save the connection typed in Settings (null: disconnect) and use it at once. The secret may
 * be left out to keep the saved one. Stored in shop_sync_state, which backups do not contain.
 */
export async function saveConnection(c: { url: string; keyId: string; secret?: string | null } | null) {
  if (connectionFromEnvironment()) throw new ShopConnectionError('SET_BY_ENVIRONMENT', 'The connection is set by the server environment (SHOP_SYNC_*)');
  let next: ShopConnection = { url: '', keyId: '', secret: '' };
  if (c) {
    const secret = c.secret || (await state('config_secret')) || '';
    if (!secret) throw new ShopConnectionError('NO_SECRET', 'Enter the secret of the key');
    next = { url: checkShopUrl(c.url), keyId: c.keyId.trim(), secret };
  }
  await setState('config_url', next.url || null);
  await setState('config_key_id', next.keyId || null);
  await setState('config_secret', next.secret || null);
  stopShopSync();
  Object.assign(config.shopSync, next);
  if (c) startShopSync();
}

/** One signed request to the shop's status page, with the given (or saved) connection. */
export async function testConnection(c: { url: string; keyId: string; secret?: string | null }) {
  const secret = c.secret || (connectionFromEnvironment() ? config.shopSync.secret : await state('config_secret')) || '';
  if (!secret) throw new ShopConnectionError('NO_SECRET', 'Enter the secret of the key');
  try {
    return (await shopRequest('GET', `${SHOP_API}/status`, undefined, { url: c.url, keyId: c.keyId.trim(), secret })) as {
      ok: boolean;
      products: number;
      lastEventAt: string | null;
    };
  } catch (e) {
    if (e instanceof ShopConnectionError && FRIENDLY[e.code]) throw new ShopConnectionError(e.code, FRIENDLY[e.code]);
    if (e instanceof ShopConnectionError && !e.code.startsWith('HTTP_')) throw e;
    if (e instanceof ShopConnectionError) throw new ShopConnectionError(e.code, 'There is no e-shop at this address, or it is not working');
    throw new ShopConnectionError('UNREACHABLE', 'The e-shop does not answer at this address');
  }
}

const FRIENDLY: Record<string, string> = {
  BAD_KEY: 'The e-shop does not know this key id (or it was revoked)',
  BAD_SIGNATURE: 'The secret does not match the key',
  BAD_TIMESTAMP: "This computer's clock differs from the e-shop's by more than 5 minutes: correct the date and time",
  REPLAY: 'The e-shop refused a repeated request: try again',
  HTTP_404: 'There is no e-shop at this address',
};

let running: Promise<SyncRound> | null = null;

export interface SyncRound {
  sent: number;
  confirmed: number;
  rejected: number;
  snapshot: boolean;
  /** Stock documents made for the shop's orders (dispatches) and returns (receipts). */
  commitments: { applied: number; failed: number };
  error?: string;
}

/**
 * Send what is due, batch after batch, until nothing is due or the shop fails. Concurrent
 * calls share one round. Exported for tests and for the "send now" button.
 */
export function syncNow(): Promise<SyncRound> {
  if (!shopSyncConfigured()) return Promise.resolve({ sent: 0, confirmed: 0, rejected: 0, snapshot: false, commitments: { applied: 0, failed: 0 }, error: 'not configured' });
  running ??= round().finally(() => {
    running = null;
  });
  return running;
}

async function round(): Promise<SyncRound> {
  const out: SyncRound = { sent: 0, confirmed: 0, rejected: 0, snapshot: false, commitments: { applied: 0, failed: 0 } };
  if (!(await deliver(out))) return out;
  await snapshotIfRequested(out);
  if (!out.error) await commitments(out);
  return out;
}

/** Send the outbox until empty. False when the shop could not be reached (or refused everything). */
async function deliver(out: SyncRound): Promise<boolean> {
  const db = getDb();
  for (;;) {
    const { events, rows } = await dueEvents();
    if (!events.length) break;
    out.sent += events.length;
    let results: ShopResult[];
    try {
      results = await postEvents(events);
    } catch (e) {
      out.error = (e as Error).message;
      await failed(rows, out.error);
      return false;
    }
    const byId = new Map(results.map((r) => [r.id, r]));
    for (let i = 0; i < events.length; i++) {
      const r = byId.get(events[i].id);
      const row = rows[i];
      if (r && r.status !== 'rejected') {
        // Only this version: a change made while the request was under way stays queued.
        await db.run('DELETE FROM shop_sync_outbox WHERE product_id = ? AND version = ?', row.product_id, row.version);
        out.confirmed++;
      } else {
        out.rejected++;
        await failed([row], r?.message ?? 'The shop did not confirm this change');
      }
    }
    await setState('last_success_at', new Date().toISOString());
    await setState('last_error', null);
    // A batch where everything was refused would be fetched again at once: stop for now.
    if (out.confirmed === 0) return false;
  }
  return true;
}

async function snapshotIfRequested(out: SyncRound) {
  const db = getDb();
  // Everything is delivered: send the full list if one was asked for (restore, comparison).
  if (await state('snapshot_requested')) {
    const requested = await state('snapshot_requested');
    const version = String(await db.value<string>("SELECT nextval('shop_sync_version_seq')::text"));
    const externalIds = (await db.column<number>('SELECT id FROM products ORDER BY id')).map(String);
    const event: ShopEvent = { id: `wh-snapshot-${version}`, type: 'catalog.snapshot', version, occurredAt: new Date().toISOString(), externalIds };
    out.sent++;
    try {
      const [r] = await postEvents([event]);
      if (!r || r.status === 'rejected') throw new Error(r?.message ?? 'The shop did not confirm the product list');
      // Cleared only if no newer request arrived during the request.
      await db.run("DELETE FROM shop_sync_state WHERE key = 'snapshot_requested' AND value = ?", requested);
      out.snapshot = true;
      out.confirmed++;
      await setState('last_success_at', new Date().toISOString());
    } catch (e) {
      out.error = (e as Error).message;
      await setState('last_error', `${new Date().toISOString()} ${out.error}`);
    }
  }
}

// ---- Orders of the shop: stock documents here ----------------------------------------------------

interface Commitment {
  id: number;
  kind: 'dispatch' | 'return';
  orderNumber: string;
  customer: string | null;
  items: { externalId: string | null; sku: string; quantity: number; unitPrice: string }[];
}

/** The user the shop's documents are made by: inactive, cannot sign in. */
async function eshopActor(db: DB): Promise<Actor> {
  let id = await db.value<number>("SELECT id FROM users WHERE username = 'e-shop'");
  if (!id) {
    const hash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    id = await db.value<number>(
      "INSERT INTO users (username, full_name, password_hash, role, is_active) VALUES ('e-shop', 'E-shop', ?, 'WAREHOUSE_USER', 0) ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username RETURNING id",
      hash,
    );
  }
  return { id: id!, username: 'e-shop', fullName: 'E-shop', role: 'WAREHOUSE_USER' };
}

/** Make the stock document of one commitment, once (its id is stored with the document). */
async function applyCommitment(c: Commitment): Promise<{ status: 'applied' | 'failed'; warehouseRef: string | null; message?: string }> {
  const db = getDb();
  const key = `commitment:${c.id}`;
  try {
    const ref = await db.tx(async (t) => {
      const done = await t.value<string>('SELECT value FROM shop_sync_state WHERE key = ?', key);
      if (done) return done;
      const items = [];
      for (const it of c.items) {
        const productId = Number(it.externalId);
        if (!Number.isSafeInteger(productId) || !(await t.value('SELECT 1 FROM products WHERE id = ?', productId)))
          throw new HttpError(400, `Product ${it.sku} (${String(it.externalId)}) does not exist in the warehouse`);
        // Dispatch lines carry the sale price; a return is received without a cost (it is not a purchase).
        items.push({ productId, quantity: it.quantity, unitPrice: c.kind === 'dispatch' ? Number(it.unitPrice) : null, notes: null });
      }
      const today = new Date().toISOString().slice(0, 10);
      const actor = await eshopActor(t);
      const notes = `E-shop ${c.kind === 'dispatch' ? 'order' : 'return of order'} ${c.orderNumber}`;
      const docId =
        c.kind === 'dispatch'
          ? await postDocument(t, actor, 'dispatch', { date: today, customerName: c.customer ?? null, reference: `ESHOP ${c.orderNumber}`, notes, items })
          : await postDocument(t, actor, 'receipt', { date: today, invoiceNumber: `ESHOP-RET ${c.orderNumber}`, notes, items });
      const number =
        c.kind === 'dispatch'
          ? await t.value<string>('SELECT dispatch_number FROM stock_dispatches WHERE id = ?', docId)
          : await t.value<string>('SELECT receipt_number FROM stock_receipts WHERE id = ?', docId);
      await t.run('INSERT INTO shop_sync_state (key, value) VALUES (?, ?)', key, number ?? String(docId));
      return number ?? String(docId);
    });
    return { status: 'applied', warehouseRef: ref };
  } catch (e) {
    // A refusal by the warehouse's own rules (not enough stock, inactive product ...) is the
    // answer; anything else (a bug, the database) is retried next round.
    if (e instanceof HttpError && e.status < 500) return { status: 'failed', warehouseRef: null, message: e.message };
    throw e;
  }
}

async function commitments(out: SyncRound) {
  let list: Commitment[];
  try {
    list = ((await shopRequest('GET', `${SHOP_API}/commitments?limit=50`)) as { data: Commitment[] }).data ?? [];
  } catch (e) {
    out.error = (e as Error).message;
    return;
  }
  if (!list.length) return;
  const results: [Commitment, Awaited<ReturnType<typeof applyCommitment>>][] = [];
  for (const c of list) {
    try {
      results.push([c, await applyCommitment(c)]);
    } catch (e) {
      console.error('[shop-sync] commitment', c.id, (e as Error).message);
    }
  }
  // The new stock reaches the shop before it closes the reservations (never an oversell window).
  if (!(await deliver(out))) return;
  for (const [c, r] of results) {
    try {
      await shopRequest('POST', `${SHOP_API}/commitments/${c.id}/ack`, r);
      if (r.status === 'applied') out.commitments.applied++;
      else out.commitments.failed++;
    } catch (e) {
      out.error = (e as Error).message;
      return;
    }
  }
}

async function failed(rows: { product_id: number; version: string }[], message: string) {
  const db = getDb();
  for (const row of rows) {
    const attempts = ((await db.value<number>('SELECT attempts FROM shop_sync_outbox WHERE product_id = ?', row.product_id)) ?? 0) + 1;
    const next = new Date(Date.now() + backoffSeconds(attempts) * 1000).toISOString();
    await db.run(
      'UPDATE shop_sync_outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE product_id = ? AND version = ?',
      attempts,
      next,
      message.slice(0, 500),
      row.product_id,
      row.version,
    );
  }
  await setState('last_error', `${new Date().toISOString()} ${message.slice(0, 500)}`);
}

/** Everything again: every product, then the full list (the shop archives what is gone). */
export async function requestFullSync() {
  const db = getDb();
  await db.tx(async (t) => {
    await t.run(
      `INSERT INTO shop_sync_outbox (product_id, sku, version)
         SELECT id, sku::text, nextval('shop_sync_version_seq') FROM products ORDER BY id
       ON CONFLICT (product_id) DO UPDATE SET version = EXCLUDED.version, attempts = 0, next_attempt_at = NULL, last_error = NULL`,
    );
    await t.run(
      "INSERT INTO shop_sync_state (key, value) VALUES ('snapshot_requested', ims_now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    );
  });
}

/** Failed deliveries are tried again now instead of after their pause. */
export async function retryNow() {
  await getDb().run('UPDATE shop_sync_outbox SET next_attempt_at = NULL WHERE next_attempt_at IS NOT NULL');
}

export async function shopSyncStatus() {
  const db = getDb();
  const counts = await db.get<{ pending: number; failing: number; oldest: string | null }>(
    `SELECT COUNT(*)::int AS pending, COUNT(*) FILTER (WHERE attempts > 0)::int AS failing, MIN(changed_at) AS oldest FROM shop_sync_outbox`,
  );
  const failures = await db.all<{ product_id: number; sku: string; attempts: number; next_attempt_at: string | null; last_error: string | null }>(
    'SELECT product_id, sku, attempts, next_attempt_at, last_error FROM shop_sync_outbox WHERE attempts > 0 ORDER BY attempts DESC, version LIMIT 50',
  );
  let host: string | null = null;
  try {
    host = config.shopSync.url ? new URL(config.shopSync.url).host : null;
  } catch {
    host = '(invalid SHOP_SYNC_URL)';
  }
  return {
    configured: shopSyncConfigured(),
    source: !shopSyncConfigured() ? null : connectionFromEnvironment() ? 'environment' : 'settings',
    url: config.shopSync.url || null,
    keyId: config.shopSync.keyId || null,
    shop: host,
    running: timer !== null,
    pending: counts?.pending ?? 0,
    failing: counts?.failing ?? 0,
    oldestPendingAt: counts?.oldest ?? null,
    snapshotRequested: await state('snapshot_requested'),
    lastSuccessAt: await state('last_success_at'),
    lastError: await state('last_error'),
    failures,
  };
}

// ---- Background --------------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let unsubscribe: (() => void) | null = null;
let soon: NodeJS.Timeout | null = null;

/** Runs in the server process: on every announced change (shortly after) and every interval. */
export function startShopSync() {
  if (!shopSyncConfigured() || timer) return;
  const tick = () => {
    syncNow().catch((e) => console.error('[shop-sync]', (e as Error).message));
  };
  timer = setInterval(tick, Math.max(2, config.shopSync.intervalSeconds) * 1000);
  timer.unref();
  // Writes announce themselves (lib/events.ts); a short pause collects a burst into one request.
  unsubscribe = subscribe(() => {
    if (soon) return;
    soon = setTimeout(() => {
      soon = null;
      tick();
    }, 500);
    soon.unref();
  });
  setTimeout(tick, 1000).unref();
  console.log(`[shop-sync] Sending changes to ${new URL(config.shopSync.url).host}`);
}

export function stopShopSync() {
  if (timer) clearInterval(timer);
  if (soon) clearTimeout(soon);
  unsubscribe?.();
  timer = null;
  soon = null;
  unsubscribe = null;
}

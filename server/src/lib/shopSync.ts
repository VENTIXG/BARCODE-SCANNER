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
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { subscribe } from './events.js';

export const SHOP_EVENTS_PATH = '/api/v1/integrations/warehouse/events';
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
  const { url, keyId, secret, allowHttp } = config.shopSync;
  const target = new URL(SHOP_EVENTS_PATH, `${url}/`);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && (local || allowHttp)))
    throw new Error('SHOP_SYNC_URL must use https:// (plain http only to this computer, or with SHOP_SYNC_ALLOW_HTTP=true)');
  const body = JSON.stringify({ source: 'warehouse-ims', sentAt: new Date().toISOString(), events });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const requestId = crypto.randomUUID();
  const res = await fetch(target, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-warehouse-key-id': keyId,
      'x-warehouse-timestamp': timestamp,
      'x-warehouse-request-id': requestId,
      'x-warehouse-signature': sign(secret, timestamp, requestId, body),
    },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`Shop answered ${res.status}: ${text.slice(0, 300)}`);
  const parsed = JSON.parse(text) as { results?: ShopResult[] };
  if (!Array.isArray(parsed.results)) throw new Error('Shop answer has no results');
  return parsed.results;
}

let running: Promise<SyncRound> | null = null;

export interface SyncRound {
  sent: number;
  confirmed: number;
  rejected: number;
  snapshot: boolean;
  error?: string;
}

/**
 * Send what is due, batch after batch, until nothing is due or the shop fails. Concurrent
 * calls share one round. Exported for tests and for the "send now" button.
 */
export function syncNow(): Promise<SyncRound> {
  if (!shopSyncConfigured()) return Promise.resolve({ sent: 0, confirmed: 0, rejected: 0, snapshot: false, error: 'not configured' });
  running ??= round().finally(() => {
    running = null;
  });
  return running;
}

async function round(): Promise<SyncRound> {
  const out: SyncRound = { sent: 0, confirmed: 0, rejected: 0, snapshot: false };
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
      return out;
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
    if (out.confirmed === 0) return out;
  }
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
  return out;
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

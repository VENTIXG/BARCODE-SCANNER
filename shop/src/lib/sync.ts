/**
 * Applies warehouse events to the shop database.
 *
 * Rules (docs/shop/WAREHOUSE_INTEGRATION.md):
 *  - Field ownership: an event writes only warehouse-owned fields (codes, warehouse name and
 *    description, warehouse category/supplier, status, purchase and selling price, physical
 *    stock). Title, descriptions, SEO, images, brand, shop category, publication, price
 *    override and discount are never touched.
 *  - Versions: every product keeps the highest warehouse version applied. An event with the
 *    same or a lower version is "stale" and changes nothing (late or out-of-order delivery).
 *  - Event ids: an id already processed is reported as "duplicate" and changes nothing.
 *  - Every stock change is an inventory movement, every price change a price-history row.
 *  - A full product list (catalog.snapshot) archives the products that are missing from it,
 *    but never more than the configured share of the catalog (and never all of it on an empty
 *    list) without a person confirming it.
 *  - Products are archived, never deleted: orders and history keep pointing at them.
 */
import { z } from 'zod';
import type { Sql } from '../db/sql.js';
import { getDb } from '../db/index.js';
import { normDecimal, toCents } from './money.js';
import { getSettings } from './settings.js';
import { uniqueSlug } from './slug.js';

const decimal = z.string().trim().regex(/^\d{1,10}(\.\d{1,6})?$/, 'a decimal amount such as 12.50');
const version = z.union([z.string().regex(/^\d{1,20}$/), z.number().int().nonnegative()]).transform(String);
const externalId = z.string().trim().min(1).max(64);
const text = (max: number) => z.string().max(max).nullable().optional();

export const productStateSchema = z.object({
  externalId,
  parentExternalId: externalId.nullable().optional(),
  sku: z.string().min(1).max(64).refine((s) => s.trim().length > 0, 'SKU is empty'),
  barcode: text(64),
  name: z.string().trim().min(1).max(300),
  description: text(20_000),
  category: text(200),
  supplier: text(200),
  unit: z.string().max(20).optional(),
  size: text(50),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
  purchasePrice: decimal.optional(),
  sellingPrice: decimal.nullable().optional(),
  quantity: z.number().finite().min(-1e9).max(1e9),
});
export type ProductState = z.infer<typeof productStateSchema>;

const base = { id: z.string().trim().min(1).max(200), version, occurredAt: z.string().max(40).optional() };
const schemas = {
  'product.created': z.object({ ...base, product: productStateSchema }),
  'product.updated': z.object({ ...base, product: productStateSchema }),
  'product.restored': z.object({ ...base, product: productStateSchema }),
  'product.archived': z.object({ ...base, externalId, sku: z.string().max(64).optional() }),
  'inventory.updated': z.object({ ...base, externalId, quantity: z.number().finite().min(-1e9).max(1e9) }),
  'inventory.adjusted': z.object({ ...base, externalId, quantity: z.number().finite().min(-1e9).max(1e9) }),
  'price.updated': z.object({ ...base, externalId, sellingPrice: decimal.nullable(), purchasePrice: decimal.optional() }),
  'catalog.snapshot': z.object({ ...base, externalIds: z.array(externalId).max(1_000_000) }),
} as const;
export type EventType = keyof typeof schemas;
export const EVENT_TYPES = Object.keys(schemas) as EventType[];

export type ResultStatus = 'applied' | 'duplicate' | 'stale' | 'held' | 'rejected';
export interface EventResult {
  id: string;
  status: ResultStatus;
  message?: string;
}

export interface RequestContext {
  requestId: string | null;
  keyId: string | null;
}

interface ProductRow {
  id: number;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  status_before_archive: 'DRAFT' | 'PUBLISHED' | null;
  archived_by_warehouse: boolean;
  source_version: string;
  purchase_price: string;
  wh_selling_price: string | null;
}

const newer = (incoming: string, stored: string) => BigInt(incoming) > BigInt(stored);
const qty = (n: number | string) => Number(Number(n).toFixed(3));

/** Process the events of one request, each in its own transaction, in the order given. */
export async function processEvents(raw: unknown[], ctx: RequestContext): Promise<EventResult[]> {
  const out: EventResult[] = [];
  for (const ev of raw) out.push(await processEvent(ev, ctx));
  return out;
}

export async function processEvent(ev: unknown, ctx: RequestContext): Promise<EventResult> {
  const head = z.object({ id: z.string().trim().min(1).max(200), type: z.string() }).safeParse(ev);
  if (!head.success) return { id: String((ev as { id?: unknown })?.id ?? ''), status: 'rejected', message: 'Event without id or type' };
  const { id, type } = head.data;
  const schema = schemas[type as EventType];
  if (!schema) return record(getDb(), { id, type }, ctx, 'rejected', `Unknown event type ${type}`);
  const parsed = schema.safeParse(ev);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return record(getDb(), { id, type }, ctx, 'rejected', `${i.path.join('.') || 'event'}: ${i.message}`);
  }
  const e = parsed.data as { id: string; version: string } & Record<string, unknown>;
  try {
    return await getDb().tx(async (t) => {
      if (await t.value('SELECT 1 FROM sync_events WHERE event_id = ?', id)) return { id, status: 'duplicate' as const };
      const { status, message } = await apply(t, type as EventType, e);
      return record(t, { id, type, version: e.version, externalId: externalOf(type as EventType, e), payload: payloadOf(type as EventType, e) }, ctx, status, message);
    });
  } catch (err) {
    // A concurrent delivery of the same event id won the race: the same answer as a duplicate.
    if ((err as { code?: string }).code === '23505' && (await getDb().value('SELECT 1 FROM sync_events WHERE event_id = ?', id)))
      return { id, status: 'duplicate' };
    console.error('[sync] event failed', id, err);
    return { id, status: 'rejected', message: 'The shop could not process this event; it will be retried' };
  }
}

function externalOf(type: EventType, e: Record<string, unknown>): string | null {
  if (type === 'catalog.snapshot') return null;
  if ('product' in e) return (e.product as ProductState).externalId;
  return (e.externalId as string) ?? null;
}

/** Stored with the event: everything except a snapshot's id list (its size is kept instead). */
function payloadOf(type: EventType, e: Record<string, unknown>) {
  if (type === 'catalog.snapshot') return { ...e, externalIds: undefined, count: (e.externalIds as string[]).length };
  return e;
}

async function record(
  t: Sql,
  ev: { id: string; type: string; version?: string; externalId?: string | null; payload?: unknown },
  ctx: RequestContext,
  status: Exclude<ResultStatus, 'duplicate'>,
  message?: string,
): Promise<EventResult> {
  // Rejected events are logged but not remembered as processed: a corrected resend is applied.
  await t.run(
    `INSERT INTO sync_events (event_id, type, external_id, version, status, message, request_id, key_id, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)
     ON CONFLICT (event_id) DO UPDATE SET status = EXCLUDED.status, message = EXCLUDED.message, received_at = now()`,
    status === 'rejected' ? `${ev.id}#rejected@${Date.now()}` : ev.id,
    ev.type,
    ev.externalId ?? null,
    ev.version ?? null,
    status,
    message ?? null,
    ctx.requestId,
    ctx.keyId,
    ev.payload === undefined ? null : JSON.stringify(ev.payload),
  );
  return message ? { id: ev.id, status, message } : { id: ev.id, status };
}

async function apply(t: Sql, type: EventType, e: Record<string, unknown> & { version: string; id: string }): Promise<{ status: Exclude<ResultStatus, 'duplicate'>; message?: string }> {
  switch (type) {
    case 'product.created':
    case 'product.updated':
    case 'product.restored':
      return upsertProduct(t, e.product as ProductState, e.version, e.id, type === 'product.restored');
    case 'product.archived':
      return archive(t, e.externalId as string, e.version, e.id);
    case 'inventory.updated':
    case 'inventory.adjusted': {
      const p = await lockProduct(t, e.externalId as string);
      if (!p) return { status: 'rejected', message: `Unknown product ${String(e.externalId)}: send the product first` };
      if (!newer(e.version, p.source_version)) return { status: 'stale', message: `Version ${e.version} is not newer than ${p.source_version}` };
      await setStock(t, p.id, e.quantity as number, e.id);
      await t.run('UPDATE products SET source_version = ?, last_synced_at = now() WHERE id = ?', e.version, p.id);
      return { status: 'applied' };
    }
    case 'price.updated': {
      const p = await lockProduct(t, e.externalId as string);
      if (!p) return { status: 'rejected', message: `Unknown product ${String(e.externalId)}: send the product first` };
      if (!newer(e.version, p.source_version)) return { status: 'stale', message: `Version ${e.version} is not newer than ${p.source_version}` };
      await setPrices(t, p, e.purchasePrice as string | undefined, e.sellingPrice as string | null, e.id);
      await t.run('UPDATE products SET source_version = ?, last_synced_at = now() WHERE id = ?', e.version, p.id);
      return { status: 'applied' };
    }
    case 'catalog.snapshot':
      return snapshot(t, e.externalIds as string[], e.version, e.id);
  }
}

const lockProduct = (t: Sql, externalId: string) =>
  t.get<ProductRow>(
    `SELECT id, status, status_before_archive, archived_by_warehouse, source_version::text AS source_version,
            purchase_price::text AS purchase_price, wh_selling_price::text AS wh_selling_price
       FROM products WHERE external_id = ? FOR UPDATE`,
    externalId,
  );

async function upsertProduct(t: Sql, s: ProductState, ver: string, eventId: string, restore: boolean) {
  const parentId = s.parentExternalId ? ((await t.value<number>('SELECT id FROM products WHERE external_id = ?', s.parentExternalId)) ?? null) : null;
  const purchase = normDecimal(s.purchasePrice ?? '0', 4)!;
  const selling = s.sellingPrice == null ? null : normDecimal(s.sellingPrice, 2);
  const existing = await lockProduct(t, s.externalId);
  const fields = {
    parent_id: parentId,
    wh_parent_external_id: s.parentExternalId ?? null,
    sku: s.sku,
    barcode: s.barcode?.trim() || null,
    wh_name: s.name,
    wh_description: s.description ?? null,
    wh_category: s.category ?? null,
    wh_supplier: s.supplier ?? null,
    wh_unit: s.unit || 'pcs',
    wh_size: s.size ?? null,
    wh_status: s.status,
  };

  if (!existing) {
    const settings = await getSettings(t);
    const publishable = selling != null && toCents(selling) > 0 && s.status === 'ACTIVE';
    const status = settings.publishMode === 'auto' && publishable ? 'PUBLISHED' : 'DRAFT';
    const slug = await uniqueSlug(t, 'products', `${s.name} ${s.sku}`);
    const id = (await t.value<number>(
      `INSERT INTO products (external_id, parent_id, wh_parent_external_id, sku, barcode, wh_name, wh_description, wh_category, wh_supplier, wh_unit, wh_size, wh_status,
                             purchase_price, wh_selling_price, source_version, last_synced_at, slug, status)
       VALUES (@external_id, @parent_id, @wh_parent_external_id, @sku, @barcode, @wh_name, @wh_description, @wh_category, @wh_supplier, @wh_unit, @wh_size, @wh_status,
               @purchase, @selling, @version, now(), @slug, @status)
       RETURNING id`,
      { external_id: s.externalId, ...fields, purchase, selling, version: ver, slug, status },
    ))!;
    await t.run('INSERT INTO inventory (product_id, physical, version) VALUES (?, 0, 0)', id);
    await setStock(t, id, s.quantity, eventId);
    // Children that arrived before this parent are attached now.
    await t.run('UPDATE products SET parent_id = ? WHERE wh_parent_external_id = ? AND parent_id IS NULL', id, s.externalId);
    return { status: 'applied' as const };
  }

  if (!newer(ver, existing.source_version)) return { status: 'stale' as const, message: `Version ${ver} is not newer than ${existing.source_version}` };
  await t.run(
    `UPDATE products SET parent_id = @parent_id, wh_parent_external_id = @wh_parent_external_id, sku = @sku, barcode = @barcode, wh_name = @wh_name, wh_description = @wh_description,
            wh_category = @wh_category, wh_supplier = @wh_supplier, wh_unit = @wh_unit, wh_size = @wh_size, wh_status = @wh_status,
            source_version = @version, last_synced_at = now(), updated_at = now()
      WHERE id = @id`,
    { ...fields, version: ver, id: existing.id },
  );
  await setPrices(t, existing, purchase, selling, eventId);
  await setStock(t, existing.id, s.quantity, eventId);
  // The product exists again in the warehouse (a restore, an undo): back to how it was.
  if (existing.status === 'ARCHIVED' && (existing.archived_by_warehouse || restore)) {
    await t.run(
      `UPDATE products SET status = COALESCE(status_before_archive, 'DRAFT'), status_before_archive = NULL, archived_at = NULL,
              archived_by_warehouse = false WHERE id = ?`,
      existing.id,
    );
  }
  return { status: 'applied' as const };
}

async function setPrices(t: Sql, p: ProductRow, purchase: string | undefined, selling: string | null, eventId: string) {
  const changes: [string, string, string | null, string | null][] = [];
  if (purchase !== undefined) {
    const next = normDecimal(purchase, 4)!;
    if (Number(next) !== Number(p.purchase_price)) changes.push(['purchase_price', 'purchase_price', p.purchase_price, next]);
  }
  const nextSelling = selling == null ? null : normDecimal(selling, 2);
  if ((nextSelling == null) !== (p.wh_selling_price == null) || (nextSelling != null && toCents(nextSelling) !== toCents(p.wh_selling_price!)))
    changes.push(['wh_selling_price', 'selling_price', p.wh_selling_price, nextSelling]);
  for (const [column, field, before, after] of changes) {
    await t.run(`UPDATE products SET ${column} = ?, updated_at = now() WHERE id = ?`, after, p.id);
    await t.run(
      "INSERT INTO price_history (product_id, field, old_value, new_value, source, external_event_id) VALUES (?, ?, ?, ?, 'warehouse', ?)",
      p.id,
      field,
      before,
      after,
      eventId,
    );
  }
}

async function setStock(t: Sql, productId: number, quantity: number, eventId: string) {
  const inv = await t.get<{ physical: string }>('SELECT physical::text AS physical FROM inventory WHERE product_id = ? FOR UPDATE', productId);
  const before = qty(inv?.physical ?? 0);
  const after = qty(quantity);
  if (before === after) return;
  await t.run('UPDATE inventory SET physical = ?, version = version + 1, updated_at = now() WHERE product_id = ?', after, productId);
  await t.run(
    `INSERT INTO inventory_movements (product_id, type, quantity_before, quantity_change, quantity_after, source, external_event_id)
     VALUES (?, 'WAREHOUSE_SYNC', ?, ?, ?, 'warehouse', ?)`,
    productId,
    before,
    qty(after - before),
    after,
    eventId,
  );
}

async function archive(t: Sql, externalId: string, ver: string, _eventId: string) {
  const p = await lockProduct(t, externalId);
  if (!p) return { status: 'applied' as const, message: 'Not in the shop: nothing to archive' };
  if (!newer(ver, p.source_version)) return { status: 'stale' as const, message: `Version ${ver} is not newer than ${p.source_version}` };
  await archiveRow(t, p, ver);
  return { status: 'applied' as const };
}

async function archiveRow(t: Sql, p: Pick<ProductRow, 'id' | 'status'>, ver: string | null) {
  await t.run(
    `UPDATE products SET wh_status = 'DELETED', status = 'ARCHIVED',
            status_before_archive = CASE WHEN status = 'ARCHIVED' THEN status_before_archive ELSE status END,
            archived_at = COALESCE(archived_at, now()), archived_by_warehouse = (status <> 'ARCHIVED' OR archived_by_warehouse),
            source_version = COALESCE(?, source_version), last_synced_at = now(), updated_at = now()
      WHERE id = ?`,
    ver,
    p.id,
  );
}

/** Products of the warehouse that are missing from `ids` and would be archived. */
async function missingFrom(t: Sql, ids: string[], ver: string) {
  return t.all<{ id: number; status: ProductRow['status'] }>(
    `SELECT id, status FROM products
      WHERE external_id IS NOT NULL AND wh_status <> 'DELETED' AND source_version < ?
        AND external_id NOT IN (SELECT jsonb_array_elements_text(?::jsonb))
      FOR UPDATE`,
    ver,
    JSON.stringify(ids),
  );
}

async function snapshot(t: Sql, ids: string[], ver: string, eventId: string) {
  const missing = await missingFrom(t, ids, ver);
  if (!missing.length) return { status: 'applied' as const, message: 'Nothing missing' };
  const active = (await t.value<number>("SELECT COUNT(*) FROM products WHERE external_id IS NOT NULL AND wh_status <> 'DELETED'")) ?? 0;
  const { snapshotMaxArchivePercent } = await getSettings(t);
  const allowed = Math.floor((active * snapshotMaxArchivePercent) / 100);
  if (ids.length === 0 || missing.length > allowed) {
    await t.run(
      'INSERT INTO held_snapshots (event_id, version, external_ids, would_archive, total) VALUES (?, ?, ?::jsonb, ?, ?) ON CONFLICT (event_id) DO NOTHING',
      eventId,
      ver,
      JSON.stringify(ids),
      missing.length,
      active,
    );
    return {
      status: 'held' as const,
      message: `${missing.length} of ${active} products would be archived (limit ${allowed}); waiting for confirmation in the admin`,
    };
  }
  for (const p of missing) await archiveRow(t, p, null);
  return { status: 'applied' as const, message: `${missing.length} archived` };
}

/** An administrator confirmed or discarded a held product list. */
export async function resolveHeldSnapshot(t: Sql, id: number, action: 'apply' | 'discard', userId: number) {
  const h = await t.get<{ event_id: string; version: string; external_ids: string[]; resolution: string | null }>(
    'SELECT event_id, version::text AS version, external_ids, resolution FROM held_snapshots WHERE id = ? FOR UPDATE',
    id,
  );
  if (!h) return null;
  if (h.resolution) return { already: h.resolution, archived: 0 };
  let archived = 0;
  if (action === 'apply') {
    const missing = await missingFrom(t, h.external_ids, h.version);
    for (const p of missing) await archiveRow(t, p, null);
    archived = missing.length;
  }
  await t.run(
    'UPDATE held_snapshots SET resolution = ?, resolved_by = ?, resolved_at = now() WHERE id = ?',
    action === 'apply' ? 'applied' : 'discarded',
    userId,
    id,
  );
  return { already: null, archived };
}

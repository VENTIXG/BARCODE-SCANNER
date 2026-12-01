/** Admin: import center (files), staged products, mapping templates, automatic feeds. */
import { Router, raw } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { apply, autoMap, FIELDS, parseFile, plan, safeCell, saveIssues, summarize, SHOP_FIELDS, type Mapping } from '../lib/contentImport.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { fetchSafe } from '../lib/fetchSafe.js';
import { runFeed } from '../lib/feeds.js';
import { actorOf, requirePermission, type AuthedRequest } from '../middleware/auth.js';

export const importsRouter = Router();

const id = (v: unknown) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 2_147_483_647) throw badRequest('Invalid id');
  return n;
};
const mappingSchema = z.partialRecord(z.enum(FIELDS), z.string().max(300));
const optionsSchema = z
  .object({
    fields: z.array(z.enum(FIELDS)).optional(),
    createCategories: z.boolean().optional(),
    createBrands: z.boolean().optional(),
    images: z.enum(['add', 'replace', 'skip']).optional(),
  })
  .strict();

// ---- Files ----------------------------------------------------------------------------------

importsRouter.post('/imports/upload', requirePermission('import.run'), raw({ type: () => true, limit: '25mb' }), async (req: AuthedRequest, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) throw badRequest('Empty file', 'BAD_FILE');
  const name = String(req.query.name ?? 'file').slice(0, 200);
  const itemPath = typeof req.query.itemPath === 'string' ? req.query.itemPath.slice(0, 300) : null;
  const parsed = parseFile(buf, name, itemPath);
  if (parsed.rows.length > 100_000) throw badRequest('More than 100,000 rows: split the file', 'TOO_MANY_ROWS');
  const jobId = await getDb().value<number>(
    "INSERT INTO import_jobs (kind, source, format, status, headers, rows, item_path, created_by) VALUES ('file', ?, ?, 'parsed', ?::jsonb, ?::jsonb, ?, ?) RETURNING id",
    name,
    parsed.format,
    JSON.stringify(parsed.headers),
    JSON.stringify({ rows: parsed.rows, rowNumbers: parsed.rowNumbers }),
    parsed.itemPath ?? null,
    req.staff!.id,
  );
  res.status(201).json({
    data: {
      jobId,
      format: parsed.format,
      headers: parsed.headers,
      mapping: autoMap(parsed.headers),
      itemPath: parsed.itemPath ?? null,
      itemPaths: parsed.itemPaths ?? [],
      total: parsed.rows.length,
      sample: parsed.rows.slice(0, 5),
      warnings: parsed.warnings,
      fields: FIELDS,
      shopFields: SHOP_FIELDS,
    },
  });
});

async function loadJob(jobId: number) {
  const j = await getDb().get<{ id: number; status: string; source: string; rows: { rows: Record<string, string>[]; rowNumbers: number[] } | null }>(
    'SELECT id, status, source, rows FROM import_jobs WHERE id = ?',
    jobId,
  );
  if (!j) throw notFound('Import not found');
  if (j.status !== 'parsed' || !j.rows) throw conflict('This import was already applied', 'ALREADY_DONE');
  return j;
}

importsRouter.post('/imports/:id/preview', requirePermission('import.run'), async (req, res) => {
  const body = z.object({ mapping: mappingSchema, options: optionsSchema.optional() }).strict().parse(req.body);
  if (!body.mapping.sku && !body.mapping.barcode) throw badRequest('Choose the SKU or barcode column', 'NO_KEY_COLUMN');
  const j = await loadJob(id(req.params.id));
  const planned = await plan(getDb(), j.rows!, body.mapping as Mapping, body.options ?? {});
  res.json({
    data: {
      summary: summarize(planned),
      rows: planned
        .filter((r) => r.status !== 'unchanged')
        .slice(0, 500)
        .map(({ values: _v, stage: _s, ...r }) => r),
    },
  });
});

importsRouter.post('/imports/:id/commit', requirePermission('import.run'), async (req: AuthedRequest, res) => {
  const body = z.object({ mapping: mappingSchema, options: optionsSchema.optional() }).strict().parse(req.body);
  if (!body.mapping.sku && !body.mapping.barcode) throw badRequest('Choose the SKU or barcode column', 'NO_KEY_COLUMN');
  const jobId = id(req.params.id);
  const summary = await getDb().tx(async (t) => {
    const j = await t.get<{ status: string; source: string; rows: { rows: Record<string, string>[]; rowNumbers: number[] } | null }>('SELECT status, source, rows FROM import_jobs WHERE id = ? FOR UPDATE', jobId);
    if (!j) throw notFound('Import not found');
    if (j.status !== 'parsed' || !j.rows) throw conflict('This import was already applied', 'ALREADY_DONE');
    const options = body.options ?? {};
    const planned = await plan(t, j.rows, body.mapping as Mapping, options);
    const applied = await apply(t, planned, options, jobId, `file: ${j.source}`, req.staff!.id);
    await saveIssues(t, jobId, planned);
    const s = { ...summarize(planned), updated: applied.updated, staged: applied.staged, imagesQueued: applied.images };
    // The rows are not kept after the import (they may be large); the issues are.
    await t.run("UPDATE import_jobs SET status = 'done', rows = NULL, mapping = ?::jsonb, options = ?::jsonb, summary = ?::jsonb, finished_at = now() WHERE id = ?", JSON.stringify(body.mapping), JSON.stringify(options), JSON.stringify(s), jobId);
    await audit(t, actorOf(req), 'IMPORT.COMMIT', 'import', jobId, s);
    return s;
  });
  res.json({ data: summary });
});

importsRouter.get('/imports', requirePermission('import.run'), async (_req, res) => {
  res.json({
    data: await getDb().all(
      `SELECT j.id, j.kind, j.source, j.format, j.status, j.summary, j.created_at, j.finished_at, u.email::text AS user_email,
              (SELECT COUNT(*) FROM import_issues i WHERE i.job_id = j.id AND i.severity = 'error') AS errors
         FROM import_jobs j LEFT JOIN users u ON u.id = j.created_by ORDER BY j.id DESC LIMIT 200`,
    ),
  });
});

importsRouter.get('/imports/:id/issues.csv', requirePermission('import.run'), async (req, res) => {
  const rows = await getDb().all<{ row_number: number | null; severity: string; message: string }>('SELECT row_number, severity, message FROM import_issues WHERE job_id = ? ORDER BY id', id(req.params.id));
  const q = (v: unknown) => `"${safeCell(v).replace(/"/g, '""')}"`;
  const csv = ['row,severity,message', ...rows.map((r) => [r.row_number ?? '', r.severity, r.message].map(q).join(','))].join('\r\n');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="import-${req.params.id}-issues.csv"` }).send(`﻿${csv}`);
});

// ---- Products the warehouse does not have ----------------------------------------------------

const STAGED = `SELECT s.id, s.sku, s.barcode, s.name, s.quantity::text AS quantity, s.purchase_price::text AS purchase_price,
                       s.selling_price::text AS selling_price, s.source, s.created_at
                  FROM staged_products s
                 WHERE s.dismissed_at IS NULL AND NOT EXISTS (SELECT 1 FROM products p WHERE shop_compact(p.sku::text) = shop_compact(s.sku))
                 ORDER BY s.id`;

importsRouter.get('/staged', requirePermission('import.run'), async (_req, res) => {
  res.json({ data: await getDb().all(STAGED) });
});

/** The warehouse's five-column import file: SKU | Barcode Number | Quantity | Purchase Price | Selling Price. */
importsRouter.get('/staged.xlsx', requirePermission('import.run'), async (_req, res) => {
  const rows = await getDb().all<{ sku: string; barcode: string | null; quantity: string | null; purchase_price: string | null; selling_price: string | null }>(STAGED);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Products');
  ws.columns = [
    { header: 'SKU', key: 'sku', width: 28, style: { numFmt: '@' } },
    { header: 'Barcode Number', key: 'barcode', width: 18, style: { numFmt: '@' } },
    { header: 'Quantity', key: 'quantity', width: 11 },
    { header: 'Purchase Price', key: 'purchasePrice', width: 15, style: { numFmt: '#,##0.00' } },
    { header: 'Selling Price', key: 'sellingPrice', width: 14, style: { numFmt: '#,##0.00' } },
  ];
  ws.getRow(1).font = { bold: true };
  for (const r of rows)
    ws.addRow({
      sku: r.sku,
      barcode: r.barcode ?? '',
      quantity: r.quantity == null ? null : Number(r.quantity),
      purchasePrice: r.purchase_price == null ? null : Number(r.purchase_price),
      sellingPrice: r.selling_price == null ? null : Number(r.selling_price),
    });
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="for-the-warehouse.xlsx"' });
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

importsRouter.post('/staged/dismiss', requirePermission('import.run'), async (req: AuthedRequest, res) => {
  const { ids } = z.object({ ids: z.array(z.number().int().positive()).min(1).max(10_000) }).parse(req.body);
  const r = await getDb().run('UPDATE staged_products SET dismissed_at = now() WHERE dismissed_at IS NULL AND id IN (SELECT jsonb_array_elements_text(?::jsonb)::int)', JSON.stringify(ids));
  res.json({ data: { dismissed: r.changes } });
});

importsRouter.get('/image-jobs', requirePermission('import.run'), async (_req, res) => {
  res.json({
    data: {
      counts: await getDb().all('SELECT status, COUNT(*) AS n FROM image_jobs GROUP BY status'),
      failed: await getDb().all("SELECT j.id, j.url, j.error, p.sku::text AS sku FROM image_jobs j JOIN products p ON p.id = j.product_id WHERE j.status = 'failed' ORDER BY j.id DESC LIMIT 100"),
    },
  });
});

// ---- Mapping templates --------------------------------------------------------------------------

importsRouter.get('/import-templates', requirePermission('import.run'), async (_req, res) => {
  res.json({ data: await getDb().all('SELECT id, name, format, item_path, mapping, created_at FROM mapping_templates ORDER BY name') });
});
importsRouter.post('/import-templates', requirePermission('import.run'), async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1).max(100), format: z.enum(['xlsx', 'xls', 'csv', 'xml']), itemPath: z.string().max(300).nullish(), mapping: mappingSchema }).strict().parse(req.body);
  const newId = await getDb().value<number>(
    'INSERT INTO mapping_templates (name, format, item_path, mapping) VALUES (?, ?, ?, ?::jsonb) ON CONFLICT (name) DO UPDATE SET format = EXCLUDED.format, item_path = EXCLUDED.item_path, mapping = EXCLUDED.mapping RETURNING id',
    b.name, b.format, b.itemPath ?? null, JSON.stringify(b.mapping),
  );
  res.status(201).json({ data: { id: newId } });
});
importsRouter.delete('/import-templates/:id', requirePermission('import.run'), async (req, res) => {
  await getDb().run('DELETE FROM mapping_templates WHERE id = ?', id(req.params.id));
  res.status(204).end();
});

// ---- Feeds ------------------------------------------------------------------------------------

const feedSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  format: z.enum(['xml', 'csv']),
  itemPath: z.string().max(300).nullish(),
  mapping: mappingSchema,
  mode: z.enum(['incremental', 'snapshot']),
  intervalMinutes: z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60), z.literal(360), z.literal(1440)]),
  options: optionsSchema.extend({ maxMegabytes: z.number().int().min(1).max(200).optional() }).optional(),
  authHeader: z.string().regex(/^[A-Za-z0-9-]{1,60}$/).nullish(),
  authValue: z.string().max(2000).nullish(),
  enabled: z.boolean(),
});

const FEED_COLS = `id, name, url, format, item_path AS "itemPath", mapping, mode, interval_minutes AS "intervalMinutes", options, auth_header AS "authHeader",
  (auth_value IS NOT NULL) AS "hasAuth", enabled, paused, next_run_at AS "nextRunAt", last_run_at AS "lastRunAt", last_status AS "lastStatus",
  last_error AS "lastError", consecutive_failures AS "consecutiveFailures", created_at AS "createdAt"`;

importsRouter.get('/feeds', requirePermission('import.run'), async (_req, res) => {
  res.json({ data: await getDb().all(`SELECT ${FEED_COLS}, (SELECT COUNT(*) FROM product_sources s WHERE s.feed_id = feeds.id) AS products FROM feeds ORDER BY id`) });
});

importsRouter.post('/feeds', requirePermission('feeds.manage'), async (req: AuthedRequest, res) => {
  const b = feedSchema.strict().parse(req.body);
  if (!b.mapping.sku && !b.mapping.barcode) throw badRequest('Choose the SKU or barcode field', 'NO_KEY_COLUMN');
  const newId = await getDb().tx(async (t) => {
    const i = await t.value<number>(
      `INSERT INTO feeds (name, url, format, item_path, mapping, mode, interval_minutes, options, auth_header, auth_value, enabled, next_run_at)
       VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, ?::jsonb, ?, ?, ?, now()) RETURNING id`,
      b.name, b.url, b.format, b.itemPath ?? null, JSON.stringify(b.mapping), b.mode, b.intervalMinutes, JSON.stringify(b.options ?? {}), b.authHeader ?? null, b.authValue ?? null, b.enabled,
    );
    await audit(t, actorOf(req), 'FEED.CREATE', 'feed', i, { ...b, authValue: b.authValue ? '(set)' : null });
    return i;
  });
  res.status(201).json({ data: { id: newId } });
});

importsRouter.patch('/feeds/:id', requirePermission('feeds.manage'), async (req: AuthedRequest, res) => {
  const fid = id(req.params.id);
  const b = feedSchema.extend({ paused: z.boolean() }).partial().strict().parse(req.body);
  const cols: Record<string, [string, (v: unknown) => unknown]> = {
    name: ['name', (v) => v], url: ['url', (v) => v], format: ['format', (v) => v], itemPath: ['item_path', (v) => v ?? null],
    mapping: ['mapping', (v) => JSON.stringify(v)], mode: ['mode', (v) => v], intervalMinutes: ['interval_minutes', (v) => v],
    options: ['options', (v) => JSON.stringify(v ?? {})], authHeader: ['auth_header', (v) => v ?? null], authValue: ['auth_value', (v) => v ?? null],
    enabled: ['enabled', (v) => v], paused: ['paused', (v) => v],
  };
  const entries = Object.entries(b);
  if (!entries.length) return res.json({ data: { ok: true } });
  await getDb().tx(async (t) => {
    const r = await t.run(
      `UPDATE feeds SET ${entries.map(([k]) => `${cols[k][0]} = ?${k === 'mapping' || k === 'options' ? '::jsonb' : ''}`).join(', ')}, last_hash = NULL WHERE id = ?`,
      ...entries.map(([k, v]) => cols[k][1](v) as string),
      fid,
    );
    if (!r.changes) throw notFound('Feed not found');
    await audit(t, actorOf(req), b.paused === true ? 'FEED.PAUSE' : 'FEED.UPDATE', 'feed', fid, { ...b, authValue: b.authValue ? '(set)' : undefined });
  });
  res.json({ data: { ok: true } });
});

importsRouter.delete('/feeds/:id', requirePermission('feeds.manage'), async (req: AuthedRequest, res) => {
  const fid = id(req.params.id);
  await getDb().tx(async (t) => {
    const r = await t.run('DELETE FROM feeds WHERE id = ?', fid);
    if (!r.changes) throw notFound('Feed not found');
    await audit(t, actorOf(req), 'FEED.DELETE', 'feed', fid);
  });
  res.status(204).end();
});

importsRouter.post('/feeds/:id/run', requirePermission('feeds.manage'), async (req: AuthedRequest, res) => {
  const fid = id(req.params.id);
  if (!(await getDb().value('SELECT 1 FROM feeds WHERE id = ?', fid))) throw notFound('Feed not found');
  res.json({ data: await runFeed(fid, true) });
});

importsRouter.get('/feeds/:id/runs', requirePermission('import.run'), async (req, res) => {
  res.json({ data: await getDb().all('SELECT id, job_id, started_at, finished_at, status, items, updated, staged, unpublished, message FROM feed_runs WHERE feed_id = ? ORDER BY id DESC LIMIT 100', id(req.params.id)) });
});

/** Fetch a feed address and show its structure and a suggested mapping (nothing is applied). */
importsRouter.post('/feeds/test', requirePermission('feeds.manage'), async (req, res) => {
  const b = z.object({ url: z.url({ protocol: /^https?$/ }), format: z.enum(['xml', 'csv']), itemPath: z.string().max(300).nullish(), authHeader: z.string().regex(/^[A-Za-z0-9-]{1,60}$/).nullish(), authValue: z.string().max(2000).nullish() }).strict().parse(req.body);
  const got = await fetchSafe(b.url, { maxBytes: 50 * 1024 * 1024, timeoutMs: 30_000, headers: b.authHeader && b.authValue ? { [b.authHeader]: b.authValue } : undefined }).catch((e: Error) => {
    throw badRequest(`Could not read the feed: ${e.message}`, 'FEED_UNREACHABLE');
  });
  const parsed = parseFile(got.body, `feed.${b.format}`, b.itemPath);
  res.json({ data: { headers: parsed.headers, mapping: autoMap(parsed.headers), itemPath: parsed.itemPath ?? null, itemPaths: parsed.itemPaths ?? [], total: parsed.rows.length, sample: parsed.rows.slice(0, 5), bytes: got.body.length } });
});

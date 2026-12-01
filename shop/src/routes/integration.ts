/**
 * Warehouse integration API, version 1 (docs/shop/API_DOCUMENTATION.md). Every request is
 * signed (middleware/integrationAuth.ts). The main entry is POST /events; the other write
 * endpoints are shapes of the same events for systems that prefer one call per change.
 */
import { Router, json } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { badRequest } from '../lib/errors.js';
import { processEvents } from '../lib/sync.js';
import { acknowledgeCommitment, pendingCommitments } from '../lib/orders.js';
import { requireSignature, type SignedRequest } from '../middleware/integrationAuth.js';

export const integrationRouter = Router();

integrationRouter.use(rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false }));
// The signature covers the exact bytes received, so they are kept before parsing.
integrationRouter.use(
  json({
    limit: '25mb',
    verify: (req, _res, buf) => {
      (req as SignedRequest).rawBody = Buffer.from(buf);
    },
  }),
);
integrationRouter.use(requireSignature);

const ctxOf = (req: SignedRequest) => ({ requestId: req.integration?.requestId ?? null, keyId: req.integration?.keyId ?? null });
const batch = z.object({ source: z.string().max(100).optional(), sentAt: z.string().max(40).optional(), events: z.array(z.unknown()).min(1).max(1000) });

async function handle(req: SignedRequest, events: unknown[]) {
  const results = await processEvents(events, ctxOf(req));
  return { results, summary: tally(results.map((r) => r.status)) };
}
const tally = (list: string[]) => list.reduce<Record<string, number>>((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {});

integrationRouter.post(['/events', '/bulk-sync'], async (req: SignedRequest, res) => {
  const body = batch.parse(req.body);
  res.json(await handle(req, body.events));
});

/** One-call shapes: the body is an event without "type" (it follows from the route). */
const single = (type: string, fromParams?: (req: SignedRequest) => Record<string, unknown>) => async (req: SignedRequest, res: import('express').Response) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw badRequest('JSON object expected');
  const out = await handle(req, [{ ...req.body, ...(fromParams?.(req) ?? {}), type }]);
  const r = out.results[0];
  res.status(r.status === 'rejected' ? 422 : 200).json(r);
};
integrationRouter.post('/products', single('product.updated'));
integrationRouter.patch('/products/:externalId', async (req: SignedRequest, res) => {
  const body = req.body as { product?: Record<string, unknown> };
  if (body?.product && body.product.externalId !== undefined && body.product.externalId !== req.params.externalId)
    throw badRequest('externalId in the body differs from the address');
  return single('product.updated', () => ({ product: { ...(body?.product ?? {}), externalId: req.params.externalId } }))(req, res);
});
integrationRouter.delete('/products/:externalId', (req: SignedRequest, res) => single('product.archived', () => ({ externalId: req.params.externalId }))(req, res));
integrationRouter.post('/inventory', single('inventory.updated'));
integrationRouter.post('/reconcile', single('catalog.snapshot'));

integrationRouter.get('/status', async (_req, res) => {
  const db = getDb();
  const last = await db.get<{ received_at: string; event_id: string }>(
    "SELECT received_at, event_id FROM sync_events WHERE status <> 'rejected' ORDER BY id DESC LIMIT 1",
  );
  const counts = await db.get<{ products: number; archived: number; held: number }>(
    `SELECT (SELECT COUNT(*) FROM products WHERE external_id IS NOT NULL AND wh_status <> 'DELETED') AS products,
            (SELECT COUNT(*) FROM products WHERE wh_status = 'DELETED') AS archived,
            (SELECT COUNT(*) FROM held_snapshots WHERE resolution IS NULL) AS held`,
  );
  res.json({ ok: true, lastEventAt: last?.received_at ?? null, lastEventId: last?.event_id ?? null, ...counts });
});

integrationRouter.get('/sync-history', async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  const rows = await getDb().all(
    'SELECT event_id, type, external_id, version::text AS version, status, message, received_at FROM sync_events ORDER BY id DESC LIMIT ?',
    limit,
  );
  res.json({ data: rows });
});

/**
 * Stock changes the warehouse must make for the shop (dispatch for a confirmed order, receipt
 * for a return). The warehouse collects them, applies each once (it keeps the id), sends its
 * new stock, then acknowledges.
 */
integrationRouter.get('/commitments', async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const rows = await getDb().tx((t) => pendingCommitments(t, limit));
  res.json({ data: rows });
});

integrationRouter.post('/commitments/:id/ack', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw badRequest('Invalid id');
  const body = z
    .object({ status: z.enum(['applied', 'failed']), message: z.string().max(1000).nullish(), warehouseRef: z.string().max(100).nullish() })
    .parse(req.body);
  res.json({ data: await getDb().tx((t) => acknowledgeCommitment(t, id, body)) });
});

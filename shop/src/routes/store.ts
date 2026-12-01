/**
 * Public store API, used by the storefront (any design: it only reads this API). Read-only for
 * now; cart, checkout and accounts come with the e-commerce phase. Never returns purchase
 * prices, suppliers, unpublished or archived products.
 */
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getPublic, listPublic } from '../lib/catalog.js';
import { notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';

export const storeRouter = Router();

// Prices and stock change all the time: short caching only.
storeRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'public, max-age=30');
  next();
});

const amount = z.string().regex(/^\d{1,10}([.,]\d{1,2})?$/).transform((s) => s.replace(',', '.'));
const listQuery = z.object({
  q: z.string().max(200).optional(),
  category: z.string().max(100).optional(),
  brand: z.string().max(100).optional(),
  minPrice: amount.optional(),
  maxPrice: amount.optional(),
  available: z.enum(['1', 'true']).optional(),
  sort: z.enum(['relevance', 'price_asc', 'price_desc', 'newest']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
});

storeRouter.get('/products', async (req, res) => {
  const q = listQuery.parse(req.query);
  const db = getDb();
  res.json({ data: await listPublic(db, await getSettings(db), { ...q, available: Boolean(q.available) }) });
});

storeRouter.get('/products/:slug', async (req, res) => {
  const db = getDb();
  const p = await getPublic(db, await getSettings(db), String(req.params.slug).slice(0, 120));
  if (!p) throw notFound('Product not found');
  res.json({ data: p });
});

storeRouter.get('/categories', async (_req, res) => {
  res.json({ data: await getDb().all('SELECT name, slug::text AS slug, parent_id, id, sort FROM categories ORDER BY sort, name') });
});

storeRouter.get('/brands', async (_req, res) => {
  res.json({ data: await getDb().all('SELECT name::text AS name, slug::text AS slug FROM brands ORDER BY name') });
});

storeRouter.get('/settings', async (_req, res) => {
  const s = await getSettings(getDb());
  res.json({ data: { storeMode: s.storeMode, storeName: s.storeName, storeEmail: s.storeEmail, pages: s.pages, currency: 'EUR', locale: 'el-GR' } });
});

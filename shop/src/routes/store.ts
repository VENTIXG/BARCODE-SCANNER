/**
 * Public store API, used by the storefront (any design: it only reads this API). Read-only for
 * now; cart, checkout and accounts come with the e-commerce phase. Never returns purchase
 * prices, suppliers, unpublished or archived products.
 */
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getPublic, listPublic, publicCategories } from '../lib/catalog.js';
import { cardAvailable } from '../lib/payments.js';
import { siteImageInfo } from '../lib/siteImages.js';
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
  sale: z.enum(['1', 'true']).optional(),
  sort: z.enum(['relevance', 'price_asc', 'price_desc', 'newest']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
});

storeRouter.get('/products', async (req, res) => {
  const q = listQuery.parse(req.query);
  const db = getDb();
  res.json({ data: await listPublic(db, await getSettings(db), { ...q, available: Boolean(q.available), onSale: Boolean(q.sale) }) });
});

storeRouter.get('/products/:slug', async (req, res) => {
  const db = getDb();
  const p = await getPublic(db, await getSettings(db), String(req.params.slug).slice(0, 120));
  if (!p) throw notFound('Product not found');
  res.json({ data: p });
});

storeRouter.get('/categories', async (_req, res) => {
  res.json({ data: await publicCategories(getDb()) });
});

storeRouter.get('/brands', async (_req, res) => {
  res.json({ data: await getDb().all('SELECT name::text AS name, slug::text AS slug FROM brands ORDER BY name') });
});

storeRouter.get('/settings', async (_req, res) => {
  // The look (design, colour, pictures) must follow a change in the admin at once: always asked again.
  res.set('Cache-Control', 'no-cache');
  const db = getDb();
  const s = await getSettings(db);
  // The lowest "free shipping from" of the active ways of shipping, for the banner and the cart.
  const freeOver = await db.value<string>('SELECT MIN(free_over)::text FROM shipping_methods WHERE active AND free_over IS NOT NULL');
  res.json({
    data: {
      storeMode: s.storeMode,
      storeName: s.storeName,
      storeEmail: s.storeEmail,
      pages: s.pages,
      currency: 'EUR',
      locale: 'el-GR',
      appearance: s.appearance,
      images: await siteImageInfo(db),
      freeShippingOver: freeOver ?? null,
      paymentMethods: (['card', 'bank_transfer', 'cod'] as const).filter((m) => s.paymentMethods[m] && (m !== 'card' || cardAvailable())),
    },
  });
});

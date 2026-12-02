/**
 * Admin API (signed-in staff; every route checks a permission on the server).
 * Products: only shop-owned fields can be edited here. Codes, warehouse name, prices from the
 * warehouse and physical stock come from the warehouse and are changed there.
 */
import crypto from 'node:crypto';
import { Router, raw } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { getAdmin, listAdmin } from '../lib/catalog.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { normDecimal, toCents } from '../lib/money.js';
import { can, ROLES } from '../lib/permissions.js';
import { appearanceSchema, getSettings, saveSettings, settingsSchema } from '../lib/settings.js';
import { SITE_IMAGES, makeSiteCopies, saveSiteImage, siteImageInfo, type SiteImage } from '../lib/siteImages.js';
import { offsiteSettings, offsiteStatus, syncOffsite } from '../lib/offsite.js';
import { slugify, uniqueSlug } from '../lib/slug.js';
import { resolveHeldSnapshot } from '../lib/sync.js';
import { encrypt } from '../lib/secrets.js';
import { backupDir, backupDue, backupKeep, backupPath, listBackups, runBackup } from '../lib/backup.js';
import { publicBase } from '../lib/publicUrl.js';
import { SKROUTZ_AVAILABILITY, clearFeedCache, feedReport } from '../lib/merchantFeeds.js';
import { sniffImage } from '../lib/images.js';
import { ADMIN_ROLES, actorOf, requirePermission, type AuthedRequest } from '../middleware/auth.js';
import { passwordSchema } from './auth.js';

export const adminRouter = Router();

const id = (v: unknown) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 2_147_483_647) throw badRequest('Invalid id');
  return n;
};
const page = z.object({ page: z.coerce.number().int().min(1).max(100_000).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) });
const money = z
  .string()
  .trim()
  .regex(/^\d{1,10}([.,]\d{1,2})?$/, 'an amount such as 19.90')
  .transform((s) => normDecimal(s.replace(',', '.'), 2)!)
  .refine((s) => toCents(s) > 0, 'must be more than 0');

// ---- Dashboard ------------------------------------------------------------------------------

adminRouter.get('/dashboard', requirePermission('dashboard.view'), async (req: AuthedRequest, res) => {
  const db = getDb();
  const s = await getSettings(db);
  const counts = await db.get<Record<string, number | string>>(
    `SELECT COUNT(*) FILTER (WHERE status <> 'ARCHIVED') AS products,
            COUNT(*) FILTER (WHERE status = 'PUBLISHED') AS published,
            COUNT(*) FILTER (WHERE status = 'DRAFT') AS drafts,
            COUNT(*) FILTER (WHERE status = 'ARCHIVED') AS archived,
            COUNT(*) FILTER (WHERE status <> 'ARCHIVED' AND GREATEST(0, i.physical - i.reserved - @buffer) <= 0) AS out_of_stock,
            COALESCE(SUM(i.physical) FILTER (WHERE status <> 'ARCHIVED'), 0)::text AS units,
            COALESCE(SUM(GREATEST(i.physical, 0) * p.purchase_price) FILTER (WHERE status <> 'ARCHIVED'), 0)::numeric(14,2)::text AS purchase_value,
            COALESCE(SUM(GREATEST(i.physical, 0) * COALESCE(p.price_override, p.wh_selling_price)) FILTER (WHERE status <> 'ARCHIVED'), 0)::numeric(14,2)::text AS selling_value
       FROM products p JOIN inventory i ON i.product_id = p.id`,
    { buffer: s.stockBuffer },
  );
  const sync = await db.get<Record<string, unknown>>(
    `SELECT (SELECT MAX(received_at) FROM sync_events WHERE status <> 'rejected') AS last_event_at,
            (SELECT COUNT(*) FROM sync_events WHERE status = 'rejected' AND received_at > now() - interval '1 day') AS rejected_24h,
            (SELECT COUNT(*) FROM held_snapshots WHERE resolution IS NULL) AS held`,
  );
  const movements = await db.all(
    `SELECT m.created_at, m.type, m.quantity_before::text AS before, m.quantity_change::text AS change, m.quantity_after::text AS after,
            p.id AS product_id, p.sku::text AS sku, COALESCE(p.title, p.wh_name) AS title
       FROM inventory_movements m JOIN products p ON p.id = m.product_id ORDER BY m.id DESC LIMIT 10`,
  );
  // Stock value at purchase price only for roles that may see purchase prices.
  if (!can(req.staff!.role, 'prices.purchase.view')) delete counts!.purchase_value;
  const orders = await db.get<Record<string, unknown>>(
    `SELECT COUNT(*) FILTER (WHERE status IN ('PENDING','AWAITING_PAYMENT','CONFIRMED','PROCESSING')) AS open,
            COUNT(*) FILTER (WHERE attention IS NOT NULL AND status NOT IN ('CANCELLED','REFUNDED')) AS attention,
            COUNT(*) FILTER (WHERE created_at > date_trunc('day', now())) AS today,
            SUM(grand_total - refunded_total) FILTER (WHERE paid_at > now() - interval '30 days')::numeric(14,2)::text AS revenue_30d
       FROM orders`,
  );
  if (!can(req.staff!.role, 'reports.financial')) delete orders!.revenue_30d;
  res.json({ data: { ...counts, sync, recentMovements: movements, orders } });
});

// ---- Products ---------------------------------------------------------------------------------

const listQuery = page.extend({
  q: z.string().max(200).optional(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  stock: z.enum(['out', 'in']).optional(),
  review: z.enum(['1', 'true']).optional(),
  sort: z.enum(['updated', 'sku', 'title', 'stock']).optional(),
});

adminRouter.get('/products', requirePermission('products.view'), async (req: AuthedRequest, res) => {
  const q = listQuery.parse(req.query);
  const db = getDb();
  res.json({ data: await listAdmin(db, await getSettings(db), { ...q, review: Boolean(q.review) }, can(req.staff!.role, 'prices.purchase.view')) });
});

adminRouter.get('/products/:id', requirePermission('products.view'), async (req: AuthedRequest, res) => {
  const db = getDb();
  const p = await getAdmin(db, await getSettings(db), id(req.params.id), can(req.staff!.role, 'prices.purchase.view'));
  if (!p) throw notFound('Product not found');
  res.json({ data: p });
});

adminRouter.get('/products/:id/stock-history', requirePermission('inventory.view'), async (req, res) => {
  const rows = await getDb().all(
    `SELECT id, type, quantity_before::text AS before, quantity_change::text AS change, quantity_after::text AS after, source,
            external_event_id, reference, created_at FROM inventory_movements WHERE product_id = ? ORDER BY id DESC LIMIT 500`,
    id(req.params.id),
  );
  res.json({ data: rows });
});

adminRouter.get('/products/:id/price-history', requirePermission('products.view'), async (req: AuthedRequest, res) => {
  const purchase = can(req.staff!.role, 'prices.purchase.view');
  const rows = await getDb().all(
    `SELECT id, field, old_value::text AS old_value, new_value::text AS new_value, source, external_event_id, created_at
       FROM price_history WHERE product_id = ? ${purchase ? '' : "AND field <> 'purchase_price'"} ORDER BY id DESC LIMIT 500`,
    id(req.params.id),
  );
  res.json({ data: rows });
});

/** Shop-owned fields only (strict: anything else, e.g. sku or purchasePrice, is refused). */
const productPatch = z
  .object({
    title: z.string().trim().min(1).max(300).nullable(),
    slug: z.string().trim().min(1).max(100),
    shortDescription: z.string().max(1000).nullable(),
    description: z.string().max(50_000).nullable(),
    seoTitle: z.string().max(200).nullable(),
    seoDescription: z.string().max(400).nullable(),
    brandId: z.number().int().positive().nullable(),
    categoryId: z.number().int().positive().nullable(),
    priceOverride: money.nullable(),
    discountPrice: money.nullable(),
    taxClass: z.string().trim().min(1).max(40),
  })
  .partial()
  .strict();

const COLUMNS: Record<string, string> = {
  title: 'title',
  slug: 'slug',
  shortDescription: 'short_description',
  description: 'description',
  seoTitle: 'seo_title',
  seoDescription: 'seo_description',
  brandId: 'brand_id',
  categoryId: 'category_id',
  priceOverride: 'price_override',
  discountPrice: 'discount_price',
  taxClass: 'tax_class',
};

adminRouter.patch('/products/:id', requirePermission('products.edit'), async (req: AuthedRequest, res) => {
  const pid = id(req.params.id);
  const patch = productPatch.parse(req.body);
  const db = getDb();
  await db.tx(async (t) => {
    const before = await t.get<{ price_override: string | null; discount_price: string | null }>(
      'SELECT price_override::text AS price_override, discount_price::text AS discount_price FROM products WHERE id = ? FOR UPDATE',
      pid,
    );
    if (!before) throw notFound('Product not found');
    if (patch.slug !== undefined) {
      const slug = slugify(patch.slug);
      if (await t.value('SELECT 1 FROM products WHERE slug = ? AND id <> ?', slug, pid)) throw conflict('Another product uses this address', 'SLUG_TAKEN');
      patch.slug = slug;
    }
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      sets.push(`${COLUMNS[k]} = ?`);
      values.push(v as string | number | null);
    }
    if (!sets.length) return;
    await t.run(`UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = ?`, ...values, pid);
    for (const [field, col] of [['priceOverride', 'price_override'], ['discountPrice', 'discount_price']] as const) {
      if (patch[field] === undefined || patch[field] === before[col]) continue;
      await t.run(
        "INSERT INTO price_history (product_id, field, old_value, new_value, source, user_id) VALUES (?, ?, ?, ?, 'admin', ?)",
        pid,
        col,
        before[col],
        patch[field],
        req.staff!.id,
      );
    }
    await audit(t, actorOf(req), 'PRODUCT.UPDATE', 'product', pid, patch);
  });
  res.json({ data: await getAdmin(db, await getSettings(db), pid, can(req.staff!.role, 'prices.purchase.view')) });
});

type Action = 'publish' | 'unpublish' | 'archive' | 'restore';
async function changeStatus(req: AuthedRequest, ids: number[], action: Action) {
  const db = getDb();
  return db.tx(async (t) => {
    const done: number[] = [];
    const refused: { id: number; reason: string }[] = [];
    for (const pid of ids) {
      const p = await t.get<{ status: string; wh_status: string; price: string | null }>(
        'SELECT status, wh_status, COALESCE(price_override, wh_selling_price)::text AS price FROM products WHERE id = ? FOR UPDATE',
        pid,
      );
      if (!p) {
        refused.push({ id: pid, reason: 'NOT_FOUND' });
        continue;
      }
      if (action === 'publish') {
        if (p.status === 'ARCHIVED') refused.push({ id: pid, reason: 'ARCHIVED' });
        else if (!p.price || toCents(p.price) <= 0) refused.push({ id: pid, reason: 'NO_PRICE' });
        else {
          await t.run("UPDATE products SET status = 'PUBLISHED', updated_at = now() WHERE id = ?", pid);
          done.push(pid);
        }
      } else if (action === 'unpublish') {
        if (p.status !== 'PUBLISHED') refused.push({ id: pid, reason: 'NOT_PUBLISHED' });
        else {
          await t.run("UPDATE products SET status = 'DRAFT', updated_at = now() WHERE id = ?", pid);
          done.push(pid);
        }
      } else if (action === 'archive') {
        if (p.status === 'ARCHIVED') refused.push({ id: pid, reason: 'ALREADY_ARCHIVED' });
        else {
          await t.run(
            "UPDATE products SET status_before_archive = status, status = 'ARCHIVED', archived_at = now(), archived_by_warehouse = false, updated_at = now() WHERE id = ?",
            pid,
          );
          done.push(pid);
        }
      } else {
        if (p.status !== 'ARCHIVED') refused.push({ id: pid, reason: 'NOT_ARCHIVED' });
        else if (p.wh_status === 'DELETED') refused.push({ id: pid, reason: 'DELETED_IN_WAREHOUSE' });
        else {
          await t.run(
            "UPDATE products SET status = 'DRAFT', status_before_archive = NULL, archived_at = NULL, archived_by_warehouse = false, updated_at = now() WHERE id = ?",
            pid,
          );
          done.push(pid);
        }
      }
    }
    if (done.length) await audit(t, actorOf(req), `PRODUCT.${action.toUpperCase()}`, 'product', done.join(','), { ids: done });
    return { done, refused };
  });
}

for (const action of ['publish', 'unpublish', 'archive', 'restore'] as const) {
  adminRouter.post(`/products/:id/${action}`, requirePermission(action === 'publish' || action === 'unpublish' ? 'products.publish' : 'products.edit'), async (req: AuthedRequest, res) => {
    const r = await changeStatus(req, [id(req.params.id)], action);
    if (r.refused.length) throw conflict(`Cannot ${action}: ${r.refused[0].reason}`, r.refused[0].reason);
    res.json({ data: r });
  });
}

adminRouter.post('/products/bulk', requirePermission('products.publish'), async (req: AuthedRequest, res) => {
  const body = z
    .object({
      ids: z.array(z.number().int().positive()).min(1).max(1000),
      action: z.enum(['publish', 'unpublish', 'archive', 'restore', 'set-category', 'set-brand']),
      categoryId: z.number().int().positive().nullable().optional(),
      brandId: z.number().int().positive().nullable().optional(),
    })
    .strict()
    .parse(req.body);
  if (body.action === 'set-category' || body.action === 'set-brand') {
    const col = body.action === 'set-category' ? 'category_id' : 'brand_id';
    const value = body.action === 'set-category' ? body.categoryId : body.brandId;
    if (value === undefined) throw badRequest(`${body.action === 'set-category' ? 'categoryId' : 'brandId'} is required`);
    const db = getDb();
    const r = await db.tx(async (t) => {
      const changed = await t.run(`UPDATE products SET ${col} = ?, updated_at = now() WHERE id IN (SELECT jsonb_array_elements_text(?::jsonb)::int)`, value, JSON.stringify(body.ids));
      await audit(t, actorOf(req), `PRODUCT.BULK_${body.action.toUpperCase()}`, 'product', undefined, { ids: body.ids, value });
      return changed.changes;
    });
    return res.json({ data: { done: r } });
  }
  res.json({ data: await changeStatus(req, body.ids, body.action) });
});

// ---- Images (shop-owned; the synchronization never touches them) -------------------------------

export { sniffImage } from '../lib/images.js';

adminRouter.post(
  '/products/:id/images',
  requirePermission('products.edit'),
  raw({ type: () => true, limit: '8mb' }),
  async (req: AuthedRequest, res) => {
    const pid = id(req.params.id);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const type = sniffImage(data);
    if (!type) throw badRequest('Only JPEG, PNG, WebP or GIF images', 'BAD_IMAGE');
    const alt = typeof req.query.alt === 'string' ? req.query.alt.slice(0, 300) : null;
    const db = getDb();
    const imageId = await db.tx(async (t) => {
      if (!(await t.value('SELECT 1 FROM products WHERE id = ?', pid))) throw notFound('Product not found');
      const first = !(await t.value('SELECT 1 FROM product_images WHERE product_id = ?', pid));
      const sort = ((await t.value<number>('SELECT MAX(sort) FROM product_images WHERE product_id = ?', pid)) ?? -1) + 1;
      const newId = await t.value<number>(
        'INSERT INTO product_images (product_id, sort, is_main, alt, content_type, bytes, data) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
        pid,
        sort,
        first,
        alt,
        type,
        data.length,
        data,
      );
      await audit(t, actorOf(req), 'PRODUCT.IMAGE_ADD', 'product', pid, { imageId: newId, bytes: data.length });
      return newId;
    });
    res.status(201).json({ data: { id: imageId, url: `/media/${imageId}`, contentType: type } });
  },
);

/** The image itself, for staff (also of drafts, unlike the public /media). */
adminRouter.get('/images/:imageId/file', requirePermission('products.view'), async (req, res) => {
  const img = await getDb().get<{ content_type: string; data: Uint8Array }>('SELECT content_type, data FROM product_images WHERE id = ?', id(req.params.imageId));
  if (!img) throw notFound('Image not found');
  res.set({ 'Content-Type': img.content_type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  res.send(Buffer.from(img.data));
});

adminRouter.get('/products/:id/images', requirePermission('products.view'), async (req, res) => {
  res.json({ data: await getDb().all('SELECT id, sort, is_main, alt, content_type, bytes, created_at FROM product_images WHERE product_id = ? ORDER BY sort, id', id(req.params.id)) });
});

adminRouter.patch('/images/:imageId', requirePermission('products.edit'), async (req: AuthedRequest, res) => {
  const body = z.object({ alt: z.string().max(300).nullable(), sort: z.number().int().min(0).max(1000), isMain: z.literal(true) }).partial().strict().parse(req.body);
  const iid = id(req.params.imageId);
  await getDb().tx(async (t) => {
    const img = await t.get<{ product_id: number }>('SELECT product_id FROM product_images WHERE id = ? FOR UPDATE', iid);
    if (!img) throw notFound('Image not found');
    if (body.alt !== undefined) await t.run('UPDATE product_images SET alt = ? WHERE id = ?', body.alt, iid);
    if (body.sort !== undefined) await t.run('UPDATE product_images SET sort = ? WHERE id = ?', body.sort, iid);
    if (body.isMain) await t.run('UPDATE product_images SET is_main = (id = ?) WHERE product_id = ?', iid, img.product_id);
    await audit(t, actorOf(req), 'PRODUCT.IMAGE_UPDATE', 'image', iid, body);
  });
  res.json({ data: { ok: true } });
});

adminRouter.delete('/images/:imageId', requirePermission('products.edit'), async (req: AuthedRequest, res) => {
  const iid = id(req.params.imageId);
  await getDb().tx(async (t) => {
    const img = await t.get<{ product_id: number; is_main: boolean }>('SELECT product_id, is_main FROM product_images WHERE id = ? FOR UPDATE', iid);
    if (!img) throw notFound('Image not found');
    await t.run('DELETE FROM product_images WHERE id = ?', iid);
    if (img.is_main)
      await t.run('UPDATE product_images SET is_main = true WHERE id = (SELECT id FROM product_images WHERE product_id = ? ORDER BY sort, id LIMIT 1)', img.product_id);
    await audit(t, actorOf(req), 'PRODUCT.IMAGE_DELETE', 'image', iid);
  });
  res.status(204).end();
});

// ---- Brands and categories --------------------------------------------------------------------

for (const kind of ['brands', 'categories'] as const) {
  const schema =
    kind === 'brands'
      ? z.object({ name: z.string().trim().min(1).max(120) }).strict()
      : z.object({ name: z.string().trim().min(1).max(120), parentId: z.number().int().positive().nullable().optional(), sort: z.number().int().min(0).max(10_000).optional() }).strict();

  adminRouter.get(`/${kind}`, requirePermission('products.view'), async (_req, res) => {
    const extra = kind === 'categories' ? ', parent_id, sort' : '';
    res.json({ data: await getDb().all(`SELECT id, name::text AS name, slug::text AS slug${extra}, (SELECT COUNT(*) FROM products p WHERE p.${kind === 'brands' ? 'brand_id' : 'category_id'} = x.id) AS products FROM ${kind} x ORDER BY ${kind === 'categories' ? 'sort, ' : ''}name`) });
  });

  adminRouter.post(`/${kind}`, requirePermission('catalog.manage'), async (req: AuthedRequest, res) => {
    const body = schema.parse(req.body) as { name: string; parentId?: number | null; sort?: number };
    const created = await getDb().tx(async (t) => {
      if (kind === 'categories' && body.parentId && !(await t.value('SELECT 1 FROM categories WHERE id = ?', body.parentId))) throw badRequest('Parent category not found');
      const slug = await uniqueSlug(t, kind, body.name);
      const newId =
        kind === 'brands'
          ? await t.value<number>('INSERT INTO brands (name, slug) VALUES (?, ?) RETURNING id', body.name, slug)
          : await t.value<number>('INSERT INTO categories (name, slug, parent_id, sort) VALUES (?, ?, ?, ?) RETURNING id', body.name, slug, body.parentId ?? null, body.sort ?? 0);
      await audit(t, actorOf(req), `${kind.toUpperCase()}.CREATE`, kind, newId, body);
      return { id: newId, slug };
    });
    res.status(201).json({ data: { ...created, ...body } });
  });

  adminRouter.patch(`/${kind}/:id`, requirePermission('catalog.manage'), async (req: AuthedRequest, res) => {
    const rid = id(req.params.id);
    const body = (schema as z.ZodObject).partial().parse(req.body) as { name?: string; parentId?: number | null; sort?: number };
    await getDb().tx(async (t) => {
      if (!(await t.value(`SELECT 1 FROM ${kind} WHERE id = ?`, rid))) throw notFound();
      if (body.name) await t.run(`UPDATE ${kind} SET name = ? WHERE id = ?`, body.name, rid);
      if (kind === 'categories') {
        if (body.parentId !== undefined) {
          // A category cannot be moved under itself or one of its own subcategories.
          const loop = body.parentId
            ? await t.value(
                'WITH RECURSIVE up AS (SELECT id, parent_id FROM categories WHERE id = ? UNION ALL SELECT c.id, c.parent_id FROM categories c JOIN up ON c.id = up.parent_id) SELECT 1 FROM up WHERE id = ?',
                body.parentId,
                rid,
              )
            : null;
          if (loop) throw badRequest('A category cannot be inside itself');
          await t.run('UPDATE categories SET parent_id = ? WHERE id = ?', body.parentId, rid);
        }
        if (body.sort !== undefined) await t.run('UPDATE categories SET sort = ? WHERE id = ?', body.sort, rid);
      }
      await audit(t, actorOf(req), `${kind.toUpperCase()}.UPDATE`, kind, rid, body);
    });
    res.json({ data: { ok: true } });
  });

  adminRouter.delete(`/${kind}/:id`, requirePermission('catalog.manage'), async (req: AuthedRequest, res) => {
    const rid = id(req.params.id);
    await getDb().tx(async (t) => {
      if (kind === 'categories' && (await t.value('SELECT 1 FROM categories WHERE parent_id = ?', rid))) throw conflict('The category has subcategories', 'HAS_CHILDREN');
      const r = await t.run(`DELETE FROM ${kind} WHERE id = ?`, rid);
      if (!r.changes) throw notFound();
      await audit(t, actorOf(req), `${kind.toUpperCase()}.DELETE`, kind, rid);
    });
    res.status(204).end();
  });
}

// ---- Settings ---------------------------------------------------------------------------------

adminRouter.get('/settings', requirePermission('dashboard.view'), async (_req, res) => {
  res.json({ data: await getSettings(getDb()) });
});

adminRouter.put('/settings', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const patch = settingsSchema.partial().strict().parse(req.body);
  // Whoever requires it uses it first: otherwise they would lock themselves out of the admin.
  if (patch.twoFactorForAdmins && ADMIN_ROLES.includes(req.staff!.role) && !req.staff!.twoFactor)
    throw badRequest('Turn on two-step sign-in for your own account first', 'TWO_FACTOR_SELF_FIRST');
  const saved = await getDb().tx(async (t) => {
    const s = await saveSettings(t, patch);
    await audit(t, actorOf(req), 'SETTINGS.UPDATE', 'settings', undefined, patch);
    return s;
  });
  res.json({ data: saved });
});

// ---- Appearance of the storefront: colours, texts, logo and home picture (lib/siteImages.ts) -------

adminRouter.get('/appearance', requirePermission('dashboard.view'), async (_req, res) => {
  const db = getDb();
  res.json({ data: { appearance: (await getSettings(db)).appearance, images: await siteImageInfo(db) } });
});

adminRouter.put('/appearance', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const body = appearanceSchema.parse(req.body);
  const saved = await getDb().tx(async (t) => {
    const s = await saveSettings(t, { appearance: body });
    await audit(t, actorOf(req), 'SETTINGS.APPEARANCE', 'settings', 'appearance', body);
    return s.appearance;
  });
  res.json({ data: saved });
});

const siteImageKind = (v: unknown) => {
  if (!SITE_IMAGES.includes(v as SiteImage)) throw notFound();
  return v as SiteImage;
};

adminRouter.post(
  '/site-images/:kind',
  requirePermission('settings.manage'),
  raw({ type: () => true, limit: '15mb' }),
  async (req: AuthedRequest, res) => {
    const kind = siteImageKind(req.params.kind);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const copies = await makeSiteCopies(kind, data);
    const db = getDb();
    await db.tx(async (t) => {
      await saveSiteImage(t, kind, copies);
      await audit(t, actorOf(req), 'SETTINGS.SITE_IMAGE', 'settings', kind, { bytes: data.length, copies: copies.map((c) => c.width) });
    });
    res.status(201).json({ data: (await siteImageInfo(db))[kind] });
  },
);

adminRouter.delete('/site-images/:kind', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const kind = siteImageKind(req.params.kind);
  await getDb().tx(async (t) => {
    await t.run('DELETE FROM site_images WHERE key = ?', kind);
    await audit(t, actorOf(req), 'SETTINGS.SITE_IMAGE_REMOVED', 'settings', kind);
  });
  res.status(204).end();
});

// ---- Product feeds for Skroutz and Google (lib/merchantFeeds.ts) --------------------------------

/** The feeds' state, their addresses and what the products lack for them. */
adminRouter.get('/merchant-feeds', requirePermission('feeds.manage'), async (_req, res) => {
  const db = getDb();
  const s = await getSettings(db);
  const base = await publicBase(db);
  res.json({
    data: {
      ...s.merchantFeeds,
      storeOpen: s.storeMode === 'open',
      publicUrl: base || null,
      https: base.startsWith('https://'),
      urls: base ? { skroutz: `${base}/feeds/skroutz.xml`, google: `${base}/feeds/google.xml` } : null,
      availabilityOptions: SKROUTZ_AVAILABILITY,
      report: await feedReport(db, s, base),
    },
  });
});

adminRouter.put('/merchant-feeds', requirePermission('feeds.manage'), async (req: AuthedRequest, res) => {
  const body = settingsSchema.shape.merchantFeeds.parse(req.body);
  const saved = await getDb().tx(async (t) => {
    const s = await saveSettings(t, { merchantFeeds: body });
    await audit(t, actorOf(req), 'SETTINGS.MERCHANT_FEEDS', 'settings', 'merchantFeeds', body);
    return s.merchantFeeds;
  });
  clearFeedCache();
  res.json({ data: saved });
});

// ---- Backups (made here and downloaded; restored on the server only, lib/backup.ts) ------------

adminRouter.get('/backups', requirePermission('settings.manage'), (_req, res) => {
  const dir = backupDir();
  // Copies in cloud storage (lib/offsite.ts): set up on the server (eshop offsite), shown here.
  res.json({ data: { folder: dir || null, keep: backupKeep(), due: backupDue(dir), files: listBackups(dir), offsite: offsiteStatus() } });
});

/** Upload to the cloud now what is not there yet (normally right after every backup). */
adminRouter.post('/backups/offsite-sync', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  if (!offsiteSettings()) throw badRequest('Cloud backup is not configured on this server (eshop offsite)', 'OFFSITE_NOT_CONFIGURED');
  let uploaded: string[];
  try {
    ({ uploaded } = await syncOffsite());
  } catch (e) {
    throw badRequest(`The upload to the cloud failed: ${(e as Error).message}`.slice(0, 400), 'OFFSITE_FAILED');
  }
  await audit(getDb(), actorOf(req), 'BACKUP.OFFSITE_SYNC', 'backup', undefined, { uploaded });
  res.json({ data: { uploaded, status: offsiteStatus() } });
});

adminRouter.post('/backups', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const file = await runBackup(getDb(), 'manual');
  await audit(getDb(), actorOf(req), 'BACKUP.CREATE', 'backup', file.name, { size: file.size });
  res.status(201).json({ data: file });
});

adminRouter.get('/backups/:name', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const name = String(req.params.name);
  const file = backupPath(name);
  if (!file) throw notFound('Backup not found');
  // A backup holds every customer's details: who took one is recorded.
  await audit(getDb(), actorOf(req), 'BACKUP.DOWNLOAD', 'backup', name);
  res.download(file, name, { headers: { 'Content-Type': 'application/gzip' } });
});

// ---- Integration ------------------------------------------------------------------------------

adminRouter.get('/integration', requirePermission('integration.view'), async (_req, res) => {
  const db = getDb();
  const status = await db.get(
    `SELECT (SELECT MAX(received_at) FROM sync_events WHERE status <> 'rejected') AS last_event_at,
            (SELECT COUNT(*) FROM sync_events WHERE received_at > now() - interval '1 day') AS events_24h,
            (SELECT COUNT(*) FROM sync_events WHERE status = 'rejected' AND received_at > now() - interval '1 day') AS rejected_24h,
            (SELECT COUNT(*) FROM products WHERE external_id IS NOT NULL AND wh_status <> 'DELETED') AS synced_products`,
  );
  const held = await db.all(
    'SELECT id, event_id, version::text AS version, would_archive, total, received_at FROM held_snapshots WHERE resolution IS NULL ORDER BY id',
  );
  // Key ids only, never the secrets.
  const { config } = await import('../config.js');
  const own = await db.column<string>('SELECT id FROM integration_keys WHERE revoked_at IS NULL ORDER BY created_at');
  res.json({ data: { ...status, held, keys: [...config.warehouseKeys.keys(), ...own] } });
});

// ---- Warehouse integration keys ------------------------------------------------------------

adminRouter.get('/integration/keys', requirePermission('integration.view'), async (_req, res) => {
  const { config } = await import('../config.js');
  const own = await getDb().all(
    `SELECT k.id, k.name, k.created_at, k.last_used_at, k.revoked_at, u.email::text AS created_by
       FROM integration_keys k LEFT JOIN users u ON u.id = k.created_by ORDER BY k.created_at DESC`,
  );
  const fromEnv = [...config.warehouseKeys.keys()].map((id) => ({ id, name: 'WAREHOUSE_KEYS (server environment)', source: 'environment' }));
  res.json({ data: [...fromEnv, ...own.map((k) => ({ ...k, source: 'admin' }))] });
});

/** A new key: the secret is shown in this answer only, and stored encrypted. */
adminRouter.post('/integration/keys', requirePermission('integration.manage'), async (req: AuthedRequest, res) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(100) }).strict().parse(req.body);
  const keyId = `wh-${crypto.randomBytes(5).toString('hex')}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  const db = getDb();
  await db.tx(async (t) => {
    await t.run('INSERT INTO integration_keys (id, name, secret_enc, created_by) VALUES (?, ?, ?, ?)', keyId, name, encrypt(secret), req.staff!.id);
    await audit(t, actorOf(req), 'INTEGRATION.KEY_CREATE', 'integration_key', keyId, { name });
  });
  res.status(201).json({ data: { keyId, secret, shopUrl: await publicBase(db, req) } });
});

adminRouter.post('/integration/keys/:keyId/revoke', requirePermission('integration.manage'), async (req: AuthedRequest, res) => {
  const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).parse(req.params.keyId);
  await getDb().tx(async (t) => {
    const r = await t.run('UPDATE integration_keys SET revoked_at = now() WHERE id = ? AND revoked_at IS NULL', keyId);
    if (!r.changes) throw notFound('Key not found or already revoked');
    await audit(t, actorOf(req), 'INTEGRATION.KEY_REVOKE', 'integration_key', keyId);
  });
  res.json({ data: { ok: true } });
});

adminRouter.get('/integration/events', requirePermission('integration.view'), async (req, res) => {
  const q = page.extend({ status: z.enum(['applied', 'stale', 'held', 'rejected']).optional(), externalId: z.string().max(64).optional() }).parse(req.query);
  const rows = await getDb().all(
    `SELECT id, event_id, type, external_id, version::text AS version, status, message, request_id, received_at FROM sync_events
      WHERE (@status::text IS NULL OR status = @status) AND (@ext::text IS NULL OR external_id = @ext)
      ORDER BY id DESC LIMIT @limit OFFSET @offset`,
    { status: q.status ?? null, ext: q.externalId ?? null, limit: q.pageSize, offset: (q.page - 1) * q.pageSize },
  );
  res.json({ data: rows });
});

adminRouter.post('/integration/held/:id/:action', requirePermission('integration.manage'), async (req: AuthedRequest, res) => {
  const action = z.enum(['apply', 'discard']).parse(req.params.action);
  const hid = id(req.params.id);
  const r = await getDb().tx(async (t) => {
    const out = await resolveHeldSnapshot(t, hid, action, req.staff!.id);
    if (!out) throw notFound();
    if (out.already) throw conflict(`Already ${out.already}`, 'ALREADY_RESOLVED');
    await audit(t, actorOf(req), `SYNC.SNAPSHOT_${action.toUpperCase()}`, 'held_snapshot', hid, { archived: out.archived });
    return out;
  });
  res.json({ data: r });
});

// ---- Users and audit ---------------------------------------------------------------------------

adminRouter.get('/users', requirePermission('users.manage'), async (_req, res) => {
  res.json({
    data: await getDb().all(
      `SELECT id, email::text AS email, full_name, role, is_active, must_change_password, last_login_at, created_at,
              totp_enabled_at IS NOT NULL AS two_factor FROM users ORDER BY id`,
    ),
  });
});

/** For a lost phone and lost recovery codes: two-step sign-in off, every session of that user ends. */
adminRouter.post('/users/:id/reset-two-factor', requirePermission('users.manage'), async (req: AuthedRequest, res) => {
  const uid = id(req.params.id);
  if (uid === req.staff!.id) throw badRequest('Turn your own off in your account, with your password');
  await getDb().tx(async (t) => {
    const u = await t.get<{ role: string }>('SELECT role FROM users WHERE id = ? FOR UPDATE', uid);
    if (!u) throw notFound('User not found');
    if (u.role === 'SUPER_ADMIN' && req.staff!.role !== 'SUPER_ADMIN') throw badRequest('Only a super administrator can change this user');
    await t.run(
      `UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]',
              token_version = token_version + 1, updated_at = now() WHERE id = ?`,
      uid,
    );
    await audit(t, actorOf(req), 'USER.TWO_FACTOR_RESET', 'user', uid);
  });
  res.json({ data: { ok: true } });
});

adminRouter.post('/users', requirePermission('users.manage'), async (req: AuthedRequest, res) => {
  const body = z
    .object({ email: z.email().max(200), fullName: z.string().trim().min(1).max(200), role: z.enum(ROLES), password: passwordSchema })
    .strict()
    .parse(req.body);
  // Only a super administrator creates another one.
  if (body.role === 'SUPER_ADMIN' && req.staff!.role !== 'SUPER_ADMIN') throw badRequest('Only a super administrator can create one');
  const hash = await bcrypt.hash(body.password, 12);
  const created = await getDb().tx(async (t) => {
    const uid = await t.value<number>(
      'INSERT INTO users (email, full_name, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, true) RETURNING id',
      body.email,
      body.fullName,
      body.role,
      hash,
    );
    await audit(t, actorOf(req), 'USER.CREATE', 'user', uid, { email: body.email, role: body.role });
    return uid;
  });
  res.status(201).json({ data: { id: created, email: body.email, role: body.role, mustChangePassword: true } });
});

adminRouter.patch('/users/:id', requirePermission('users.manage'), async (req: AuthedRequest, res) => {
  const uid = id(req.params.id);
  const body = z.object({ role: z.enum(ROLES), isActive: z.boolean(), fullName: z.string().trim().min(1).max(200) }).partial().strict().parse(req.body);
  if (uid === req.staff!.id && (body.isActive === false || (body.role && body.role !== req.staff!.role))) throw badRequest('You cannot lock yourself out');
  await getDb().tx(async (t) => {
    const u = await t.get<{ role: string }>('SELECT role FROM users WHERE id = ? FOR UPDATE', uid);
    if (!u) throw notFound('User not found');
    if ((u.role === 'SUPER_ADMIN' || body.role === 'SUPER_ADMIN') && req.staff!.role !== 'SUPER_ADMIN') throw badRequest('Only a super administrator can change this user');
    if (body.role) await t.run('UPDATE users SET role = ?, token_version = token_version + 1 WHERE id = ?', body.role, uid);
    if (body.isActive !== undefined) await t.run('UPDATE users SET is_active = ?, token_version = token_version + 1 WHERE id = ?', body.isActive, uid);
    if (body.fullName) await t.run('UPDATE users SET full_name = ? WHERE id = ?', body.fullName, uid);
    await audit(t, actorOf(req), 'USER.UPDATE', 'user', uid, body);
  });
  res.json({ data: { ok: true } });
});

adminRouter.get('/audit', requirePermission('audit.view'), async (req, res) => {
  const q = page.parse(req.query);
  res.json({
    data: await getDb().all(
      `SELECT a.id, a.action, a.entity_type, a.entity_id, a.details, a.ip, a.created_at, u.email::text AS user_email
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      q.pageSize,
      (q.page - 1) * q.pageSize,
    ),
  });
});

/**
 * Catalog queries. Two views of a product:
 *  - public (store API): published, warehouse-active, priced products only; never the purchase
 *    price, the supplier, stock values or anything unpublished;
 *  - admin: everything, with the purchase price only for roles allowed to see it.
 *
 * Availability = physical - reserved - stock buffer, never below 0. A product with sizes
 * (variants) is available through its sizes only: its own stock row is not added, so nothing is
 * counted twice.
 */
import type { Sql } from '../db/sql.js';
import type { Settings } from './settings.js';

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const AVAILABLE = `CASE WHEN var.n > 0 THEN var.available ELSE GREATEST(0, i.physical - i.reserved - @buffer) END`;
const PRICE = `COALESCE(p.price_override, p.wh_selling_price)`;

const FROM = `
  FROM products p
  JOIN inventory i ON i.product_id = p.id
  LEFT JOIN brands b ON b.id = p.brand_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS n, COALESCE(SUM(GREATEST(0, vi.physical - vi.reserved - @buffer)), 0) AS available
      FROM products v JOIN inventory vi ON vi.product_id = v.id
     WHERE v.parent_id = p.id AND v.wh_status = 'ACTIVE' AND v.status <> 'ARCHIVED'
  ) var ON true`;

/** Conditions for a product to be on the public site at all. */
const PUBLIC_WHERE = `p.parent_id IS NULL AND p.status = 'PUBLISHED' AND p.wh_status = 'ACTIVE' AND ${PRICE} > 0`;

export interface PublicQuery {
  q?: string;
  category?: string;
  brand?: string;
  minPrice?: string;
  maxPrice?: string;
  available?: boolean;
  /** Only products with a sale price. */
  onSale?: boolean;
  sort?: 'relevance' | 'price_asc' | 'price_desc' | 'newest';
  page: number;
  pageSize: number;
}

function searchClause(q: string | undefined, params: Record<string, unknown>) {
  if (!q?.trim()) return { where: '', rank: '0' };
  params.q = likeEscape(q.trim());
  params.qExact = q.trim();
  return {
    // sku_key and title_key are stored (migration 11): folding them for every row was most of a search's time.
    where: ` AND (p.search_text LIKE '%' || shop_norm(@q) || '%' OR p.sku_key = shop_compact(@qExact) OR p.barcode = @qExact)`,
    rank: `(CASE WHEN p.sku_key = shop_compact(@qExact) OR p.barcode = @qExact THEN 3
                 WHEN p.title_key LIKE shop_norm(@q) || '%' THEN 2 ELSE 1 END)`,
  };
}

/** Without stock: enough to filter and sort when availability is not part of the question. */
const FROM_LIGHT = `
  FROM products p
  LEFT JOIN brands b ON b.id = p.brand_id`;

export async function listPublic(t: Sql, settings: Settings, query: PublicQuery) {
  const params: Record<string, unknown> = { buffer: settings.stockBuffer, limit: query.pageSize, offset: (query.page - 1) * query.pageSize };
  const s = searchClause(query.q, params);
  let where = `${PUBLIC_WHERE}${s.where}`;
  // Availability (sizes included) is computed only when a filter needs it; otherwise only for
  // the products of the page, after sorting and cutting (a common word can match thousands).
  const needsStock = settings.outOfStock === 'hide' || Boolean(query.available);
  if (needsStock) where += ` AND ${AVAILABLE} > 0`;
  if (query.category) {
    params.category = query.category;
    // The category or any of its subcategories.
    where += ` AND p.category_id IN (WITH RECURSIVE t AS (SELECT id FROM categories WHERE slug = @category
                 UNION ALL SELECT c2.id FROM categories c2 JOIN t ON c2.parent_id = t.id) SELECT id FROM t)`;
  }
  if (query.brand) {
    params.brand = query.brand;
    where += ' AND b.slug = @brand';
  }
  if (query.onSale) where += ` AND p.discount_price < ${PRICE}`;
  if (query.minPrice) {
    params.minPrice = query.minPrice;
    where += ` AND COALESCE(p.discount_price, ${PRICE}) >= @minPrice::numeric`;
  }
  if (query.maxPrice) {
    params.maxPrice = query.maxPrice;
    where += ` AND COALESCE(p.discount_price, ${PRICE}) <= @maxPrice::numeric`;
  }
  const order =
    query.sort === 'price_asc'
      ? `COALESCE(p.discount_price, ${PRICE}) ASC, p.id`
      : query.sort === 'price_desc'
        ? `COALESCE(p.discount_price, ${PRICE}) DESC, p.id`
        : query.sort === 'newest'
          ? 'p.created_at DESC, p.id DESC'
          : // Relevance first only when searching: a bare constant in ORDER BY would be read as a column number.
            `${query.q ? `${s.rank} DESC, ` : ''}COALESCE(p.title, p.wh_name), p.id`;
  const from = needsStock ? FROM : FROM_LIGHT;
  const rows = await t.all(
    `WITH page AS (
       SELECT p.id, ROW_NUMBER() OVER (ORDER BY ${order}) AS pos ${from} WHERE ${where} ORDER BY ${order} LIMIT @limit OFFSET @offset
     )
     SELECT p.id, p.slug::text AS slug, COALESCE(p.title, p.wh_name) AS title, p.short_description, p.sku::text AS sku,
            b.name::text AS brand, b.slug::text AS brand_slug, c.name AS category, c.slug::text AS category_slug,
            ${PRICE}::text AS price, (CASE WHEN p.discount_price < ${PRICE} THEN p.discount_price END)::text AS sale_price, p.currency,
            ${AVAILABLE}::text AS available, var.n AS variants,
            (SELECT im.id FROM product_images im WHERE im.product_id = p.id ORDER BY im.is_main DESC, im.sort, im.id LIMIT 1) AS image_id,
            (SELECT im.id FROM product_images im WHERE im.product_id = p.id ORDER BY im.is_main DESC, im.sort, im.id OFFSET 1 LIMIT 1) AS hover_image_id
       FROM page JOIN products p ON p.id = page.id
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS n, COALESCE(SUM(GREATEST(0, vi.physical - vi.reserved - @buffer)), 0) AS available
           FROM products v JOIN inventory vi ON vi.product_id = v.id
          WHERE v.parent_id = p.id AND v.wh_status = 'ACTIVE' AND v.status <> 'ARCHIVED'
       ) var ON true
      ORDER BY page.pos`,
    params as never,
  );
  const total = (await t.value<number>(`SELECT COUNT(*) ${from} WHERE ${where}`, params as never)) ?? 0;
  return { items: rows.map(toPublic), total, page: query.page, pageSize: query.pageSize };
}

function toPublic(r: Record<string, unknown>) {
  const available = Number(r.available);
  return {
    productId: r.id,
    slug: r.slug,
    title: r.title,
    shortDescription: r.short_description ?? null,
    sku: r.sku,
    brand: r.brand ? { name: r.brand, slug: r.brand_slug } : null,
    category: r.category ? { name: r.category, slug: r.category_slug } : null,
    price: r.price,
    salePrice: r.sale_price ?? null,
    currency: r.currency,
    available,
    inStock: available > 0,
    hasVariants: Number(r.variants) > 0,
    image: r.image_id ? `/media/${String(r.image_id)}` : null,
    /** The second photo, shown when the pointer is over the card. */
    hoverImage: r.hover_image_id ? `/media/${String(r.hover_image_id)}` : null,
  };
}

/**
 * The categories with what the storefront shows of them: how many products are on the site in
 * each (subcategories included) and a picture (the newest such product's photo).
 */
export async function publicCategories(t: Sql) {
  const rows = await t.all<{ id: number; name: string; slug: string; parent_id: number | null; sort: number; products: number; image_id: number | null }>(
    `WITH RECURSIVE tree AS (
       SELECT id AS root, id FROM categories
       UNION ALL
       SELECT tree.root, c.id FROM categories c JOIN tree ON c.parent_id = tree.id
     ),
     shown AS (
       SELECT tree.root, p.id, p.created_at FROM tree JOIN products p ON p.category_id = tree.id WHERE ${PUBLIC_WHERE}
     )
     SELECT c.id, c.name, c.slug::text AS slug, c.parent_id, c.sort,
            (SELECT COUNT(*)::int FROM shown WHERE shown.root = c.id) AS products,
            (SELECT im.id FROM shown JOIN product_images im ON im.product_id = shown.id
              WHERE shown.root = c.id ORDER BY shown.created_at DESC, shown.id DESC, im.is_main DESC, im.sort, im.id LIMIT 1) AS image_id
       FROM categories c
      ORDER BY c.sort, c.name`,
  );
  return rows.map((r) => ({ ...r, image: r.image_id ? `/media/${r.image_id}` : null, image_id: undefined }));
}

export async function getPublic(t: Sql, settings: Settings, slug: string) {
  const params = { buffer: settings.stockBuffer, slug };
  const r = await t.get(
    `SELECT p.id, p.slug::text AS slug, COALESCE(p.title, p.wh_name) AS title, p.short_description, p.description, p.wh_description,
            p.seo_title, p.seo_description, p.sku::text AS sku, p.barcode,
            b.name::text AS brand, b.slug::text AS brand_slug, c.name AS category, c.slug::text AS category_slug,
            ${PRICE}::text AS price, (CASE WHEN p.discount_price < ${PRICE} THEN p.discount_price END)::text AS sale_price, p.currency,
            ${AVAILABLE}::text AS available, var.n AS variants, NULL AS image_id
       ${FROM}
      WHERE ${PUBLIC_WHERE} AND p.slug = @slug`,
    params as never,
  );
  if (!r) return null;
  if (settings.outOfStock === 'hide' && Number(r.available) <= 0) return null;
  const variants = await t.all<{ id: number; sku: string; size: string | null; available: string; price: string | null }>(
    `SELECT v.id, v.sku::text AS sku, v.wh_size AS size, GREATEST(0, vi.physical - vi.reserved - @buffer)::text AS available,
            COALESCE(v.price_override, v.wh_selling_price, ${PRICE})::text AS price
       FROM products v JOIN inventory vi ON vi.product_id = v.id, products p
      WHERE p.id = @id AND v.parent_id = p.id AND v.wh_status = 'ACTIVE' AND v.status <> 'ARCHIVED'
      ORDER BY v.id`,
    { buffer: settings.stockBuffer, id: r.id } as never,
  );
  const images = await t.all<{ id: number; alt: string | null }>('SELECT id, alt FROM product_images WHERE product_id = ? ORDER BY is_main DESC, sort, id', r.id);
  return {
    ...toPublic(r),
    // The shop's own text first; the warehouse (supplier) description when there is none.
    description: r.description ?? r.wh_description ?? null,
    barcode: r.barcode ?? null,
    seo: { title: r.seo_title ?? r.title, description: r.seo_description ?? r.short_description ?? null },
    images: images.map((i) => ({ url: `/media/${i.id}`, alt: i.alt ?? r.title })),
    variants: variants.map((v) => ({ productId: v.id, sku: v.sku, size: v.size, price: v.price, available: Number(v.available), inStock: Number(v.available) > 0 })),
  };
}

// ---- Admin ----------------------------------------------------------------------------------

export interface AdminQuery {
  q?: string;
  status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  stock?: 'out' | 'in';
  review?: boolean;
  page: number;
  pageSize: number;
  sort?: 'updated' | 'sku' | 'title' | 'stock';
}

/** Why a product cannot be published, or should be looked at before. */
const REVIEW = `ARRAY_REMOVE(ARRAY[
    CASE WHEN COALESCE(${PRICE}, 0) <= 0 THEN 'NO_PRICE' END,
    CASE WHEN NOT EXISTS (SELECT 1 FROM product_images im WHERE im.product_id = p.id) THEN 'NO_IMAGE' END,
    CASE WHEN p.category_id IS NULL THEN 'NO_CATEGORY' END,
    CASE WHEN p.title IS NULL THEN 'WAREHOUSE_NAME_ONLY' END,
    CASE WHEN p.wh_status <> 'ACTIVE' THEN 'WAREHOUSE_' || p.wh_status END
  ], NULL)`;

export async function listAdmin(t: Sql, settings: Settings, query: AdminQuery, showPurchase: boolean) {
  const params: Record<string, unknown> = { buffer: settings.stockBuffer, limit: query.pageSize, offset: (query.page - 1) * query.pageSize };
  const s = searchClause(query.q, params);
  let where = `true${s.where}`;
  if (query.status) {
    params.status = query.status;
    where += ' AND p.status = @status';
  }
  if (query.stock === 'out') where += ` AND ${AVAILABLE} <= 0`;
  if (query.stock === 'in') where += ` AND ${AVAILABLE} > 0`;
  if (query.review) where += ` AND p.status = 'DRAFT' AND cardinality(${REVIEW}) > 0`;
  const order =
    query.sort === 'sku' ? 'p.sku, p.id' : query.sort === 'title' ? 'COALESCE(p.title, p.wh_name), p.id' : query.sort === 'stock' ? `${AVAILABLE}, p.id` : 'p.updated_at DESC, p.id DESC';
  const rows = await t.all(
    `SELECT ${adminColumns(showPurchase)} ${FROM} WHERE ${where} ORDER BY ${query.q && !query.sort ? `${s.rank} DESC, ` : ''}${order} LIMIT @limit OFFSET @offset`,
    params as never,
  );
  const total = (await t.value<number>(`SELECT COUNT(*) ${FROM} WHERE ${where}`, params as never)) ?? 0;
  return { items: rows.map((r) => toAdmin(r, showPurchase)), total, page: query.page, pageSize: query.pageSize };
}

const adminColumns = (showPurchase: boolean) => `
  p.id, p.external_id, p.parent_id, p.sku::text AS sku, p.barcode, p.wh_name, p.wh_description, p.wh_category, p.wh_supplier, p.wh_unit, p.wh_size, p.wh_status,
  ${showPurchase ? 'p.purchase_price::text' : 'NULL'} AS purchase_price, p.wh_selling_price::text AS wh_selling_price,
  p.price_override::text AS price_override, p.discount_price::text AS discount_price, ${PRICE}::text AS price, p.currency, p.tax_class,
  p.title, p.slug::text AS slug, p.short_description, p.description, p.seo_title, p.seo_description,
  p.brand_id, b.name::text AS brand, p.category_id, c.name AS category,
  p.status, p.archived_at, p.archived_by_warehouse, p.source_version::text AS source_version, p.last_synced_at, p.created_at, p.updated_at,
  i.physical::text AS physical, i.reserved::text AS reserved, ${AVAILABLE}::text AS available, var.n AS variants,
  (SELECT COUNT(*)::int FROM product_images im WHERE im.product_id = p.id) AS images, ${REVIEW} AS review`;

function toAdmin(r: Record<string, unknown>, showPurchase: boolean) {
  const out: Record<string, unknown> = {
    id: r.id,
    externalId: r.external_id,
    parentId: r.parent_id,
    warehouse: {
      sku: r.sku,
      barcode: r.barcode,
      name: r.wh_name,
      description: r.wh_description,
      category: r.wh_category,
      supplier: r.wh_supplier,
      unit: r.wh_unit,
      size: r.wh_size,
      status: r.wh_status,
      sellingPrice: r.wh_selling_price,
      sourceVersion: r.source_version,
      lastSyncedAt: r.last_synced_at,
    },
    sku: r.sku,
    title: r.title,
    displayTitle: r.title ?? r.wh_name,
    slug: r.slug,
    shortDescription: r.short_description,
    description: r.description,
    seoTitle: r.seo_title,
    seoDescription: r.seo_description,
    brandId: r.brand_id,
    brand: r.brand,
    categoryId: r.category_id,
    category: r.category,
    price: r.price,
    priceOverride: r.price_override,
    discountPrice: r.discount_price,
    currency: r.currency,
    taxClass: r.tax_class,
    status: r.status,
    archivedAt: r.archived_at,
    archivedByWarehouse: r.archived_by_warehouse,
    stock: { physical: Number(r.physical), reserved: Number(r.reserved), available: Number(r.available) },
    variants: Number(r.variants),
    images: r.images,
    review: r.review,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
  if (showPurchase) out.purchasePrice = r.purchase_price;
  return out;
}

export async function getAdmin(t: Sql, settings: Settings, id: number, showPurchase: boolean) {
  const r = await t.get(`SELECT ${adminColumns(showPurchase)} ${FROM} WHERE p.id = @id`, { buffer: settings.stockBuffer, id } as never);
  return r ? toAdmin(r, showPurchase) : null;
}

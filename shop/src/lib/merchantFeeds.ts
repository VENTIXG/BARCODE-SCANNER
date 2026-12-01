/**
 * Product feeds for price-comparison sites, built from what the public store shows:
 *  - Skroutz XML (developer.skroutz.gr/feedspec, read 2026-12-01): <mywebstore>, prices with
 *    VAT, the full category path, sizes as <variations>, no HTML anywhere;
 *  - Google Merchant Center (RSS 2.0 with the g: namespace, "Product data specification"):
 *    prices with VAT (as everywhere outside the US and Canada), sizes as separate items of one
 *    item group.
 *
 * Only published, warehouse-active, priced products, as on the store. Skroutz gets only what
 * can be ordered now (in stock); Google also gets out-of-stock products, marked so, when the
 * store shows them. Never purchase prices, suppliers or anything unpublished.
 *
 * Built on request and kept for a few minutes, gzip-compressed (Skroutz asks for compression
 * above 10 MB and SkroutzBot accepts gzip).
 */
import zlib from 'node:zlib';
import type { Sql } from '../db/sql.js';
import type { Settings } from './settings.js';

/** Skroutz's four availability values (Greek page of the specification). */
export const SKROUTZ_AVAILABILITY = [
  'Άμεσα διαθέσιμο',
  'Διαθέσιμο από 1 έως 3 ημέρες',
  'Διαθέσιμο από 4 έως 6 ημέρες',
  'Διαθέσιμο από 7 έως 12 ημέρες',
] as const;
export type SkroutzAvailability = (typeof SKROUTZ_AVAILABILITY)[number];

export type FeedKind = 'skroutz' | 'google';

interface Row {
  id: number;
  slug: string;
  title: string;
  description: string | null;
  sku: string;
  barcode: string | null;
  brand: string | null;
  category_id: number | null;
  price: string;
  sale_price: string | null;
  vat: string;
  own_available: number;
}
interface VariantRow {
  id: number;
  parent_id: number;
  sku: string;
  barcode: string | null;
  size: string | null;
  price: string;
  /** The size's own sale price, or the product's (as at checkout). */
  discount_price: string | null;
  available: number;
}

/** Characters XML 1.0 does not allow are dropped; the rest is escaped. */
export function xmlText(v: unknown): string {
  return String(v ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

/**
 * Plain text: no HTML (Skroutz refuses it), entities decoded in one pass (so "&amp;lt;" stays
 * the text "&lt;"), whitespace collapsed, cut at a word. The result is escaped again for XML.
 */
export function plainText(v: string | null | undefined, max: number): string {
  const text = String(v ?? '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (m, e: string) => ENTITIES[e.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40)).trimEnd()}…`;
}

/** A valid GTIN (EAN-8, UPC-12, EAN-13, GTIN-14) by its check digit, or null. */
export function validGtin(code: string | null | undefined, maxLength = 14): string | null {
  const s = String(code ?? '').trim();
  if (!/^\d+$/.test(s) || ![8, 12, 13, 14].includes(s.length) || s.length > maxLength || /^0+$/.test(s)) return null;
  const digits = [...s].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check ? s : null;
}

/** Price with VAT, two decimals with a dot: the stored price when it includes VAT, else net + VAT. */
export function grossPrice(price: string, vatRate: string, pricesIncludeTax: boolean): string {
  const cents = Math.round(Number(price) * 100);
  const gross = pricesIncludeTax ? cents : Math.round((cents * (100 + Number(vatRate))) / 100);
  return (gross / 100).toFixed(2);
}

interface Item {
  row: Row;
  link: string;
  images: string[];
  category: string;
  available: number;
  variants: VariantRow[];
}

/** Everything the store shows, with images, category paths and sizes. */
async function collect(t: Sql, settings: Settings, base: string): Promise<Item[]> {
  const buffer = settings.stockBuffer;
  const rows = await t.all<Row>(
    `SELECT p.id, p.slug::text AS slug, COALESCE(p.title, p.wh_name) AS title,
            COALESCE(p.description, p.short_description, p.wh_description) AS description,
            p.sku::text AS sku, p.barcode, b.name::text AS brand, p.category_id,
            COALESCE(p.price_override, p.wh_selling_price)::text AS price,
            (CASE WHEN p.discount_price < COALESCE(p.price_override, p.wh_selling_price) THEN p.discount_price END)::text AS sale_price,
            COALESCE(tr.rate, 24)::text AS vat,
            GREATEST(0, i.physical - i.reserved - ?)::float8 AS own_available
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN tax_rates tr ON tr.tax_class = p.tax_class
      WHERE p.parent_id IS NULL AND p.status = 'PUBLISHED' AND p.wh_status = 'ACTIVE'
        AND COALESCE(p.price_override, p.wh_selling_price) > 0
      ORDER BY p.id`,
    buffer,
  );
  const variants = await t.all<VariantRow>(
    `SELECT v.id, v.parent_id, v.sku::text AS sku, v.barcode, v.wh_size AS size,
            COALESCE(v.price_override, v.wh_selling_price, p.price_override, p.wh_selling_price)::text AS price,
            COALESCE(v.discount_price, p.discount_price)::text AS discount_price,
            GREATEST(0, i.physical - i.reserved - ?)::float8 AS available
       FROM products v
       JOIN inventory i ON i.product_id = v.id
       JOIN products p ON p.id = v.parent_id
      WHERE v.wh_status = 'ACTIVE' AND v.status <> 'ARCHIVED' AND p.status = 'PUBLISHED'
      ORDER BY v.parent_id, v.id`,
    buffer,
  );
  const images = await t.all<{ id: number; product_id: number }>(
    `SELECT im.id, im.product_id FROM product_images im JOIN products p ON p.id = im.product_id
      WHERE p.parent_id IS NULL AND p.status = 'PUBLISHED' ORDER BY im.product_id, im.is_main DESC, im.sort, im.id`,
  );
  const categories = await t.all<{ id: number; parent_id: number | null; name: string }>('SELECT id, parent_id, name FROM categories');

  const byId = new Map(categories.map((c) => [c.id, c]));
  const paths = new Map<number, string>();
  const pathOf = (id: number | null): string => {
    if (id == null) return '';
    const known = paths.get(id);
    if (known !== undefined) return known;
    const names: string[] = [];
    const seen = new Set<number>();
    for (let c = byId.get(id); c && !seen.has(c.id); c = c.parent_id == null ? undefined : byId.get(c.parent_id)) {
      seen.add(c.id);
      names.unshift(c.name.trim());
    }
    const path = names.join(' > ');
    paths.set(id, path);
    return path;
  };
  const imagesOf = new Map<number, string[]>();
  for (const im of images) {
    const list = imagesOf.get(im.product_id) ?? [];
    list.push(`${base}/media/${im.id}`);
    imagesOf.set(im.product_id, list);
  }
  const variantsOf = new Map<number, VariantRow[]>();
  for (const v of variants) {
    const list = variantsOf.get(v.parent_id) ?? [];
    list.push(v);
    variantsOf.set(v.parent_id, list);
  }
  return rows.map((row) => {
    const vs = variantsOf.get(row.id) ?? [];
    // A product with sizes is available through its sizes only (as on the store).
    const available = vs.length ? vs.reduce((s, v) => s + Math.floor(Number(v.available)), 0) : Math.floor(Number(row.own_available));
    return {
      row,
      link: `${base}/p/${encodeURIComponent(row.slug)}`,
      images: imagesOf.get(row.id) ?? [],
      category: pathOf(row.category_id),
      available,
      variants: vs,
    };
  });
}

const stamp = (d: Date) => {
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
};

/** What a customer pays: the sale price while it is lower than the price (as at checkout). */
const pays = (price: string, sale: string | null | undefined) => (sale != null && Number(sale) < Number(price) ? sale : price);

export function skroutzXml(items: Item[], settings: Settings, availability: SkroutzAvailability, now = new Date()): { xml: string; count: number } {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<mywebstore>', `  <created_at>${stamp(now)}</created_at>`, '  <products>'];
  let count = 0;
  const el = (name: string, value: unknown, indent = '      ') => `${indent}<${name}>${xmlText(value)}</${name}>`;
  for (const it of items) {
    if (it.available <= 0) continue; // cannot be ordered now
    const r = it.row;
    const sizes = it.variants.filter((v) => Math.floor(Number(v.available)) > 0 && v.size?.trim());
    if (it.variants.length && !sizes.length) continue;
    count++;
    out.push('    <product>');
    out.push(el('id', r.id));
    out.push(el('name', plainText(r.title, 300)));
    out.push(el('link', it.link));
    out.push(el('image', it.images[0] ?? ''));
    for (const img of it.images.slice(1, 15)) out.push(el('additionalimage', img));
    out.push(el('category', it.category.slice(0, 250)));
    out.push(el('price_with_vat', grossPrice(pays(r.price, r.sale_price), r.vat, settings.pricesIncludeTax)));
    out.push(el('vat', Number(r.vat).toFixed(2)));
    out.push(el('availability', availability));
    out.push(el('manufacturer', plainText(r.brand, 100)));
    out.push(el('mpn', plainText(r.sku, 80)));
    // An integer in Skroutz's schema: left out (not empty) when there is no valid EAN.
    const ean = validGtin(r.barcode, 13);
    if (ean) out.push(el('ean', ean));
    if (sizes.length) out.push(el('size', plainText(sizes.map((v) => v.size!.trim()).join(','), 500)));
    out.push(el('description', plainText(r.description ?? r.title, 10_000)));
    out.push(el('quantity', Math.min(it.available, 10_000_000)));
    if (sizes.length) {
      out.push('      <variations>');
      for (const v of sizes) {
        out.push('        <variation>');
        const i = '          ';
        out.push(el('variationid', `${r.id}.${v.id}`, i));
        out.push(el('link', it.link, i));
        out.push(el('availability', availability, i));
        out.push(el('manufacturersku', plainText(v.sku, 80), i));
        const vEan = validGtin(v.barcode, 13);
        if (vEan) out.push(el('ean', vEan, i));
        out.push(el('price_with_vat', grossPrice(pays(v.price, v.discount_price), r.vat, settings.pricesIncludeTax), i));
        out.push(el('size', plainText(v.size, 64), i));
        out.push(el('quantity', Math.min(Math.floor(Number(v.available)), 10_000_000), i));
        out.push('        </variation>');
      }
      out.push('      </variations>');
    }
    out.push('    </product>');
  }
  out.push('  </products>', '</mywebstore>', '');
  return { xml: out.join('\n'), count };
}

export function googleXml(items: Item[], settings: Settings, base: string): { xml: string; count: number } {
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    '  <channel>',
    `    <title>${xmlText(settings.storeName)}</title>`,
    `    <link>${xmlText(`${base}/`)}</link>`,
    `    <description>${xmlText(settings.storeName)}</description>`,
  ];
  let count = 0;
  const el = (name: string, value: unknown) => `      <g:${name}>${xmlText(value)}</g:${name}>`;
  const item = (o: { id: string; title: string; r: Row; it: Item; price: string; sale: string | null; available: number; gtin: string | null; size?: string; group?: number }) => {
    const r = o.r;
    out.push('    <item>');
    out.push(el('id', o.id));
    out.push(el('title', plainText(o.title, 150)));
    out.push(el('description', plainText(r.description ?? r.title, 5000)));
    out.push(el('link', o.it.link));
    if (o.it.images[0]) out.push(el('image_link', o.it.images[0]));
    for (const img of o.it.images.slice(1, 11)) out.push(el('additional_image_link', img));
    out.push(el('availability', o.available > 0 ? 'in_stock' : 'out_of_stock'));
    out.push(el('price', `${grossPrice(o.price, r.vat, settings.pricesIncludeTax)} EUR`));
    if (o.sale != null && Number(o.sale) < Number(o.price)) out.push(el('sale_price', `${grossPrice(o.sale, r.vat, settings.pricesIncludeTax)} EUR`));
    out.push(el('condition', 'new'));
    if (r.brand) out.push(el('brand', plainText(r.brand, 70)));
    if (o.gtin) out.push(el('gtin', o.gtin));
    if (r.brand) out.push(el('mpn', plainText(r.sku, 70)));
    // Without a GTIN and a brand Google cannot identify the product: say so instead of guessing.
    if (!o.gtin && !r.brand) out.push(el('identifier_exists', 'no'));
    if (o.it.category) out.push(el('product_type', o.it.category.slice(0, 750)));
    if (o.group != null) out.push(el('item_group_id', o.group));
    if (o.size) out.push(el('size', plainText(o.size, 100)));
    out.push('    </item>');
    count++;
  };
  for (const it of items) {
    const r = it.row;
    if (it.variants.length) {
      for (const v of it.variants) {
        const available = Math.floor(Number(v.available));
        if (available <= 0 && settings.outOfStock === 'hide') continue;
        const size = v.size?.trim() || undefined;
        item({ id: String(v.id), title: size ? `${r.title} - ${size}` : r.title, r, it, price: v.price, sale: v.discount_price, available, gtin: validGtin(v.barcode), size, group: r.id });
      }
    } else {
      if (it.available <= 0 && settings.outOfStock === 'hide') continue;
      item({ id: String(r.id), title: r.title, r, it, price: r.price, sale: r.sale_price, available: it.available, gtin: validGtin(r.barcode) });
    }
  }
  out.push('  </channel>', '</rss>', '');
  return { xml: out.join('\n'), count };
}

// ---- What is missing, for the admin -------------------------------------------------------------

export interface FeedReport {
  products: number;
  included: { skroutz: number; google: number };
  outOfStock: number;
  missing: { image: number; brand: number; barcode: number; category: number; description: number };
  /** Up to 20 products with something missing, to fix first. */
  examples: { id: number; title: string; missing: string[] }[];
}

export async function feedReport(t: Sql, settings: Settings, base: string): Promise<FeedReport> {
  const items = await collect(t, settings, base);
  const missing = { image: 0, brand: 0, barcode: 0, category: 0, description: 0 };
  const examples: FeedReport['examples'] = [];
  let outOfStock = 0;
  for (const it of items) {
    if (it.available <= 0) outOfStock++;
    const m: string[] = [];
    if (!it.images.length) m.push('image');
    if (!it.row.brand) m.push('brand');
    if (!validGtin(it.row.barcode, 13) && !it.variants.some((v) => validGtin(v.barcode, 13))) m.push('barcode');
    if (!it.category) m.push('category');
    if (!plainText(it.row.description, 10).length) m.push('description');
    for (const k of m) missing[k as keyof typeof missing]++;
    if (m.length && examples.length < 20) examples.push({ id: it.row.id, title: it.row.title, missing: m });
  }
  return {
    products: items.length,
    included: {
      skroutz: skroutzXml(items, settings, settings.merchantFeeds.skroutzAvailability).count,
      google: googleXml(items, settings, base).count,
    },
    outOfStock,
    missing,
    examples,
  };
}

// ---- Built on request, kept a few minutes ----------------------------------------------------

const TTL_MS = 10 * 60_000;
interface Cached {
  key: string;
  gzip: Buffer;
  etag: string;
  at: number;
}
const cache = new Map<FeedKind, Cached>();
const building = new Map<string, Promise<Cached>>();

/** Forget the built feeds (tests; a change of settings is picked up by the key anyway). */
export const clearFeedCache = () => cache.clear();

export async function buildFeed(t: Sql, kind: FeedKind, settings: Settings, base: string): Promise<Cached> {
  const key = `${kind}|${base}|${JSON.stringify(settings.merchantFeeds)}|${settings.pricesIncludeTax}|${settings.outOfStock}|${settings.stockBuffer}|${settings.storeName}`;
  const hit = cache.get(kind);
  if (hit && hit.key === key && Date.now() - hit.at < TTL_MS) return hit;
  const pending = building.get(key);
  if (pending) return pending;
  const job = (async () => {
    const items = await collect(t, settings, base);
    const { xml } = kind === 'skroutz' ? skroutzXml(items, settings, settings.merchantFeeds.skroutzAvailability) : googleXml(items, settings, base);
    const gzip = zlib.gzipSync(Buffer.from(xml, 'utf8'), { level: 6 });
    const entry: Cached = { key, gzip, etag: `"${kind}-${Date.now().toString(36)}-${gzip.length}"`, at: Date.now() };
    cache.set(kind, entry);
    return entry;
  })();
  building.set(key, job);
  try {
    return await job;
  } finally {
    building.delete(key);
  }
}

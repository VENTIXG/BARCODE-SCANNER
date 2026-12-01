/**
 * Imports into the shop (Excel, CSV, XML files and feeds).
 *
 * The warehouse owns stock, codes and its prices, so an import here:
 *  - updates the SHOP's fields of products the warehouse already sent: title, descriptions,
 *    SEO, brand, category (and subcategory), images (by URL), shop price, offer price,
 *    publication. Empty cells keep what is there.
 *  - never changes stock or the warehouse's prices. Rows for products the warehouse does not
 *    have are kept as "staged" and exported as the warehouse's five-column Excel file
 *    (SKU | Barcode Number | Quantity | Purchase Price | Selling Price) to import there.
 *
 * Every import is previewed (what would change, row by row) before it is applied, and recorded
 * with its issues.
 */
import * as XLSX from 'xlsx';
import type { Sql } from '../db/sql.js';
import { badRequest } from './errors.js';
import { normDecimal, toCents } from './money.js';
import { uniqueSlug } from './slug.js';
import { flatten, itemPaths, parseXml, select, XmlError } from './xml.js';

export const FIELDS = [
  'sku', 'barcode', 'title', 'shortDescription', 'description', 'brand', 'category', 'subcategory', 'images',
  'priceOverride', 'discountPrice', 'seoTitle', 'seoDescription', 'publish', 'quantity', 'purchasePrice', 'sellingPrice',
] as const;
export type Field = (typeof FIELDS)[number];
export type Mapping = Partial<Record<Field, string>>;
/** Fields this import may write in the shop. */
export const SHOP_FIELDS: Field[] = ['title', 'shortDescription', 'description', 'brand', 'category', 'images', 'priceOverride', 'discountPrice', 'seoTitle', 'seoDescription', 'publish'];

export const norm = (s: string) =>
  s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/[^\p{L}\p{N}@/]+/gu, ' ').trim();

const SYNONYMS: Record<Field, string[]> = {
  sku: ['sku', 'code', 'item code', 'product code', 'κωδικος', 'κωδικος ειδους', 'κωδ', 'mpn', 'part number'],
  barcode: ['barcode', 'barcode number', 'ean', 'ean13', 'gtin', 'upc', 'γραμμωτος κωδικας'],
  title: ['title', 'website title', 'product name', 'name', 'τιτλος', 'ονομα', 'ονομασια', 'ονομα προιοντος'],
  shortDescription: ['short description', 'summary', 'συντομη περιγραφη'],
  description: ['description', 'full description', 'long description', 'περιγραφη', 'πληρης περιγραφη'],
  brand: ['brand', 'manufacturer', 'μαρκα', 'κατασκευαστης', 'εταιρεια'],
  category: ['category', 'κατηγορια', 'category name'],
  subcategory: ['subcategory', 'sub category', 'υποκατηγορια'],
  images: ['image', 'images', 'image url', 'image urls', 'photo', 'picture', 'εικονα', 'εικονες', 'φωτογραφια', 'φωτογραφιες', 'images/image', 'image/url'],
  priceOverride: ['website price', 'shop price', 'eshop price', 'e shop price', 'τιμη καταστηματος', 'τιμη eshop', 'τιμη e shop', 'τιμη ιστοσελιδας'],
  discountPrice: ['discount price', 'sale price', 'offer price', 'τιμη προσφορας', 'προσφορα'],
  seoTitle: ['seo title', 'meta title'],
  seoDescription: ['seo description', 'meta description'],
  publish: ['publish', 'published', 'visible', 'active', 'δημοσιευση', 'δημοσιευμενο', 'ενεργο', 'status'],
  quantity: ['quantity', 'qty', 'stock', 'ποσοτητα', 'αποθεμα', 'τεμαχια', 'availability quantity'],
  purchasePrice: ['purchase price', 'cost', 'cost price', 'buy price', 'τιμη αγορας', 'κοστος'],
  sellingPrice: ['selling price', 'price', 'retail price', 'τιμη πωλησης', 'τιμη', 'λιανικη', 'τιμη λιανικης'],
};

const NORMALIZED = Object.fromEntries(Object.entries(SYNONYMS).map(([k, list]) => [k, list.map(norm)])) as Record<Field, string[]>;

/** Columns recognised by their titles (Greek or English); the longest synonym wins, each field once. */
export function autoMap(headers: string[]): Mapping {
  const out: Mapping = {};
  const used = new Set<string>();
  for (const pass of [0, 1]) {
    for (const h of headers) {
      if (used.has(h)) continue;
      const n = norm(h.replace(/^@/, '').replace(/.*\//, pass === 0 ? '' : '')) || norm(h);
      let best: { f: Field; len: number } | null = null;
      for (const f of FIELDS) {
        if (out[f]) continue;
        for (const s of NORMALIZED[f]) {
          const hit = pass === 0 ? n === s || norm(h) === s : ` ${n} `.includes(` ${s} `);
          if (hit && (!best || s.length > best.len)) best = { f, len: s.length };
        }
      }
      if (best) {
        out[best.f] = h;
        used.add(h);
      }
    }
  }
  return out;
}

// ---- Reading files ---------------------------------------------------------------------------

export type Format = 'xlsx' | 'xls' | 'csv' | 'xml';
export interface Parsed {
  format: Format;
  headers: string[];
  rows: Record<string, string>[];
  rowNumbers: number[];
  itemPath?: string | null;
  itemPaths?: { path: string; count: number }[];
  warnings: string[];
}

export function detectFormat(buf: Buffer, name: string): Format {
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return 'xlsx';
  if (buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'xls';
  const head = buf.subarray(0, 200).toString('utf8').replace(/^﻿/, '').trimStart();
  if (head.startsWith('<')) return 'xml';
  if (/\.(csv|txt)$/i.test(name) || head.length) return 'csv';
  throw badRequest('Unknown file type: use .xlsx, .xls, .csv or .xml', 'BAD_FILE');
}

const cellText = (v: unknown): string => {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
};

export function parseFile(buf: Buffer, name: string, itemPath?: string | null): Parsed {
  const format = detectFormat(buf, name);
  const warnings: string[] = [];
  if (format === 'xml') {
    let root;
    try {
      root = parseXml(buf.toString('utf8'));
    } catch (e) {
      throw badRequest(`XML: ${(e as XmlError).message}`, 'BAD_XML');
    }
    const paths = itemPaths(root);
    const path = itemPath?.trim() || paths[0]?.path;
    if (!path) throw badRequest('XML: no repeated product elements found', 'BAD_XML');
    const items = select(root, path);
    const rows = items.map(flatten);
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return { format, headers, rows, rowNumbers: rows.map((_, i) => i + 1), itemPath: path, itemPaths: paths, warnings };
  }
  // Spreadsheets and CSV: SheetJS. CSV cells stay text (leading zeros of codes are kept).
  const wb =
    format === 'csv'
      ? XLSX.read(buf.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string', raw: true, dense: true })
      : XLSX.read(buf, { type: 'buffer', cellDates: true, dense: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw badRequest('The file has no sheets', 'BAD_FILE');
  const data = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: true, defval: null, blankrows: true });
  const filled = (r: unknown[]) => r.filter((c) => cellText(c) !== '').length;
  const titleIndex = data.findIndex((r) => filled(r) >= 2);
  if (titleIndex < 0) throw badRequest('No title row found (a row with at least two column titles)', 'BAD_FILE');
  const headers = (data[titleIndex] as unknown[]).map((h, i) => cellText(h) || `Column ${i + 1}`);
  const rows: Record<string, string>[] = [];
  const rowNumbers: number[] = [];
  let numericCodes = 0;
  data.forEach((r, i) => {
    if (i <= titleIndex || !filled(r)) return;
    rows.push(Object.fromEntries(headers.map((h, c) => [h, cellText(r[c])])));
    rowNumbers.push(i + 1);
    if (typeof r[headers.findIndex((h) => /barcode|ean/i.test(h))] === 'number') numericCodes++;
  });
  if (numericCodes) warnings.push(`${numericCodes} barcodes were number cells: leading zeros may have been lost (format the column as Text)`);
  return { format, headers, rows, rowNumbers, warnings };
}

// ---- Values ---------------------------------------------------------------------------------

/** "12,50", "12.50", "1.234,50", "€ 12,5" -> "12.50"; null when empty; undefined when not a number. */
export function amount(v: string | undefined): string | null | undefined {
  const s = (v ?? '').replace(/[€\s]/g, '');
  if (!s) return null;
  let t = s;
  if (s.includes(',') && s.includes('.')) t = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) t = s.replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,6})?$/.test(t)) return undefined;
  return t;
}

const YES = new Set(['1', 'yes', 'true', 'y', 'ναι', 'ν', 'active', 'published', 'ενεργο', 'δημοσιευμενο']);
const NO = new Set(['0', 'no', 'false', 'n', 'οχι', 'ο', 'inactive', 'draft', 'ανενεργο', 'προχειρο']);
export function yesNo(v: string | undefined): boolean | null | undefined {
  const n = norm(v ?? '');
  if (!n) return null;
  if (YES.has(n)) return true;
  if (NO.has(n)) return false;
  return undefined;
}

export const splitUrls = (v: string | undefined) =>
  (v ?? '')
    .split(/[\s|,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

const compact = (s: string) => norm(s).replace(/\s+/g, '');

// ---- Preview and apply ------------------------------------------------------------------------

export interface ImportOptions {
  /** Shop fields to write; default every mapped one. */
  fields?: Field[];
  createCategories?: boolean;
  createBrands?: boolean;
  /** 'add': new URLs are added; 'replace': imported images not in the file are removed (manual uploads stay). */
  images?: 'add' | 'replace' | 'skip';
}

export interface RowResult {
  row: number;
  sku: string;
  status: 'update' | 'unchanged' | 'new' | 'ambiguous' | 'invalid' | 'duplicate';
  productId?: number;
  title?: string;
  changes: { field: string; from: string | null; to: string | null }[];
  errors: string[];
  warnings: string[];
}

interface Current {
  id: number;
  sku: string;
  barcode: string | null;
  title: string | null;
  wh_name: string;
  short_description: string | null;
  description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  brand: string | null;
  category: string | null;
  price_override: string | null;
  discount_price: string | null;
  wh_selling_price: string | null;
  status: string;
  image_urls: string[] | null;
}

async function loadProducts(t: Sql) {
  const rows = await t.all<Current>(
    `SELECT p.id, p.sku::text AS sku, p.barcode, p.title, p.wh_name, p.short_description, p.description, p.seo_title, p.seo_description,
            b.name::text AS brand, c.name AS category, p.price_override::text AS price_override, p.discount_price::text AS discount_price,
            p.wh_selling_price::text AS wh_selling_price, p.status,
            (SELECT array_agg(source_url) FROM product_images im WHERE im.product_id = p.id AND im.source_url IS NOT NULL) AS image_urls
       FROM products p LEFT JOIN brands b ON b.id = p.brand_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.status <> 'ARCHIVED'`,
  );
  const bySku = new Map<string, Current>();
  const byBarcode = new Map<string, Current[]>();
  for (const r of rows) {
    bySku.set(compact(r.sku), r);
    if (r.barcode) byBarcode.set(compact(r.barcode), [...(byBarcode.get(compact(r.barcode)) ?? []), r]);
  }
  return { bySku, byBarcode };
}

interface Planned extends RowResult {
  values: Record<string, unknown>;
  stage?: { sku: string; barcode: string | null; name: string | null; quantity: string | null; purchasePrice: string | null; sellingPrice: string | null };
}

export async function plan(t: Sql, parsed: Pick<Parsed, 'rows' | 'rowNumbers'>, mapping: Mapping, options: ImportOptions = {}): Promise<Planned[]> {
  const fields = new Set((options.fields ?? SHOP_FIELDS).filter((f) => mapping[f]));
  const { bySku, byBarcode } = await loadProducts(t);
  const seen = new Set<string>();
  const get = (r: Record<string, string>, f: Field) => (mapping[f] ? (r[mapping[f]!] ?? '').trim() : '');
  return parsed.rows.map((r, i) => {
    const res: Planned = { row: parsed.rowNumbers[i], sku: get(r, 'sku'), status: 'unchanged', changes: [], errors: [], warnings: [], values: {} };
    const sku = get(r, 'sku');
    const barcode = get(r, 'barcode');
    if (!sku && !barcode) {
      res.status = 'invalid';
      res.errors.push('No SKU or barcode');
      return res;
    }
    const key = sku ? `s:${compact(sku)}` : `b:${compact(barcode)}`;
    if (seen.has(key)) {
      res.status = 'duplicate';
      res.errors.push('The same product appears earlier in the file; this row is skipped');
      return res;
    }
    seen.add(key);
    let p = sku ? bySku.get(compact(sku)) : undefined;
    if (!p && barcode) {
      const hits = byBarcode.get(compact(barcode)) ?? [];
      if (hits.length > 1) {
        res.status = 'ambiguous';
        res.errors.push(`Barcode ${barcode} belongs to ${hits.length} products (${hits.map((h) => h.sku).join(', ')}): add the SKU`);
        return res;
      }
      p = hits[0];
    }
    // Amounts
    const amounts: Record<string, string | null> = {};
    for (const f of ['priceOverride', 'discountPrice', 'quantity', 'purchasePrice', 'sellingPrice'] as const) {
      const a = amount(get(r, f));
      if (a === undefined) res.errors.push(`${f}: "${get(r, f)}" is not a number`);
      else amounts[f] = a;
    }
    const publish = yesNo(get(r, 'publish'));
    if (publish === undefined) res.warnings.push(`publish: "${get(r, 'publish')}" is not yes/no; ignored`);
    const urls = splitUrls(get(r, 'images'));
    const badUrls = urls.filter((u) => !/^https?:\/\/[^\s]+$/i.test(u));
    if (badUrls.length) res.warnings.push(`Image addresses skipped (not http/https): ${badUrls.slice(0, 3).join(', ')}`);
    if (res.errors.length) {
      res.status = 'invalid';
      return res;
    }
    if (!p) {
      res.status = 'new';
      res.title = get(r, 'title') || undefined;
      res.stage = {
        sku: sku || barcode,
        barcode: barcode || null,
        name: get(r, 'title') || null,
        quantity: amounts.quantity ?? null,
        purchasePrice: amounts.purchasePrice ?? null,
        sellingPrice: amounts.sellingPrice ?? null,
      };
      if (!amounts.sellingPrice) res.warnings.push('No selling price: the warehouse will need one before it can be sold');
      if (!amounts.quantity) res.warnings.push('No quantity');
      return res;
    }
    res.productId = p.id;
    res.title = p.title ?? p.wh_name;
    const change = (field: string, from: string | null, to: string | null, value: unknown = to) => {
      if ((from ?? '') === (to ?? '')) return;
      res.changes.push({ field, from, to });
      res.values[field] = value;
    };
    const text = (f: Field, col: keyof Current) => {
      const v = get(r, f);
      if (fields.has(f) && v) change(f, (p![col] as string | null) ?? null, v);
    };
    text('title', 'title');
    text('shortDescription', 'short_description');
    text('description', 'description');
    text('seoTitle', 'seo_title');
    text('seoDescription', 'seo_description');
    if (fields.has('brand') && get(r, 'brand')) change('brand', p.brand, get(r, 'brand'));
    if (fields.has('category') && get(r, 'category')) {
      const cat = get(r, 'subcategory') ? `${get(r, 'category')} › ${get(r, 'subcategory')}` : get(r, 'category');
      const leaf = get(r, 'subcategory') || get(r, 'category');
      if (leaf !== p.category) change('category', p.category, cat);
    }
    const money2 = (v: string | null) => (v == null ? null : normDecimal(v, 2));
    if (fields.has('priceOverride') && amounts.priceOverride) change('priceOverride', p.price_override, money2(amounts.priceOverride));
    if (fields.has('discountPrice') && amounts.discountPrice) change('discountPrice', p.discount_price, money2(amounts.discountPrice));
    if (fields.has('publish') && publish != null) {
      const target = publish ? 'PUBLISHED' : 'DRAFT';
      const price = p.price_override ?? p.wh_selling_price;
      if (publish && (!price || toCents(price) <= 0) && !amounts.priceOverride) res.warnings.push('Cannot be published: no price');
      else change('status', p.status, target);
    }
    if (fields.has('images') && urls.length && options.images !== 'skip') {
      const have = new Set(p.image_urls ?? []);
      const fresh = urls.filter((u) => /^https?:\/\//i.test(u) && !have.has(u));
      const gone = options.images === 'replace' ? [...have].filter((u) => !urls.includes(u)) : [];
      if (fresh.length || gone.length) {
        res.changes.push({ field: 'images', from: `${have.size}`, to: `+${fresh.length}${gone.length ? ` -${gone.length}` : ''}` });
        res.values.images = { add: fresh, remove: gone, order: urls };
      }
    }
    if (amounts.sellingPrice && p.wh_selling_price && toCents(amounts.sellingPrice) !== toCents(p.wh_selling_price))
      res.warnings.push(`Selling price ${amounts.sellingPrice} differs from the warehouse's ${p.wh_selling_price}: change it in the warehouse (or use the shop price column)`);
    if (amounts.quantity) res.warnings.push('Quantity is ignored here: stock changes only in the warehouse');
    res.status = res.changes.length ? 'update' : 'unchanged';
    return res;
  });
}

export function summarize(rows: RowResult[]) {
  const count = (s: RowResult['status']) => rows.filter((r) => r.status === s).length;
  return {
    total: rows.length,
    update: count('update'),
    unchanged: count('unchanged'),
    new: count('new'),
    ambiguous: count('ambiguous'),
    invalid: count('invalid'),
    duplicate: count('duplicate'),
    warnings: rows.reduce((a, r) => a + r.warnings.length, 0),
    images: rows.reduce((a, r) => a + Number(r.changes.find((c) => c.field === 'images')?.to?.match(/\+(\d+)/)?.[1] ?? 0), 0),
  };
}

async function categoryId(t: Sql, path: string, create: boolean): Promise<number | null> {
  let parent: number | null = null;
  for (const name of path.split('›').map((s) => s.trim()).filter(Boolean)) {
    let id: number | undefined = await t.value<number>('SELECT id FROM categories WHERE lower(name) = lower(?) AND parent_id IS NOT DISTINCT FROM ?', name, parent);
    if (!id) {
      if (!create) return null;
      id = await t.value<number>('INSERT INTO categories (name, slug, parent_id) VALUES (?, ?, ?) RETURNING id', name, await uniqueSlug(t, 'categories', name), parent);
    }
    parent = id!;
  }
  return parent;
}

async function brandId(t: Sql, name: string, create: boolean): Promise<number | null> {
  const id = await t.value<number>('SELECT id FROM brands WHERE name = ?', name);
  if (id || !create) return id ?? null;
  return (await t.value<number>('INSERT INTO brands (name, slug) VALUES (?, ?) RETURNING id', name, await uniqueSlug(t, 'brands', name)))!;
}

/** Write the planned changes (in the caller's transaction). */
export async function apply(t: Sql, planned: Planned[], options: ImportOptions, jobId: number, source: string, userId: number | null) {
  let updated = 0;
  let staged = 0;
  let images = 0;
  const touched: number[] = [];
  for (const r of planned) {
    if (r.status === 'new' && r.stage) {
      const res = await t.run(
        `INSERT INTO staged_products (job_id, sku, barcode, name, quantity, purchase_price, selling_price, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (shop_compact(sku)) WHERE dismissed_at IS NULL DO UPDATE SET job_id = EXCLUDED.job_id, barcode = COALESCE(EXCLUDED.barcode, staged_products.barcode),
           name = COALESCE(EXCLUDED.name, staged_products.name), quantity = COALESCE(EXCLUDED.quantity, staged_products.quantity),
           purchase_price = COALESCE(EXCLUDED.purchase_price, staged_products.purchase_price), selling_price = COALESCE(EXCLUDED.selling_price, staged_products.selling_price)`,
        jobId, r.stage.sku, r.stage.barcode, r.stage.name, r.stage.quantity, r.stage.purchasePrice, r.stage.sellingPrice, source,
      );
      staged += res.changes;
    }
    if (r.productId) touched.push(r.productId);
    if (r.status !== 'update' || !r.productId) continue;
    const v = r.values;
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    const set = (col: string, val: string | number | null) => {
      sets.push(`${col} = ?`);
      vals.push(val);
    };
    if ('title' in v) set('title', v.title as string);
    if ('shortDescription' in v) set('short_description', v.shortDescription as string);
    if ('description' in v) set('description', v.description as string);
    if ('seoTitle' in v) set('seo_title', v.seoTitle as string);
    if ('seoDescription' in v) set('seo_description', v.seoDescription as string);
    if ('brand' in v) set('brand_id', await brandId(t, v.brand as string, options.createBrands !== false));
    if ('category' in v) set('category_id', await categoryId(t, v.category as string, options.createCategories !== false));
    for (const [f, col] of [['priceOverride', 'price_override'], ['discountPrice', 'discount_price']] as const) {
      if (!(f in v)) continue;
      const before = await t.value<string>(`SELECT ${col}::text FROM products WHERE id = ?`, r.productId);
      set(col, v[f] as string);
      await t.run("INSERT INTO price_history (product_id, field, old_value, new_value, source, user_id) VALUES (?, ?, ?, ?, 'import', ?)", r.productId, col, before ?? null, v[f] as string, userId);
    }
    if ('status' in v) set('status', v.status as string);
    if (sets.length) {
      await t.run(`UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = ?`, ...vals, r.productId);
    }
    const im = v.images as { add: string[]; remove: string[]; order: string[] } | undefined;
    if (im) {
      for (const url of im.remove) await t.run('DELETE FROM product_images WHERE product_id = ? AND source_url = ?', r.productId, url);
      for (const url of im.add) {
        const added = await t.run(
          "INSERT INTO image_jobs (product_id, url, sort) VALUES (?, ?, ?) ON CONFLICT (product_id, url) DO UPDATE SET status = 'pending', attempts = 0, error = NULL WHERE image_jobs.status = 'failed'",
          r.productId,
          url,
          im.order.indexOf(url),
        );
        images += added.changes;
      }
    }
    updated++;
  }
  return { updated, staged, images, touched };
}

export async function saveIssues(t: Sql, jobId: number, rows: RowResult[]) {
  for (const r of rows) {
    for (const m of r.errors) await t.run("INSERT INTO import_issues (job_id, row_number, severity, message) VALUES (?, ?, 'error', ?)", jobId, r.row, `${r.sku ? `${r.sku}: ` : ''}${m}`);
    for (const m of r.warnings) await t.run("INSERT INTO import_issues (job_id, row_number, severity, message) VALUES (?, ?, 'warning', ?)", jobId, r.row, `${r.sku ? `${r.sku}: ` : ''}${m}`);
  }
}

/** A spreadsheet or CSV cell that starts like a formula is written as text (formula injection). */
export const safeCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

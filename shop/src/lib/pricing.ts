/**
 * The price of a cart, calculated on the server only (the browser's numbers are never used).
 * All amounts in integer cents. Prices are VAT-inclusive (pricesIncludeTax, Greek retail) or
 * net, per the settings. Rounding: per line, half up, so cart, order, invoice and refund agree.
 */
import type { Sql } from '../db/sql.js';
import { badRequest } from './errors.js';
import { fromCents, toCents } from './money.js';
import type { Settings } from './settings.js';

export interface CartLine {
  productId: number;
  quantity: number;
}

export interface SellableProduct {
  id: number;
  external_id: string | null;
  sku: string;
  barcode: string | null;
  title: string;
  size: string | null;
  tax_class: string;
  price: string | null;
  discount_price: string | null;
  available: number;
  sellable: boolean;
  has_variants: boolean;
  /** For the cart's picture and link: the product's own page (a size's: its parent's). */
  slug: string;
  image_id: number | null;
}

export interface QuoteLine {
  productId: number;
  externalId: string | null;
  sku: string;
  barcode: string | null;
  title: string;
  size: string | null;
  quantity: number;
  unitPrice: number;
  discount: number;
  taxClass: string;
  taxRate: string;
  tax: number;
  total: number;
  available: number;
  slug: string;
  imageId: number | null;
}

export interface Problem {
  productId: number;
  code: 'NOT_AVAILABLE' | 'INSUFFICIENT_STOCK' | 'NO_PRICE' | 'CHOOSE_SIZE';
  available?: number;
  requested?: number;
}

export interface Quote {
  lines: QuoteLine[];
  problems: Problem[];
  subtotal: number;
  discountTotal: number;
  discountCode: string | null;
  discountError: string | null;
  shippingTotal: number;
  codFee: number;
  taxTotal: number;
  grandTotal: number;
  shippingMethod: string | null;
  shippingError: string | null;
  paymentMethod: string | null;
  pricesIncludeTax: boolean;
}

export async function sellable(t: Sql, productId: number, buffer: number, lock = false): Promise<SellableProduct | undefined> {
  return t.get<SellableProduct>(
    `SELECT p.id, p.external_id, p.sku::text AS sku, p.barcode,
            COALESCE(p.title, par.title, par.wh_name, p.wh_name) AS title, p.wh_size AS size,
            COALESCE(par.tax_class, p.tax_class) AS tax_class,
            COALESCE(p.price_override, p.wh_selling_price, par.price_override, par.wh_selling_price)::text AS price,
            COALESCE(p.discount_price, par.discount_price)::text AS discount_price,
            GREATEST(0, i.physical - i.reserved - @buffer)::float8 AS available,
            (p.wh_status = 'ACTIVE' AND p.status <> 'ARCHIVED'
              AND ((p.parent_id IS NULL AND p.status = 'PUBLISHED')
                OR (par.id IS NOT NULL AND par.status = 'PUBLISHED' AND par.wh_status = 'ACTIVE'))) AS sellable,
            EXISTS (SELECT 1 FROM products v WHERE v.parent_id = p.id AND v.wh_status = 'ACTIVE' AND v.status <> 'ARCHIVED') AS has_variants,
            COALESCE(par.slug, p.slug)::text AS slug,
            (SELECT im.id FROM product_images im WHERE im.product_id IN (p.id, par.id)
              ORDER BY (im.product_id = p.id) DESC, im.is_main DESC, im.sort, im.id LIMIT 1) AS image_id
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN products par ON par.id = p.parent_id
      WHERE p.id = @id ${lock ? 'FOR UPDATE OF i' : ''}`,
    { id: productId, buffer },
  );
}

/** Spread `total` cents over `weights` proportionally; the remainder goes to the largest. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum || !total) return weights.map(() => 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = weights.map((w, i) => [w, i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) parts[order[k]]++;
  return parts;
}

/** VAT of an amount at `rate` percent: included in it, or on top of it. */
export function taxOf(cents: number, rate: number, inclusive: boolean) {
  const r = Math.round(rate * 100); // basis points, exact
  if (inclusive) return Math.round((cents * r) / (10_000 + r));
  return Math.round((cents * r) / 10_000);
}

export interface QuoteInput {
  lines: CartLine[];
  shippingMethod?: string | null;
  paymentMethod?: 'card' | 'bank_transfer' | 'cod' | null;
  discountCode?: string | null;
  country?: string;
  /** Lock the stock rows (checkout): no one else can reserve them until the transaction ends. */
  lock?: boolean;
}

export async function quote(t: Sql, settings: Settings, input: QuoteInput): Promise<Quote> {
  const inclusive = settings.pricesIncludeTax;
  const rates = new Map((await t.all<{ tax_class: string; rate: string }>('SELECT tax_class, rate::text AS rate FROM tax_rates')).map((r) => [r.tax_class, r.rate]));
  const lines: QuoteLine[] = [];
  const problems: Problem[] = [];
  // Same product twice in the input counts once; locks are taken in id order (no deadlocks).
  const merged = new Map<number, number>();
  for (const l of input.lines) merged.set(l.productId, (merged.get(l.productId) ?? 0) + l.quantity);
  for (const [productId, quantity] of [...merged.entries()].sort((a, b) => a[0] - b[0])) {
    const p = await sellable(t, productId, settings.stockBuffer, input.lock);
    if (!p || !p.sellable) {
      problems.push({ productId, code: 'NOT_AVAILABLE' });
      continue;
    }
    if (p.has_variants) {
      problems.push({ productId, code: 'CHOOSE_SIZE' });
      continue;
    }
    if (!p.price || toCents(p.price) <= 0) {
      problems.push({ productId, code: 'NO_PRICE' });
      continue;
    }
    if (p.available < quantity) problems.push({ productId, code: 'INSUFFICIENT_STOCK', available: Math.floor(p.available), requested: quantity });
    const regular = toCents(p.price);
    const sale = p.discount_price ? toCents(p.discount_price) : null;
    const unit = sale != null && sale < regular ? sale : regular;
    const rate = rates.get(p.tax_class) ?? rates.get('standard') ?? '24';
    lines.push({
      productId,
      externalId: p.external_id,
      sku: p.sku,
      barcode: p.barcode,
      title: p.size ? `${p.title} (${p.size})` : p.title,
      size: p.size,
      quantity,
      unitPrice: unit,
      discount: 0,
      taxClass: p.tax_class,
      taxRate: rate,
      tax: 0,
      total: unit * quantity,
      slug: p.slug,
      imageId: p.image_id,
      available: Math.floor(p.available),
    });
  }
  const subtotal = lines.reduce((a, l) => a + l.total, 0);

  // Discount code
  let discountTotal = 0;
  let discountError: string | null = null;
  let freeShipping = false;
  let discountCode: string | null = null;
  if (input.discountCode?.trim()) {
    const d = await t.get<{ code: string; kind: string; value: string; min_subtotal: string | null; ok: boolean; exhausted: boolean }>(
      `SELECT code::text AS code, kind, value::text AS value, min_subtotal::text AS min_subtotal,
              (active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())) AS ok,
              (max_uses IS NOT NULL AND used >= max_uses) AS exhausted
         FROM discount_codes WHERE code = ?`,
      input.discountCode.trim(),
    );
    if (!d || !d.ok) discountError = 'INVALID_CODE';
    else if (d.exhausted) discountError = 'CODE_USED_UP';
    else if (d.min_subtotal && subtotal < toCents(d.min_subtotal)) discountError = 'BELOW_MINIMUM';
    else {
      discountCode = d.code;
      if (d.kind === 'percent') discountTotal = Math.round((subtotal * Math.round(Number(d.value) * 100)) / 10_000);
      else if (d.kind === 'fixed') discountTotal = Math.min(subtotal, toCents(d.value));
      else freeShipping = true;
    }
  }
  const shares = allocate(discountTotal, lines.map((l) => l.total));
  lines.forEach((l, i) => {
    l.discount = shares[i];
    const base = l.total - l.discount;
    l.tax = taxOf(base, Number(l.taxRate), inclusive);
    l.total = inclusive ? base : base + l.tax;
  });

  // Shipping and cash-on-delivery fee
  let shippingTotal = 0;
  let codFee = 0;
  let shippingError: string | null = null;
  const country = (input.country ?? 'GR').toUpperCase();
  if (input.shippingMethod) {
    const m = await t.get<{ code: string; price: string; free_over: string | null; countries: string; cod_allowed: boolean; cod_fee: string }>(
      'SELECT code, price::text AS price, free_over::text AS free_over, countries, cod_allowed, cod_fee::text AS cod_fee FROM shipping_methods WHERE code = ? AND active',
      input.shippingMethod,
    );
    if (!m) shippingError = 'UNKNOWN_SHIPPING';
    else if (!m.countries.split(',').map((c) => c.trim().toUpperCase()).includes(country)) shippingError = 'COUNTRY_NOT_SERVED';
    else {
      const afterDiscount = subtotal - discountTotal;
      shippingTotal = freeShipping || (m.free_over != null && afterDiscount >= toCents(m.free_over)) ? 0 : toCents(m.price);
      if (input.paymentMethod === 'cod') {
        if (!m.cod_allowed) shippingError = 'COD_NOT_ALLOWED';
        else codFee = toCents(m.cod_fee);
      }
    }
  }
  const standard = Number(rates.get('standard') ?? '24');
  const shippingTax = taxOf(shippingTotal, standard, inclusive) + taxOf(codFee, standard, inclusive);
  if (!inclusive) {
    shippingTotal += taxOf(shippingTotal, standard, false);
    codFee += taxOf(codFee, standard, false);
  }
  const taxTotal = lines.reduce((a, l) => a + l.tax, 0) + shippingTax;
  const grandTotal = lines.reduce((a, l) => a + l.total, 0) + shippingTotal + codFee;
  return {
    lines,
    problems,
    subtotal,
    discountTotal,
    discountCode,
    discountError,
    shippingTotal,
    codFee,
    taxTotal,
    grandTotal,
    shippingMethod: input.shippingMethod ?? null,
    shippingError,
    paymentMethod: input.paymentMethod ?? null,
    pricesIncludeTax: inclusive,
  };
}

/** The quote as the API shows it: amounts as decimal strings. */
export function presentQuote(q: Quote) {
  const m = (c: number) => fromCents(c);
  return {
    lines: q.lines.map((l) => ({
      productId: l.productId,
      sku: l.sku,
      title: l.title,
      size: l.size,
      quantity: l.quantity,
      unitPrice: m(l.unitPrice),
      discount: m(l.discount),
      taxRate: l.taxRate,
      tax: m(l.tax),
      total: m(l.total),
      available: l.available,
      slug: l.slug,
      image: l.imageId ? `/media/${l.imageId}` : null,
    })),
    problems: q.problems,
    subtotal: m(q.subtotal),
    discountTotal: m(q.discountTotal),
    discountCode: q.discountCode,
    discountError: q.discountError,
    shippingTotal: m(q.shippingTotal),
    codFee: m(q.codFee),
    taxTotal: m(q.taxTotal),
    grandTotal: m(q.grandTotal),
    shippingMethod: q.shippingMethod,
    shippingError: q.shippingError,
    paymentMethod: q.paymentMethod,
    pricesIncludeTax: q.pricesIncludeTax,
    currency: 'EUR',
  };
}

export function assertOrderable(q: Quote) {
  if (!q.lines.length && !q.problems.length) throw badRequest('The cart is empty', 'EMPTY_CART');
}

/**
 * Amounts, quantities and dates as people read them: Greek by default ("19,90 €"); the
 * storefront switches to English ("€19.90") when the visitor chooses it (setLocale).
 */
let eur = new Intl.NumberFormat('el-GR', { style: 'currency', currency: 'EUR' });
let num = new Intl.NumberFormat('el-GR', { maximumFractionDigits: 3 });
let dt = new Intl.DateTimeFormat('el-GR', { dateStyle: 'short', timeStyle: 'short' });
let day = new Intl.DateTimeFormat('el-GR', { day: 'numeric', month: 'long', year: 'numeric' });

export function setLocale(locale: 'el-GR' | 'en-IE') {
  eur = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  num = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  dt = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "19.90" (API decimal text) -> "19,90 €". */
export const money = (v: string | number | null | undefined) => (v == null || v === '' ? '—' : eur.format(Number(v)));
export const qty = (v: string | number | null | undefined) => (v == null ? '—' : num.format(Number(v)));
export const when = (v: string | null | undefined) => (v ? dt.format(new Date(v)) : '—');
/** "1 Δεκεμβρίου 2026". */
export const onDay = (v: string | null | undefined) => (v ? day.format(new Date(v)) : '—');

/** "19,90" or "19.90" typed by a person -> "19.90", or null when not an amount. */
export function parseAmount(s: string): string | null {
  const t = s.trim().replace(/\s|€/g, '');
  if (!t) return null;
  const n = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return /^\d{1,10}(\.\d{1,2})?$/.test(n) ? n : null;
}

/** The percentage off, rounded down ("-25%"), or null. */
export function percentOff(price: string, sale: string | null) {
  if (!sale) return null;
  const p = Number(price);
  const s = Number(sale);
  if (!(p > 0) || !(s < p)) return null;
  return Math.floor(((p - s) / p) * 100);
}

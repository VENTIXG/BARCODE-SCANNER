const eur = new Intl.NumberFormat('el-GR', { style: 'currency', currency: 'EUR' });
const num = new Intl.NumberFormat('el-GR', { maximumFractionDigits: 3 });
const dt = new Intl.DateTimeFormat('el-GR', { dateStyle: 'short', timeStyle: 'short' });

/** "19.90" (API decimal text) -> "19,90 €". */
export const money = (v: string | number | null | undefined) => (v == null || v === '' ? '—' : eur.format(Number(v)));
export const qty = (v: string | number | null | undefined) => (v == null ? '—' : num.format(Number(v)));
export const when = (v: string | null | undefined) => (v ? dt.format(new Date(v)) : '—');

/** "19,90" or "19.90" typed by a person -> "19.90", or null when not an amount. */
export function parseAmount(s: string): string | null {
  const t = s.trim().replace(/\s|€/g, '');
  if (!t) return null;
  const n = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return /^\d{1,10}(\.\d{1,2})?$/.test(n) ? n : null;
}

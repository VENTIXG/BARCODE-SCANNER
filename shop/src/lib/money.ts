/**
 * Money as integer cents. Amounts come from the database and the warehouse as decimal text
 * ("19.90") and are never put through binary floating point arithmetic.
 */
const DECIMAL = /^(\d{1,12})(?:\.(\d{1,6}))?$/;

/** "19.9" -> 1990, "0.125" -> 13 (half up). Throws on anything but a non-negative decimal. */
export function toCents(v: string | number): number {
  const s = typeof v === 'number' ? v.toFixed(6) : v.trim();
  const m = DECIMAL.exec(s);
  if (!m) throw new Error(`Not an amount: ${String(v)}`);
  const frac = (m[2] ?? '').padEnd(3, '0');
  const cents = Number(m[1]) * 100 + Number(frac.slice(0, 2));
  return Number(frac[2]) >= 5 ? cents + 1 : cents;
}

export const centsOrNull = (v: string | number | null | undefined) => (v == null ? null : toCents(v));

/** 1990 -> "19.90" */
export function fromCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`Not a whole number of cents: ${cents}`);
  const sign = cents < 0 ? '-' : '';
  const a = Math.abs(cents);
  return `${sign}${Math.trunc(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

/** Same decimal text, normalised to `places` decimals ("12.5" -> "12.50"), or null. */
export function normDecimal(v: string | null | undefined, places = 2): string | null {
  if (v == null) return null;
  const m = DECIMAL.exec(v.trim());
  if (!m) throw new Error(`Not an amount: ${v}`);
  if (places === 2) return fromCents(toCents(v));
  const frac = (m[2] ?? '').padEnd(places, '0').slice(0, places);
  return `${Number(m[1])}.${frac}`;
}

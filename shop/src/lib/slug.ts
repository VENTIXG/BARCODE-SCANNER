import type { Sql } from '../db/sql.js';

const GREEK: Record<string, string> = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o',
  π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};

/** "Παλτό Μαύρο RW26-KPD809" -> "palto-mayro-rw26-kpd809" (Greek transliterated, ASCII only). */
export function slugify(text: string): string {
  const s = text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[α-ως]/g, (c) => GREEK[c] ?? '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return s || 'product';
}

/** A slug not used by another row of `table` (adds -2, -3 ...). */
export async function uniqueSlug(t: Sql, table: 'products' | 'brands' | 'categories', base: string, exceptId?: number) {
  const root = slugify(base);
  for (let n = 1; n < 10_000; n++) {
    const candidate = n === 1 ? root : `${root}-${n}`;
    const taken = await t.value<number>(`SELECT id FROM ${table} WHERE slug = ? AND id IS DISTINCT FROM ?`, candidate, exceptId ?? null);
    if (!taken) return candidate;
  }
  throw new Error('No free slug');
}

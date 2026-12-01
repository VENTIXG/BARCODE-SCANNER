import { z } from 'zod';
import type { Sql } from '../db/sql.js';

/** Business settings, changed by administrators (routes/admin.ts). */
export const settingsSchema = z.object({
  /** New products from the warehouse: 'draft' (reviewed first) or 'auto' (published when they have a price). */
  publishMode: z.enum(['draft', 'auto']),
  /** Products with no available stock: 'show' as unavailable, or 'hide' from the catalog. */
  outOfStock: z.enum(['show', 'hide']),
  /** Units kept back from the website for every product (e.g. 1 for the shop window). */
  stockBuffer: z.number().int().min(0).max(1000),
  /** A full product list from the warehouse may archive at most this share of the catalog without confirmation. */
  snapshotMaxArchivePercent: z.number().int().min(0).max(100),
  /** Public site: 'coming_soon' (only the admin works), 'open'. */
  storeMode: z.enum(['coming_soon', 'open']),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  publishMode: 'draft',
  outOfStock: 'show',
  stockBuffer: 0,
  snapshotMaxArchivePercent: 10,
  storeMode: 'coming_soon',
};

export async function getSettings(t: Sql): Promise<Settings> {
  const rows = await t.all<{ key: string; value: unknown }>('SELECT key, value FROM settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return settingsSchema.parse({ ...DEFAULT_SETTINGS, ...stored });
}

export async function saveSettings(t: Sql, patch: Partial<Settings>) {
  const valid = settingsSchema.partial().strict().parse(patch);
  for (const [key, value] of Object.entries(valid)) {
    await t.run(
      'INSERT INTO settings (key, value) VALUES (?, ?::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      key,
      JSON.stringify(value),
    );
  }
  return getSettings(t);
}

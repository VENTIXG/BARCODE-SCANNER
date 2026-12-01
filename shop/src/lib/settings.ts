import { z } from 'zod';
import type { Sql } from '../db/sql.js';
import { SKROUTZ_AVAILABILITY } from './merchantFeeds.js';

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
  storeName: z.string().trim().min(1).max(100),
  /** The shop's public address, for links in e-mails and payment pages (SHOP_PUBLIC_URL wins). */
  publicUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(200)]),
  /** Address shown to customers and used as the sender of e-mails. */
  storeEmail: z.string().trim().max(200),
  /** Prices from the warehouse include VAT (Greek retail practice). */
  pricesIncludeTax: z.boolean(),
  paymentMethods: z.object({ card: z.boolean(), bank_transfer: z.boolean(), cod: z.boolean() }),
  /** Bank details shown for bank transfers (IBAN, beneficiary). */
  bankDetails: z.string().max(1000),
  /** Card payment: stock is held this long for an unpaid order. */
  cardReservationMinutes: z.number().int().min(5).max(24 * 60),
  /** Bank transfer: stock is held this long waiting for the transfer. */
  bankTransferHours: z.number().int().min(1).max(24 * 14),
  /** The warehouse counts as offline after this long without contact: new orders need a person's check. */
  warehouseStaleMinutes: z.number().int().min(1).max(7 * 24 * 60),
  /** Administrators (SUPER_ADMIN, ADMIN) must use two-step sign-in. */
  twoFactorForAdmins: z.boolean(),
  /** Product feeds for Skroutz and Google (lib/merchantFeeds.ts): on or off, and the availability Skroutz shows. */
  merchantFeeds: z.object({ skroutz: z.boolean(), google: z.boolean(), skroutzAvailability: z.enum(SKROUTZ_AVAILABILITY) }).strict(),
  /** Texts of the information pages (about, contact, shipping, faq, terms, privacy), written by the owner. */
  pages: z.partialRecord(z.enum(['about', 'contact', 'shipping', 'faq', 'terms', 'privacy']), z.string().max(50_000)),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  publishMode: 'draft',
  outOfStock: 'show',
  stockBuffer: 0,
  snapshotMaxArchivePercent: 10,
  storeMode: 'coming_soon',
  storeName: 'E-shop',
  publicUrl: '',
  storeEmail: '',
  pricesIncludeTax: true,
  paymentMethods: { card: false, bank_transfer: true, cod: true },
  bankDetails: '',
  cardReservationMinutes: 30,
  bankTransferHours: 72,
  warehouseStaleMinutes: 30,
  twoFactorForAdmins: false,
  merchantFeeds: { skroutz: false, google: false, skroutzAvailability: 'Διαθέσιμο από 1 έως 3 ημέρες' },
  pages: {},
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

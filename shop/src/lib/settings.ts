import { z } from 'zod';
import type { Sql } from '../db/sql.js';
import { SKROUTZ_AVAILABILITY } from './merchantFeeds.js';

/** A link to the shop's page on a social network: https only, on that network's own site. */
const social = (hosts: string[]) =>
  z.union([
    z.literal(''),
    z
      .url({ protocol: /^https$/ })
      .max(200)
      .refine((u) => hosts.some((h) => new URL(u).hostname === h || new URL(u).hostname.endsWith(`.${h}`)), 'Not a link to that site'),
  ]);

export const appearanceSchema = z
  .object({
    /** The colour of buttons, links and highlights (#rrggbb). */
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    /** The home page's big title, the line under it and the button's words (empty: the defaults). */
    headline: z.string().trim().max(120),
    subheadline: z.string().trim().max(300),
    cta: z.string().trim().max(40),
    /** A line above the header on every page (e.g. an offer); empty: none. */
    announcement: z.string().trim().max(160),
    /** Light, dark, or as the visitor's device is set. */
    theme: z.enum(['light', 'dark', 'system']),
    /**
     * The storefront's design: 'atelier' (calm and editorial, rounded) or 'boutique' (fashion:
     * cream and a deep colour, serif capitals, full-width pictures, square corners).
     */
    template: z.enum(['atelier', 'boutique']),
    instagram: social(['instagram.com']),
    facebook: social(['facebook.com']),
    tiktok: social(['tiktok.com']),
  })
  .strict();
export type Appearance = z.infer<typeof appearanceSchema>;

/** Black or white, whichever reads better on a #rrggbb colour (WCAG relative luminance). */
export function contrastOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contrast with white (1.05 / (l + 0.05)) against contrast with black ((l + 0.05) / 0.05).
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#111111';
}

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
  /** How the storefront looks (Appearance in the admin); the logo and the home picture are files (lib/siteImages.ts). */
  appearance: appearanceSchema,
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
  appearance: { accent: '#1f5c4b', headline: '', subheadline: '', cta: '', announcement: '', theme: 'system', template: 'atelier', instagram: '', facebook: '', tiktok: '' },
};

export async function getSettings(t: Sql): Promise<Settings> {
  const rows = await t.all<{ key: string; value: unknown }>('SELECT key, value FROM settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Partial<Settings>;
  // Groups get any field added by a later version from the defaults.
  return settingsSchema.parse({
    ...DEFAULT_SETTINGS,
    ...stored,
    merchantFeeds: { ...DEFAULT_SETTINGS.merchantFeeds, ...stored.merchantFeeds },
    appearance: { ...DEFAULT_SETTINGS.appearance, ...stored.appearance },
  });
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

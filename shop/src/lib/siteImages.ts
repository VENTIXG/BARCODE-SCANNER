/**
 * The shop's own pictures: the logo and the large picture of the home page (the "hero"),
 * uploaded in the admin (Appearance). Unlike product photos they are made into WebP copies right
 * away, while the person waits (one picture, a second or two): turned the right way up, the
 * logo cut to its mark and fitted in 800×200, the hero in widths 640-2400. Only the copies are kept.
 *
 * /site/logo and /site/hero serve them to everyone, with a version in the address (?v=) so a
 * new upload is seen at once while an unchanged picture is cached for a year.
 */
import sharp, { type Metadata } from 'sharp';
import type { Sql } from '../db/sql.js';
import { MAX_PIXELS } from './thumbnails.js';
import { HttpError, badRequest } from './errors.js';
import { sniffImage } from './images.js';

export const SITE_IMAGES = ['logo', 'hero'] as const;
export type SiteImage = (typeof SITE_IMAGES)[number];

export const HERO_WIDTHS = [640, 1024, 1600, 2400] as const;

/** The copies of an uploaded picture; throws BAD_IMAGE when it is not a picture that can be read. */
export async function makeSiteCopies(kind: SiteImage, data: Buffer) {
  if (!sniffImage(data)) throw badRequest('Only JPEG, PNG, WebP or GIF images', 'BAD_IMAGE');
  const open = () => sharp(data, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).rotate();
  let meta: Metadata;
  try {
    meta = await sharp(data, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).metadata();
  } catch {
    throw badRequest('The picture could not be read', 'BAD_IMAGE');
  }
  if (!meta.width || !meta.height) throw badRequest('The picture could not be read', 'BAD_IMAGE');
  const turned = (meta.orientation ?? 1) >= 5;
  const width = turned ? meta.height : meta.width;
  const copies: { width: number; height: number; data: Buffer }[] = [];
  try {
    if (kind === 'logo') {
      // The empty (transparent or plain) margin around the mark is cut, so the logo fills the
      // header's height; transparency is kept (WebP has it); never enlarged.
      const trimmed = await open().trim({ threshold: 12 }).png().toBuffer();
      const out = await sharp(trimmed).resize({ width: 800, height: 200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, effort: 4 }).toBuffer({ resolveWithObject: true });
      copies.push({ width: out.info.width, height: out.info.height, data: out.data });
    } else {
      if (width < 640) throw badRequest('The home picture must be at least 640 pixels wide (1600 or more looks best)', 'IMAGE_TOO_SMALL');
      // Every width below the picture's own, and the picture itself (at most 2400 wide).
      const widths = [...HERO_WIDTHS.filter((w) => w < width), Math.min(width, 2400)].filter((w, i, all) => all.indexOf(w) === i);
      for (const w of widths) {
        const out = await open().resize({ width: w, withoutEnlargement: true }).webp({ quality: 82, effort: 4 }).toBuffer({ resolveWithObject: true });
        copies.push({ width: out.info.width, height: out.info.height, data: out.data });
      }
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw badRequest('The picture could not be read', 'BAD_IMAGE');
  }
  return copies;
}

/** Replaces a picture's copies (in the caller's transaction). */
export async function saveSiteImage(t: Sql, kind: SiteImage, copies: { width: number; height: number; data: Buffer }[]) {
  await t.run('DELETE FROM site_images WHERE key = ?', kind);
  for (const c of copies) {
    await t.run('INSERT INTO site_images (key, width, height, bytes, data) VALUES (?, ?, ?, ?, ?)', kind, c.width, c.height, c.data.length, c.data);
  }
}

export interface SiteImageInfo {
  url: string;
  width: number;
  height: number;
  /** The widths there are copies of (the hero's srcset). */
  widths: number[];
}

/** What the storefront needs to show the pictures: their address (with the version), size and widths. */
export async function siteImageInfo(t: Sql): Promise<Record<SiteImage, SiteImageInfo | null>> {
  const rows = await t.all<{ key: SiteImage; width: number; height: number; version: string }>(
    `SELECT key, width, height, (EXTRACT(EPOCH FROM created_at) * 1000)::bigint::text AS version FROM site_images ORDER BY key, width`,
  );
  const out: Record<SiteImage, SiteImageInfo | null> = { logo: null, hero: null };
  for (const kind of SITE_IMAGES) {
    const mine = rows.filter((r) => r.key === kind);
    if (!mine.length) continue;
    const largest = mine[mine.length - 1];
    out[kind] = { url: `/site/${kind}?v=${largest.version}`, width: largest.width, height: largest.height, widths: mine.map((r) => r.width) };
  }
  return out;
}

/** The copy to send for a request: the smallest at least `wanted` wide, else the largest. */
export async function siteImageFor(t: Sql, kind: SiteImage, wanted: number | null) {
  return t.get<{ data: Uint8Array; width: number; version: string }>(
    `SELECT data, width, (EXTRACT(EPOCH FROM created_at) * 1000)::bigint::text AS version FROM site_images
      WHERE key = ? ORDER BY (width >= ?) DESC, CASE WHEN width >= ? THEN width ELSE -width END LIMIT 1`,
    kind,
    wanted ?? 1_000_000,
    wanted ?? 1_000_000,
  );
}

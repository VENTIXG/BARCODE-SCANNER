/**
 * Smaller copies of product images, so a phone does not download a 4000-pixel photo for a
 * product card. Made in the background after an image arrives (upload, import, URL), as WebP,
 * in a few widths, turned the right way up (EXIF orientation); /media/:id?w= serves the
 * smallest that is wide enough, or the original. Feeds and zoom keep the original.
 *
 * An image too large in pixels (a "decompression bomb") or damaged gets no copies and is not
 * tried again; the original is still served.
 */
import sharp from 'sharp';
import { getDb } from '../db/index.js';
import type { Sql } from '../db/sql.js';

export const WIDTHS = [320, 640, 1024, 1600] as const;
/** More pixels than this is refused (a 40-megapixel photo is far above any product photo). */
export const MAX_PIXELS = 40_000_000;

sharp.cache(false);
sharp.concurrency(1);

export interface VariantResult {
  width: number | null;
  height: number | null;
  made: number[];
  error?: string;
}

/** Makes the copies of one image and marks it done (also when it could not be read). */
export async function makeVariants(t: Sql, imageId: number, data: Uint8Array, opts: { maxPixels?: number } = {}): Promise<VariantResult> {
  const input = Buffer.from(data);
  const made: number[] = [];
  let width: number | null = null;
  let height: number | null = null;
  let error: string | undefined;
  try {
    const meta = await sharp(input, { limitInputPixels: opts.maxPixels ?? MAX_PIXELS, failOn: 'error' }).metadata();
    if (!meta.width || !meta.height) throw new Error('No size');
    // Orientations 5-8 turn the picture a quarter: its width is the stored height.
    const turned = (meta.orientation ?? 1) >= 5;
    width = turned ? meta.height : meta.width;
    height = turned ? meta.width : meta.height;
    for (const w of WIDTHS) {
      if (w >= width) break;
      const out = await sharp(input, { limitInputPixels: opts.maxPixels ?? MAX_PIXELS, failOn: 'error' })
        .rotate()
        .resize({ width: w, withoutEnlargement: true })
        .webp({ quality: 80, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      await t.run(
        `INSERT INTO product_image_variants (image_id, width, height, bytes, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (image_id, width) DO NOTHING`,
        imageId,
        out.info.width,
        out.info.height,
        out.data.length,
        out.data,
      );
      made.push(out.info.width);
    }
  } catch (e) {
    error = (e as Error).message.slice(0, 200);
  }
  await t.run('UPDATE product_images SET width = ?, height = ?, variants_at = now() WHERE id = ?', width, height, imageId);
  return { width, height, made, error };
}

/** The images still waiting for their copies, a few at a time (index.ts calls this every few seconds). */
export async function processThumbnails(limit = 5) {
  const db = getDb();
  const waiting = await db.all<{ id: number; data: Uint8Array }>('SELECT id, data FROM product_images WHERE variants_at IS NULL ORDER BY id LIMIT ?', limit);
  let failed = 0;
  for (const im of waiting) {
    const r = await db.tx((t) => makeVariants(t, im.id, im.data));
    if (r.error) {
      failed++;
      console.warn(`[images] image ${im.id}: no smaller copies (${r.error})`);
    }
  }
  return { done: waiting.length, failed };
}

/** The best copy for a requested width: the smallest at least that wide; null means the original. */
export async function variantFor(t: Sql, imageId: number, wanted: number) {
  return t.get<{ data: Uint8Array; width: number }>(
    'SELECT data, width FROM product_image_variants WHERE image_id = ? AND width >= ? ORDER BY width LIMIT 1',
    imageId,
    wanted,
  );
}

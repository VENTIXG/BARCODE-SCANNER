/**
 * Smaller copies of product images (lib/thumbnails.ts): made in the background as WebP in a few
 * widths, turned by EXIF orientation, never for damaged or oversized images; /media/:id?w=
 * serves the right one, falls back to the original, and caches correctly.
 */
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { WIDTHS, makeVariants, processThumbnails } from '../src/lib/thumbnails.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
let published = 0;
let draft = 0;

const photo = (width: number, height: number, opts: { orientation?: number; format?: 'jpeg' | 'png' } = {}) => {
  let img = sharp({ create: { width, height, channels: 3, background: { r: 180, g: 90, b: 40 } } });
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  return (opts.format === 'png' ? img.png() : img.jpeg({ quality: 85 })).toBuffer();
};
const binary = (r: request.Request) =>
  r.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
async function upload(productId: number, data: Buffer) {
  const r = await owner.raw(`/api/admin/products/${productId}/images`, data);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id as number;
}
const media = (path: string) => binary(request(app).get(path));

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  await signed(app, 'post', EVENTS, {
    events: [
      upsert(product({ externalId: 'img-1', sku: 'IMG 1', barcode: null, name: 'Με φωτογραφίες', sellingPrice: '10.00', quantity: 5 })),
      upsert(product({ externalId: 'img-2', sku: 'IMG 2', barcode: null, name: 'Πρόχειρο', sellingPrice: '10.00', quantity: 5 })),
    ],
  });
  published = (await getDb().value<number>("SELECT id FROM products WHERE external_id = 'img-1'"))!;
  draft = (await getDb().value<number>("SELECT id FROM products WHERE external_id = 'img-2'"))!;
  expect((await owner.post(`/api/admin/products/${published}/publish`)).status).toBe(200);
});

describe('smaller copies', () => {
  let big = 0;

  it('until they are made, ?w= serves the original, kept only briefly under that address', async () => {
    big = await upload(published, await photo(2000, 1500));
    const r = await media(`/media/${big}?w=640`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/jpeg');
    expect(r.headers['cache-control']).toBe('public, max-age=60');
  });

  it('are made in the background: WebP, in every width below the original', async () => {
    await processThumbnails(10);
    const rows = await getDb().all<{ width: number; height: number; bytes: number }>('SELECT width, height, bytes FROM product_image_variants WHERE image_id = ? ORDER BY width', big);
    expect(rows.map((r) => [r.width, r.height])).toEqual([[320, 240], [640, 480], [1024, 768], [1600, 1200]]);
    expect(await getDb().get('SELECT width, height, variants_at IS NOT NULL AS done FROM product_images WHERE id = ?', big)).toEqual({ width: 2000, height: 1500, done: true });
    const original = (await getDb().value<number>('SELECT bytes FROM product_images WHERE id = ?', big))!;
    expect(rows[0].bytes).toBeLessThan(original);
  });

  it('?w= gives the smallest copy at least that wide; beyond the largest, or without a number, the original', async () => {
    const cases: [string, string, number][] = [
      ['?w=640', 'image/webp', 640],
      ['?w=1', 'image/webp', 320],
      ['?w=700', 'image/webp', 1024],
      ['?w=1600', 'image/webp', 1600],
      ['?w=1700', 'image/jpeg', 2000],
      ['?w=abc', 'image/jpeg', 2000],
      ['?w=-5', 'image/jpeg', 2000],
      ['?w=99999', 'image/jpeg', 2000],
      ['', 'image/jpeg', 2000],
    ];
    for (const [q, type, width] of cases) {
      const r = await media(`/media/${big}${q}`);
      expect(r.status, q).toBe(200);
      expect(r.headers['content-type'], q).toBe(type);
      expect(r.headers['cache-control'], q).toBe('public, max-age=604800, immutable');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect((await sharp(r.body as Buffer).metadata()).width, q).toBe(width);
    }
  });

  it('a small image gets none and is not tried again', async () => {
    const small = await upload(published, await photo(200, 100, { format: 'png' }));
    await processThumbnails(10);
    expect(await getDb().value('SELECT COUNT(*) FROM product_image_variants WHERE image_id = ?', small)).toBe(0);
    expect(await getDb().get('SELECT width, height, variants_at IS NOT NULL AS done FROM product_images WHERE id = ?', small)).toEqual({ width: 200, height: 100, done: true });
    const r = await media(`/media/${small}?w=320`);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['cache-control']).toBe('public, max-age=604800, immutable');
  });

  it('a photo taken sideways is turned the right way up', async () => {
    const sideways = await upload(published, await photo(600, 400, { orientation: 6 }));
    await processThumbnails(10);
    expect(await getDb().get('SELECT width, height FROM product_images WHERE id = ?', sideways)).toEqual({ width: 400, height: 600 });
    expect(await getDb().all('SELECT width, height FROM product_image_variants WHERE image_id = ?', sideways)).toEqual([{ width: 320, height: 480 }]);
  });

  it('a damaged image gets no copies, is not tried again, and its original is still served', async () => {
    const good = await photo(1000, 800);
    const damaged = await upload(published, good.subarray(0, 600));
    const r = await processThumbnails(10);
    expect(r.failed).toBe(1);
    expect(await getDb().value('SELECT COUNT(*) FROM product_image_variants WHERE image_id = ?', damaged)).toBe(0);
    expect(await getDb().value('SELECT variants_at IS NOT NULL FROM product_images WHERE id = ?', damaged)).toBe(true);
    expect((await processThumbnails(10)).done).toBe(0);
    expect((await media(`/media/${damaged}?w=320`)).status).toBe(200);
  });

  it('an image with too many pixels is refused before it is decoded', async () => {
    const data = await photo(2000, 1500);
    const r = await getDb().tx((t) => makeVariants(t, big, data, { maxPixels: 1_000_000 }));
    expect(r.error).toMatch(/pixel limit/i);
    expect(r.made).toEqual([]);
  });

  it('only images of published products, copies included; deleting an image deletes its copies', async () => {
    const hidden = await upload(draft, await photo(1200, 900));
    await processThumbnails(10);
    expect(await getDb().value('SELECT COUNT(*) FROM product_image_variants WHERE image_id = ?', hidden)).toBe(3);
    for (const q of ['', '?w=320', '?w=1024']) expect((await media(`/media/${hidden}${q}`)).status, q).toBe(404);
    expect((await owner.del(`/api/admin/images/${hidden}`)).status).toBe(204);
    expect(await getDb().value('SELECT COUNT(*) FROM product_image_variants WHERE image_id = ?', hidden)).toBe(0);
  });

  it('the widths are those the store asks for', () => {
    expect([...WIDTHS]).toEqual([320, 640, 1024, 1600]);
  });
});

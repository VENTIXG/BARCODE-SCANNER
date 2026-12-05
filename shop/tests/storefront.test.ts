/**
 * What the new storefront reads from the server: the shop's look (Appearance: colour, texts,
 * links, logo and home picture, lib/siteImages.ts), the categories with a picture and how many
 * products, a second photo for product cards, the on-sale list, the lowest "free shipping from",
 * and a picture and link for each line of the cart.
 */
import zlib from 'node:zlib';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { contrastOn } from '../src/lib/settings.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
const ids: Record<string, number> = {};

const photo = (width: number, height: number, opts: { orientation?: number; alpha?: boolean; color?: { r: number; g: number; b: number } } = {}) => {
  const background = { ...(opts.color ?? { r: 30, g: 90, b: 70 }), ...(opts.alpha ? { alpha: 0 } : {}) };
  let img = sharp({ create: { width, height, channels: opts.alpha ? 4 : 3, background } });
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  return (opts.alpha ? img.png() : img.jpeg({ quality: 80 })).toBuffer();
};
const binary = (r: request.Request) =>
  r.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
const get = (path: string) => binary(request(app).get(path));
const storeSettings = async () => (await request(app).get('/api/v1/store/settings')).body.data;

/** A PNG that claims to be 30000×30000 pixels but holds no picture: the header alone. */
function hugePngHeader() {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(30000, 0);
  ihdr.writeUInt32BE(30000, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.alloc(10))), chunk('IEND', Buffer.alloc(0))]);
}

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  const sent = await signed(app, 'post', EVENTS, {
    events: [
      upsert(product({ externalId: 'sf-1', sku: 'SF 1', barcode: null, name: 'Φόρεμα λινό', sellingPrice: '80.00', quantity: 5 })),
      upsert(product({ externalId: 'sf-2', sku: 'SF 2', barcode: null, name: 'Πουκάμισο', sellingPrice: '40.00', quantity: 5 })),
      upsert(product({ externalId: 'sf-3', sku: 'SF 3', barcode: null, name: 'Πρόχειρο', sellingPrice: '10.00', quantity: 5 })),
      upsert(product({ externalId: 'sf-coat', sku: 'SF COAT', barcode: null, name: 'Παλτό', sellingPrice: '120.00', quantity: 0 })),
      upsert(product({ externalId: 'sf-coat-m', parentExternalId: 'sf-coat', sku: 'SF COAT M', barcode: null, name: 'Παλτό M', size: 'M', sellingPrice: '120.00', quantity: 4 })),
    ],
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  for (const e of ['sf-1', 'sf-2', 'sf-3', 'sf-coat', 'sf-coat-m']) ids[e] = (await getDb().value<number>('SELECT id FROM products WHERE external_id = ?', e))!;
  for (const e of ['sf-1', 'sf-2', 'sf-coat']) expect((await owner.post(`/api/admin/products/${ids[e]}/publish`)).status).toBe(200);
});

describe('appearance', () => {
  it('starts from the defaults, which the store reads', async () => {
    const a = (await owner.get('/api/admin/appearance')).body.data;
    expect(a.appearance).toEqual({ accent: '#1f5c4b', headline: '', subheadline: '', cta: '', announcement: '', theme: 'system', template: 'atelier', instagram: '', facebook: '', tiktok: '' });
    expect(a.images).toEqual({ logo: null, hero: null });
    const s = await storeSettings();
    expect(s.appearance.accent).toBe('#1f5c4b');
    expect(s.images).toEqual({ logo: null, hero: null });
  });

  it('is saved whole, and the store shows it', async () => {
    const look = {
      accent: '#B4532A',
      headline: 'Καλοκαίρι στην πόλη',
      subheadline: 'Λινά και βαμβακερά, ραμμένα στην Ελλάδα.',
      cta: 'Ανακαλύψτε',
      announcement: 'Δωρεάν αποστολή για αγορές άνω των 50 €',
      theme: 'light',
      template: 'boutique',
      instagram: 'https://www.instagram.com/atelier',
      facebook: 'https://facebook.com/atelier',
      tiktok: '',
    };
    const r = await owner.put('/api/admin/appearance', look);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toEqual(look);
    expect((await storeSettings()).appearance).toEqual(look);
    // Never kept by the browser: a change shows on the next page at once.
    expect((await request(app).get('/api/v1/store/settings')).headers['cache-control']).toBe('no-cache');
    const log = await getDb().get<{ action: string }>("SELECT action FROM audit_logs WHERE action = 'SETTINGS.APPEARANCE' ORDER BY id DESC LIMIT 1");
    expect(log?.action).toBe('SETTINGS.APPEARANCE');
  });

  it.each([
    ['a colour that is not #rrggbb', { accent: 'red' }],
    ['a colour with CSS in it', { accent: '#fff;background:url(x)' }],
    ['a link to another site', { instagram: 'https://evil.example/instagram.com' }],
    ['a look-alike site', { facebook: 'https://facebook.com.evil.example/page' }],
    ['a link without https', { tiktok: 'http://www.tiktok.com/@atelier' }],
    ['a script link', { instagram: 'javascript:alert(1)' }],
    ['an unknown theme', { theme: 'neon' }],
    ['an unknown design', { template: 'neon' }],
    ['a very long title', { headline: 'x'.repeat(121) }],
    ['an unknown field', { css: 'body{display:none}' }],
  ])('refuses %s', async (_name, change) => {
    const base = (await owner.get('/api/admin/appearance')).body.data.appearance;
    const r = await owner.put('/api/admin/appearance', { ...base, ...change });
    expect(r.status).toBe(400);
    expect((await owner.get('/api/admin/appearance')).body.data.appearance).toEqual(base);
  });

  it('a stored look missing a newer field still loads, with the default for it', async () => {
    const before = (await owner.get('/api/admin/appearance')).body.data.appearance;
    const { tiktok: _drop, template: _design, ...older } = before;
    await getDb().run("UPDATE settings SET value = ?::jsonb WHERE key = 'appearance'", JSON.stringify(older));
    // A shop saved before the designs existed keeps the one it had.
    expect((await storeSettings()).appearance).toEqual({ ...before, tiktok: '', template: 'atelier' });
  });
});

describe('logo and home picture', () => {
  let logoUrl = '';

  it('a logo is fitted into 800×200, keeps its transparency, and is served with its version', async () => {
    const r = await owner.raw('/api/admin/site-images/logo', await photo(2000, 1000, { alpha: true }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ width: 400, height: 200, widths: [400] });
    logoUrl = r.body.data.url;
    expect(logoUrl).toMatch(/^\/site\/logo\?v=\d+$/);
    expect((await storeSettings()).images.logo.url).toBe(logoUrl);
    const img = await get(logoUrl);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/webp');
    expect(img.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    const meta = await sharp(img.body as Buffer).metadata();
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([400, 200, true]);
  });

  it('an address with an old version is answered but kept only briefly; a new upload changes the address', async () => {
    const old = await get('/site/logo?v=1');
    expect(old.status).toBe(200);
    expect(old.headers['cache-control']).toBe('public, max-age=300');
    await new Promise((r) => setTimeout(r, 5));
    const again = await owner.raw('/api/admin/site-images/logo', await photo(300, 100));
    expect(again.status).toBe(201);
    expect(again.body.data.url).not.toBe(logoUrl);
    expect(again.body.data).toMatchObject({ width: 300, height: 100 });
  });

  it('the home picture gets every width up to 2400, and ?w= picks the smallest wide enough', async () => {
    const r = await owner.raw('/api/admin/site-images/hero', await photo(3000, 2000));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ width: 2400, height: 1600, widths: [640, 1024, 1600, 2400] });
    for (const [q, width] of [['?w=700', 1024], ['?w=1', 640], ['?w=1600', 1600], ['?w=5000', 2400], ['', 2400], ['?w=abc', 2400]] as const) {
      const img = await get(`/site/hero${q}`);
      expect(img.status, q).toBe(200);
      expect((await sharp(img.body as Buffer).metadata()).width, q).toBe(width);
    }
  });

  it('a photo taken sideways is turned the right way up', async () => {
    const r = await owner.raw('/api/admin/site-images/hero', await photo(1200, 800, { orientation: 6 }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ width: 800, height: 1200, widths: [640, 800] });
  });

  it.each([
    ['a home picture too small for a wide screen', 'hero', () => photo(500, 300), 'IMAGE_TOO_SMALL'],
    ['a file that is not a picture', 'logo', async () => Buffer.from('<svg onload="alert(1)"></svg>'), 'BAD_IMAGE'],
    ['a damaged picture', 'hero', async () => (await photo(1600, 900)).subarray(0, 500), 'BAD_IMAGE'],
    ['a picture claiming 900 million pixels', 'hero', async () => hugePngHeader(), 'BAD_IMAGE'],
    ['an empty upload', 'logo', async () => Buffer.alloc(0), 'BAD_IMAGE'],
  ])('refuses %s, keeping the picture there was', async (_name, kind, make, code) => {
    const before = (await storeSettings()).images[kind];
    const r = await owner.raw(`/api/admin/site-images/${kind}`, await make());
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe(code);
    expect((await storeSettings()).images[kind]).toEqual(before);
  });

  it('a logo\'s empty margin is cut, so the mark fills the header', async () => {
    const padded = await sharp({ create: { width: 1200, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 20, g: 20, b: 20, alpha: 1 } } }).png().toBuffer(), left: 400, top: 100 }])
      .png()
      .toBuffer();
    const r = await owner.raw('/api/admin/site-images/logo', padded);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ width: 400, height: 100 });
  });

  it('only the two known pictures exist', async () => {
    expect((await owner.raw('/api/admin/site-images/favicon', await photo(100, 100))).status).toBe(404);
    expect((await get('/site/favicon')).status).toBe(404);
    expect((await get('/site/..%2F..%2Fetc%2Fpasswd')).status).toBe(404);
  });

  it('removing a picture removes it from the store', async () => {
    expect((await owner.del('/api/admin/site-images/logo')).status).toBe(204);
    expect((await get('/site/logo')).status).toBe(404);
    expect((await storeSettings()).images.logo).toBeNull();
    expect(await getDb().value("SELECT COUNT(*) FROM site_images WHERE key = 'logo'")).toBe(0);
    expect((await storeSettings()).images.hero).not.toBeNull();
  });
});

describe('what the storefront lists', () => {
  beforeAll(async () => {
    const parent = await owner.post('/api/admin/categories', { name: 'Γυναικεία' });
    const child = await owner.post('/api/admin/categories', { name: 'Φορέματα', parentId: parent.body.data.id });
    await owner.post('/api/admin/categories', { name: 'Άδεια κατηγορία' });
    expect((await owner.patch(`/api/admin/products/${ids['sf-1']}`, { categoryId: child.body.data.id, discountPrice: '60.00' })).status).toBe(200);
    expect((await owner.patch(`/api/admin/products/${ids['sf-2']}`, { categoryId: parent.body.data.id })).status).toBe(200);
    expect((await owner.patch(`/api/admin/products/${ids['sf-3']}`, { categoryId: child.body.data.id })).status).toBe(200);
    for (const color of [{ r: 200, g: 0, b: 0 }, { r: 0, g: 0, b: 200 }]) {
      expect((await owner.raw(`/api/admin/products/${ids['sf-1']}/images`, await photo(400, 500, { color }))).status).toBe(201);
    }
    expect((await owner.raw(`/api/admin/products/${ids['sf-2']}/images`, await photo(400, 500))).status).toBe(201);
    expect((await owner.raw(`/api/admin/products/${ids['sf-3']}/images`, await photo(400, 500))).status).toBe(201);
    expect((await owner.raw(`/api/admin/products/${ids['sf-coat']}/images`, await photo(400, 500))).status).toBe(201);
  });

  it('a card has a second photo for the pointer, or none', async () => {
    const items = (await request(app).get('/api/v1/store/products?q=SF&pageSize=50')).body.data.items as { sku: string; image: string; hoverImage: string | null }[];
    const dress = items.find((i) => i.sku === 'SF 1')!;
    const [first, second] = await getDb().column<number>('SELECT id FROM product_images WHERE product_id = ? ORDER BY id', ids['sf-1']);
    expect(dress.image).toBe(`/media/${first}`);
    expect(dress.hoverImage).toBe(`/media/${second}`);
    expect(items.find((i) => i.sku === 'SF 2')!.hoverImage).toBeNull();
  });

  it('?sale=1 lists only products with a sale price', async () => {
    const r = await request(app).get('/api/v1/store/products?sale=1&pageSize=50');
    expect(r.status).toBe(200);
    expect(r.body.data.items.map((i: { sku: string; salePrice: string }) => [i.sku, i.salePrice])).toEqual([['SF 1', '60.00']]);
    expect((await request(app).get('/api/v1/store/products?sale=yes')).status).toBe(400);
  });

  it('categories count the products on the site (subcategories included) and show the newest one\'s photo', async () => {
    const cats = (await request(app).get('/api/v1/store/categories')).body.data as { name: string; products: number; image: string | null; parent_id: number | null }[];
    const by = Object.fromEntries(cats.map((c) => [c.name, c]));
    // The draft (sf-3) is not counted and its photo is not shown.
    expect(by['Φορέματα'].products).toBe(1);
    expect(by['Γυναικεία'].products).toBe(2);
    expect(by['Άδεια κατηγορία']).toMatchObject({ products: 0, image: null });
    const dressMain = await getDb().value<number>('SELECT id FROM product_images WHERE product_id = ? AND is_main', ids['sf-1']);
    expect(by['Φορέματα'].image).toBe(`/media/${dressMain}`);
    const draftImage = await getDb().value<number>('SELECT id FROM product_images WHERE product_id = ?', ids['sf-3']);
    expect(cats.some((c) => c.image === `/media/${draftImage}`)).toBe(false);
    for (const c of cats) if (c.image) expect((await get(c.image)).status, c.name).toBe(200);
  });

  it('the lowest "free shipping from" of the active ways, and the ways to pay', async () => {
    expect((await storeSettings()).freeShippingOver).toBeNull();
    const ship = (code: string, freeOver: string | null, active = true) =>
      owner.post('/api/admin/shipping-methods', { code, name: code, kind: 'flat', price: '3.00', freeOver, countries: 'GR', codAllowed: true, codFee: '1', active, sort: 0 });
    expect((await ship('courier', '50.00')).status).toBe(201);
    expect((await ship('express', '30.00', false)).status).toBe(201);
    expect((await ship('pickup', null)).status).toBe(201);
    const s = await storeSettings();
    expect(s.freeShippingOver).toBe('50.00');
    expect(s.paymentMethods).toEqual(['bank_transfer', 'cod']);
  });

  it('a cart line has the product\'s picture and page; a size shows its parent\'s', async () => {
    const shopper = request.agent(app);
    const add = (productId: number) => shopper.post('/api/v1/store/cart/items').set('x-shop-csrf', '1').send({ productId, quantity: 1 });
    expect((await add(ids['sf-1'])).status).toBe(200);
    expect((await add(ids['sf-coat-m'])).status).toBe(200);
    const cart = (await shopper.get('/api/v1/store/cart')).body.data;
    const dressMain = await getDb().value<number>('SELECT id FROM product_images WHERE product_id = ? AND is_main', ids['sf-1']);
    const coatImage = await getDb().value<number>('SELECT id FROM product_images WHERE product_id = ?', ids['sf-coat']);
    const slugs = Object.fromEntries((await getDb().all<{ id: number; slug: string }>('SELECT id, slug::text AS slug FROM products WHERE id IN (?, ?)', ids['sf-1'], ids['sf-coat'])).map((r) => [r.id, r.slug]));
    expect(cart.lines.map((l: { sku: string; slug: string; image: string }) => [l.sku, l.slug, l.image])).toEqual([
      ['SF 1', slugs[ids['sf-1']], `/media/${dressMain}`],
      ['SF COAT M', slugs[ids['sf-coat']], `/media/${coatImage}`],
    ]);
  });
});

describe('readable words on the brand colour', () => {
  it.each([
    ['#1f5c4b', '#ffffff'],
    ['#b4532a', '#ffffff'],
    ['#000000', '#ffffff'],
    ['#f5c518', '#111111'],
    ['#7fd1c2', '#111111'],
    ['#ffffff', '#111111'],
  ])('on %s: %s', (hex, want) => expect(contrastOn(hex)).toBe(want));
});

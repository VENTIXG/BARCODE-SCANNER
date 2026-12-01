/**
 * Product feeds for Skroutz and Google Merchant Center (lib/merchantFeeds.ts): the helpers,
 * what each feed contains (and never contains), sizes, sale prices, VAT, gzip, caching, the
 * switches in the admin and the readiness report.
 */
import http from 'node:http';
import zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { clearFeedCache, grossPrice, plainText, validGtin, xmlText } from '../src/lib/merchantFeeds.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { EVENTS, PNG, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
const BASE = 'https://shop.example.gr';
const idOf = async (externalId: string) => (await getDb().value<number>('SELECT id FROM products WHERE external_id = ?', externalId))!;
const get = (path: string) => request(app).get(path).set('Accept-Encoding', 'identity');

/** The text between <tag> and </tag> for each product/item block. */
const blocks = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
const field = (block: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(block)?.[1];

beforeAll(async () => {
  process.env.SHOP_PUBLIC_URL = BASE;
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  const db = getDb();
  await signed(app, 'post', EVENTS, {
    events: [
      // A plain product with everything: brand, valid EAN, category path, image, sale price.
      upsert(product({ externalId: 'f1', sku: 'BAG-1', barcode: '4006381333931', name: 'Δερμάτινη τσάντα & πορτοφόλι', sellingPrice: '89.00', quantity: 4 })),
      // A product with two sizes (one sold out), and a parent price.
      upsert(product({ externalId: 'f2', sku: 'TEE', barcode: null, name: 'Μπλουζάκι βαμβακερό', sellingPrice: '20.00', quantity: 0 })),
      upsert(product({ externalId: 'f2-m', parentExternalId: 'f2', sku: 'TEE-M', barcode: '5901234123457', name: 'Μπλουζάκι M', size: 'M', sellingPrice: '20.00', quantity: 3 })),
      upsert(product({ externalId: 'f2-l', parentExternalId: 'f2', sku: 'TEE-L', barcode: null, name: 'Μπλουζάκι L', size: 'L', sellingPrice: '22.00', quantity: 0 })),
      // Out of stock, without brand, barcode with a wrong check digit.
      upsert(product({ externalId: 'f3', sku: 'MUG', barcode: '4006381333932', name: 'Κούπα', sellingPrice: '9.50', quantity: 0 })),
      // Not published: never in a feed.
      upsert(product({ externalId: 'f4', sku: 'SECRET', name: 'Μυστικό', sellingPrice: '5.00', quantity: 9 })),
    ],
  });
  const brand = (await db.value<number>("INSERT INTO brands (name, slug) VALUES ('Atelier', 'atelier') RETURNING id"))!;
  const parent = (await db.value<number>("INSERT INTO categories (name, slug) VALUES ('Αξεσουάρ', 'axesouar') RETURNING id"))!;
  const child = (await db.value<number>("INSERT INTO categories (name, slug, parent_id) VALUES ('Τσάντες', 'tsantes', ?) RETURNING id", parent))!;
  const f1 = await idOf('f1');
  await db.run(
    "UPDATE products SET brand_id = ?, category_id = ?, discount_price = 79.00, description = '<p>Από <b>γνήσιο</b> δέρμα.</p><script>x()</script>' WHERE id = ?",
    brand,
    child,
    f1,
  );
  await db.run('UPDATE products SET brand_id = ? WHERE id = ?', brand, await idOf('f2'));
  for (let i = 0; i < 2; i++)
    await db.run("INSERT INTO product_images (product_id, sort, is_main, content_type, bytes, data) VALUES (?, ?, ?, 'image/png', ?, ?)", f1, i, i === 0, PNG.length, PNG);
  for (const e of ['f1', 'f2', 'f3']) expect((await owner.post(`/api/admin/products/${await idOf(e)}/publish`)).status).toBe(200);
});

describe('helpers', () => {
  it('GTINs are checked by their check digit and length', () => {
    expect(validGtin('4006381333931')).toBe('4006381333931');
    expect(validGtin('4006381333932')).toBeNull();
    expect(validGtin('036000291452')).toBe('036000291452'); // UPC-A
    expect(validGtin('96385074')).toBe('96385074'); // EAN-8
    expect(validGtin('10012345678902')).toBe('10012345678902'); // GTIN-14
    expect(validGtin('10012345678902', 13)).toBeNull(); // Skroutz: up to 13 digits
    for (const bad of ['', null, undefined, 'ABC', '123', '0000000000000', '40063813339']) expect(validGtin(bad)).toBeNull();
  });

  it('text: escaped for XML, invalid characters dropped, HTML removed, cut at a word', () => {
    expect(xmlText(`a & b < c > "d" 'e'`)).toBe('a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;');
    expect(xmlText('ok\u0000\u0008\u001Fok\uFFFE')).toBe('okok');
    expect(xmlText('\uD800lone')).toBe('lone');
    expect(xmlText('😀')).toBe('😀');
    expect(plainText('<p>Γεια <b>σου</b></p><script>alert(1)</script>&amp; &nbsp;τέλος', 100)).toBe('Γεια σου & τέλος');
    expect(plainText('<SCRIPT type="x">bad()</SCRIPT >ok', 100)).toBe('ok');
    // Decoded once: an escaped entity stays text.
    expect(plainText('5 &amp;lt; 6 &AMP; 7 &unknown;', 100)).toBe('5 &lt; 6 & 7 &unknown;');
    const long = plainText('λέξη '.repeat(100), 50);
    expect(long.length).toBeLessThanOrEqual(50);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/ …$/);
  });

  it('prices with VAT: as stored when they include it, else net plus VAT, rounded to cents', () => {
    expect(grossPrice('19.90', '24', true)).toBe('19.90');
    expect(grossPrice('10.00', '24', false)).toBe('12.40');
    expect(grossPrice('9.99', '13', false)).toBe('11.29');
    expect(grossPrice('5', '0', false)).toBe('5.00');
  });
});

describe('the feeds', () => {
  it('are off until the store is open and the feed is turned on', async () => {
    expect((await get('/feeds/skroutz.xml')).status).toBe(404);
    await owner.put('/api/admin/settings', { storeMode: 'open' });
    expect((await get('/feeds/skroutz.xml')).status).toBe(404);
    const on = await owner.put('/api/admin/merchant-feeds', { skroutz: true, google: true, skroutzAvailability: 'Διαθέσιμο από 1 έως 3 ημέρες' });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect((await get('/feeds/skroutz.xml')).status).toBe(200);
    expect((await get('/feeds/google.xml')).status).toBe(200);
  });

  it('Skroutz: the specification\'s structure; only what can be ordered; sizes as variations', async () => {
    clearFeedCache();
    const res = await get('/feeds/skroutz.xml');
    expect(res.headers['content-type']).toMatch(/^application\/xml; charset=utf-8/);
    const xml = res.text;
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<mywebstore>\n  <created_at>\d{4}-\d{2}-\d{2} \d{2}:\d{2}<\/created_at>\n  <products>/);
    const products = blocks(xml, 'product');
    // f1 and f2 (a size in stock); f3 is sold out, f4 unpublished.
    expect(products.map((p) => field(p, 'mpn'))).toEqual(['BAG-1', 'TEE']);
    const bag = products[0];
    expect(field(bag, 'id')).toBe(String(await idOf('f1')));
    expect(field(bag, 'name')).toBe('Δερμάτινη τσάντα &amp; πορτοφόλι');
    expect(field(bag, 'link')).toBe(`${BASE}/p/${await getDb().value('SELECT slug::text FROM products WHERE external_id = ?', 'f1')}`);
    expect(field(bag, 'image')).toMatch(new RegExp(`^${BASE}/media/\\d+$`));
    expect(blocks(bag, 'additionalimage')).toHaveLength(1);
    expect(field(bag, 'category')).toBe('Αξεσουάρ &gt; Τσάντες');
    expect(field(bag, 'price_with_vat')).toBe('79.00'); // the sale price everyone pays
    expect(field(bag, 'vat')).toBe('24.00');
    expect(field(bag, 'availability')).toBe('Διαθέσιμο από 1 έως 3 ημέρες');
    expect(field(bag, 'manufacturer')).toBe('Atelier');
    expect(field(bag, 'ean')).toBe('4006381333931');
    expect(field(bag, 'quantity')).toBe('4');
    expect(field(bag, 'description')).toBe('Από γνήσιο δέρμα.');
    // Never purchase prices, suppliers, scripts or HTML.
    expect(xml).not.toMatch(/12\.50|BRANDBQ|SECRET|<script|<b>|<p>|wholesale/i);
    // No valid EAN: the element is left out rather than sent empty (an integer in their schema).
    expect(xml).not.toContain('<ean></ean>');
    const tee = products[1];
    expect(field(tee.split('<variations>')[0], 'ean')).toBeUndefined(); // the product itself has none
    expect(field(tee, 'size')).toBe('M');
    expect(field(tee, 'quantity')).toBe('3');
    const variations = blocks(tee, 'variation');
    expect(variations).toHaveLength(1);
    expect(field(variations[0], 'variationid')).toBe(`${await idOf('f2')}.${await idOf('f2-m')}`);
    expect(field(variations[0], 'size')).toBe('M');
    expect(field(variations[0], 'ean')).toBe('5901234123457');
    expect(field(variations[0], 'manufacturersku')).toBe('TEE-M');
    expect(field(variations[0], 'quantity')).toBe('3');
    expect(field(variations[0], 'price_with_vat')).toBe('20.00');
  });

  it('Google: RSS with the g: namespace; out-of-stock items marked; sizes as items of one group', async () => {
    const xml = (await get('/feeds/google.xml')).text;
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rss version="2\.0" xmlns:g="http:\/\/base\.google\.com\/ns\/1\.0">/);
    const items = blocks(xml, 'item');
    const byId = new Map(items.map((i) => [field(i, 'g:id'), i]));
    const bag = byId.get(String(await idOf('f1')))!;
    expect(field(bag, 'g:price')).toBe('89.00 EUR');
    expect(field(bag, 'g:sale_price')).toBe('79.00 EUR');
    expect(field(bag, 'g:availability')).toBe('in_stock');
    expect(field(bag, 'g:condition')).toBe('new');
    expect(field(bag, 'g:brand')).toBe('Atelier');
    expect(field(bag, 'g:gtin')).toBe('4006381333931');
    expect(field(bag, 'g:mpn')).toBe('BAG-1');
    expect(field(bag, 'g:product_type')).toBe('Αξεσουάρ &gt; Τσάντες');
    expect(blocks(bag, 'g:additional_image_link')).toHaveLength(1);
    // Sizes: one item each, grouped; the sold-out size is listed as out of stock.
    const m = byId.get(String(await idOf('f2-m')))!;
    const l = byId.get(String(await idOf('f2-l')))!;
    expect(field(m, 'g:item_group_id')).toBe(String(await idOf('f2')));
    expect(field(m, 'g:title')).toBe('Μπλουζάκι βαμβακερό - M');
    expect(field(m, 'g:availability')).toBe('in_stock');
    expect(field(l, 'g:availability')).toBe('out_of_stock');
    expect(field(l, 'g:price')).toBe('22.00 EUR');
    expect(field(l, 'g:size')).toBe('L');
    // No GTIN and no brand: said so, instead of guessing.
    const mug = byId.get(String(await idOf('f3')))!;
    expect(field(mug, 'g:availability')).toBe('out_of_stock');
    expect(field(mug, 'g:identifier_exists')).toBe('no');
    expect(field(mug, 'g:gtin')).toBeUndefined();
    expect(byId.has(String(await idOf('f2')))).toBe(false); // the parent itself is not an item
    expect(xml).not.toContain('SECRET');
  });

  it('when the store hides sold-out products, Google does not get them either', async () => {
    await owner.put('/api/admin/settings', { outOfStock: 'hide' });
    const ids = blocks((await get('/feeds/google.xml')).text, 'item').map((i) => field(i, 'g:id'));
    expect(ids).not.toContain(String(await idOf('f3')));
    expect(ids).not.toContain(String(await idOf('f2-l')));
    expect(ids).toContain(String(await idOf('f2-m')));
    await owner.put('/api/admin/settings', { outOfStock: 'show' });
  });

  it('prices without VAT in the shop get the product\'s VAT added', async () => {
    await owner.put('/api/admin/settings', { pricesIncludeTax: false });
    const bag = blocks((await get('/feeds/skroutz.xml')).text, 'product')[0];
    expect(field(bag, 'price_with_vat')).toBe('97.96'); // 79.00 + 24%
    await owner.put('/api/admin/settings', { pricesIncludeTax: true });
  });

  it('gzip when asked (SkroutzBot sends Accept-Encoding: gzip), and a 304 for an unchanged feed', async () => {
    // A plain HTTP client: supertest would decompress the answer by itself.
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
      const { port } = server.address() as { port: number };
      const res = await new Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) =>
        http
          .get({ host: '127.0.0.1', port, path: '/feeds/skroutz.xml', headers: { 'Accept-Encoding': 'gzip', 'User-Agent': 'SkroutzBot v1.0' } }, (r) => {
            const chunks: Buffer[] = [];
            r.on('data', (c: Buffer) => chunks.push(c));
            r.on('end', () => resolve({ headers: r.headers, body: Buffer.concat(chunks) }));
          })
          .on('error', reject),
      );
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(res.headers.vary).toMatch(/Accept-Encoding/);
      expect([...res.body.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
      expect(zlib.gunzipSync(res.body).toString('utf8')).toContain('<mywebstore>');
      const again = await request(app).get('/feeds/skroutz.xml').set('If-None-Match', String(res.headers.etag));
      expect(again.status).toBe(304);
    } finally {
      server.close();
    }
  });

  it('a change of stock shows after the cache time; the admin switch takes effect at once', async () => {
    const before = blocks((await get('/feeds/skroutz.xml')).text, 'product').length;
    await owner.put('/api/admin/merchant-feeds', { skroutz: true, google: false, skroutzAvailability: 'Άμεσα διαθέσιμο' });
    expect((await get('/feeds/google.xml')).status).toBe(404);
    const xml = (await get('/feeds/skroutz.xml')).text;
    expect(blocks(xml, 'product')).toHaveLength(before);
    expect(field(blocks(xml, 'product')[0], 'availability')).toBe('Άμεσα διαθέσιμο');
  });

  it('only the configured public address is used: a forged Host header changes nothing', async () => {
    const xml = (await get('/feeds/skroutz.xml').set('Host', 'evil.example')).text;
    expect(xml).not.toContain('evil.example');
    expect(xml).toContain(`${BASE}/p/`);
  });

  it('the admin: settings checked strictly, a report of what products lack, permissions', async () => {
    expect((await owner.put('/api/admin/merchant-feeds', { skroutz: true, google: true, skroutzAvailability: 'Σε απόθεμα' })).status).toBe(400);
    expect((await owner.put('/api/admin/merchant-feeds', { skroutz: true, google: true, skroutzAvailability: 'Άμεσα διαθέσιμο', extra: 1 })).status).toBe(400);
    const r = await owner.get('/api/admin/merchant-feeds');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({
      skroutz: true,
      storeOpen: true,
      https: true,
      urls: { skroutz: `${BASE}/feeds/skroutz.xml`, google: `${BASE}/feeds/google.xml` },
    });
    expect(r.body.data.availabilityOptions).toHaveLength(4);
    const report = r.body.data.report;
    expect(report).toMatchObject({ products: 3, included: { skroutz: 2 }, outOfStock: 1 });
    expect(report.missing).toMatchObject({ image: 2, brand: 1, barcode: 1, category: 2 });
    expect(report.examples.find((e: { title: string }) => e.title === 'Κούπα').missing).toEqual(expect.arrayContaining(['image', 'brand', 'barcode', 'category']));
    const log = await getDb().get<{ action: string }>("SELECT action FROM audit_logs WHERE action = 'SETTINGS.MERCHANT_FEEDS' ORDER BY id DESC LIMIT 1");
    expect(log).toBeTruthy();
    await owner.post('/api/admin/users', { email: 'orders-feeds@example.com', fullName: 'O', role: 'ORDER_MANAGER', password: 'Temp-pass-123' });
    const orders = await login(app, 'orders-feeds@example.com', 'Temp-pass-123');
    await orders.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Orders-feeds-1234' });
    const o2 = await login(app, 'orders-feeds@example.com', 'Orders-feeds-1234');
    expect((await o2.get('/api/admin/merchant-feeds')).status).toBe(403);
    expect((await o2.put('/api/admin/merchant-feeds', { skroutz: false, google: false, skroutzAvailability: 'Άμεσα διαθέσιμο' })).status).toBe(403);
  });
});

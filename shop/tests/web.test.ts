/** robots.txt, sitemap.xml and server-rendered SEO of the storefront pages. */
import { beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { webDist } from '../src/web.js';
import fs from 'node:fs';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  await signed(app, 'post', EVENTS, { events: [upsert(product({ externalId: 'w1', sku: 'WEB 1', name: 'Δερμάτινη τσάντα <b>', sellingPrice: '89.00' }))] });
  const id = await getDb().value<number>("SELECT id FROM products WHERE external_id = 'w1'");
  await owner.post(`/api/admin/products/${id}/publish`);
  await owner.patch(`/api/admin/products/${id}`, { slug: 'dermatini-tsanta', seoDescription: 'Χειροποίητη "τσάντα"' });
});

it('closed store: nothing indexed', async () => {
  expect((await request(app).get('/robots.txt')).text).toBe('User-agent: *\nDisallow: /\n');
  expect((await request(app).get('/sitemap.xml')).text).not.toContain('/p/');
});

it('open store: robots points to the sitemap, which lists published products only', async () => {
  await owner.put('/api/admin/settings', { storeMode: 'open' });
  const robots = (await request(app).get('/robots.txt')).text;
  expect(robots).toContain('Disallow: /admin');
  expect(robots).toMatch(/Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/);
  const map = (await request(app).get('/sitemap.xml')).text;
  expect(map).toContain('/p/dermatini-tsanta</loc>');
});

it.skipIf(!fs.existsSync(`${webDist}/index.html`))('a product page carries its title, escaped description and Product data; private pages are noindex', async () => {
  const page = await request(app).get('/p/dermatini-tsanta');
  expect(page.status).toBe(200);
  expect(page.text).toContain('<title>Δερμάτινη τσάντα &lt;b&gt; | E-shop</title>');
  expect(page.text).toContain('content="Χειροποίητη &quot;τσάντα&quot;"');
  expect(page.text).toContain('"@type":"Product"');
  expect(page.text).toContain('"price":"89.00"');
  expect(page.text).not.toContain('<b>');
  expect((await request(app).get('/p/no-such-product')).status).toBe(404);
  expect((await request(app).get('/checkout')).text).toContain('noindex');
  expect((await request(app).get('/admin/products')).text).toContain('Διαχείριση e-shop');
});

it.skipIf(!fs.existsSync(`${webDist}/index.html`))('every page carries the shop\'s colour, light/dark choice and design from the first paint; the home page its picture for link previews', async () => {
  const before = (await owner.get('/api/admin/appearance')).body.data.appearance;
  expect((await request(app).get('/info/about')).text).toContain('data-template="atelier"');
  expect((await owner.put('/api/admin/appearance', { ...before, accent: '#f5c518', theme: 'dark', template: 'boutique' })).status).toBe(200);
  const home = await request(app).get('/');
  expect(home.text).toContain('<html lang="el" data-default-theme="dark" data-template="boutique" style="--brand:#f5c518;--brand-contrast:#111111">');
  expect(home.text).toContain('<meta property="og:site_name" content="E-shop">');
  expect(home.text).not.toContain('og:image');
  const sharp = (await import('sharp')).default;
  const hero = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#335544' } }).jpeg().toBuffer();
  expect((await owner.raw('/api/admin/site-images/hero', hero)).status).toBe(201);
  expect((await request(app).get('/')).text).toMatch(/<meta property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/site\/hero\?v=\d+">/);
  // A product page keeps its own picture and type.
  expect((await request(app).get('/p/dermatini-tsanta')).text).toContain('<meta property="og:type" content="product">');
  await owner.put('/api/admin/appearance', before);
});

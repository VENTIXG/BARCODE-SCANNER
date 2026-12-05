/**
 * Serves the web pages built in shop-web/dist: the admin (/admin/*) and the storefront (every
 * other public address). Product pages get their title, description, canonical address, Open
 * Graph tags and Product structured data from the server, so search engines and link previews
 * see them without running JavaScript. Also robots.txt and sitemap.xml.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import { publicBase } from './lib/publicUrl.js';
import { getDb } from './db/index.js';
import { getPublic } from './lib/catalog.js';
import { contrastOn, getSettings } from './lib/settings.js';
import { siteImageInfo } from './lib/siteImages.js';
import { buildFeed, type FeedKind } from './lib/merchantFeeds.js';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
export const webDist = path.resolve(process.env.SHOP_WEB_DIST ?? path.join(here, '..', '..', 'shop-web', 'dist'));

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** JSON inside <script>: nothing can close the tag. */
const jsonLd = (o: unknown) => JSON.stringify(o).replace(/</g, '\\u003c');


/** Pages nobody should find through a search engine. */
const PRIVATE = /^\/(admin|cart|checkout|account|order|wishlist)(\/|$)/;

export function mountWeb(app: Express) {
  const indexFile = path.join(webDist, 'index.html');
  const adminFile = path.join(webDist, 'admin.html');

  app.get('/robots.txt', async (req, res) => {
    const s = await getSettings(getDb());
    res.type('text/plain').set('Cache-Control', 'public, max-age=3600');
    if (s.storeMode !== 'open') return res.send('User-agent: *\nDisallow: /\n');
    res.send(['User-agent: *', 'Disallow: /admin', 'Disallow: /cart', 'Disallow: /checkout', 'Disallow: /account', 'Disallow: /order', 'Disallow: /wishlist', 'Disallow: /api/', `Sitemap: ${await publicBase(getDb(), req)}/sitemap.xml`, ''].join('\n'));
  });

  app.get('/sitemap.xml', async (req, res) => {
    const db = getDb();
    const s = await getSettings(db);
    const base = await publicBase(db, req);
    const urls: { loc: string; lastmod?: string }[] = [{ loc: `${base}/` }];
    if (s.storeMode === 'open') {
      const products = await db.all<{ slug: string; updated_at: string }>(
        `SELECT p.slug::text AS slug, p.updated_at FROM products p
          WHERE p.parent_id IS NULL AND p.status = 'PUBLISHED' AND p.wh_status = 'ACTIVE' AND COALESCE(p.price_override, p.wh_selling_price) > 0
          ORDER BY p.id LIMIT 50000`,
      );
      for (const p of products) urls.push({ loc: `${base}/p/${encodeURIComponent(p.slug)}`, lastmod: new Date(p.updated_at).toISOString().slice(0, 10) });
      for (const c of await db.column<string>('SELECT slug::text FROM categories ORDER BY id')) urls.push({ loc: `${base}/c/${encodeURIComponent(c)}` });
      for (const b of await db.column<string>('SELECT slug::text FROM brands ORDER BY id')) urls.push({ loc: `${base}/brand/${encodeURIComponent(b)}` });
    }
    res.type('application/xml').set('Cache-Control', 'public, max-age=3600');
    res.send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
        .map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`)
        .join('\n')}\n</urlset>\n`,
    );
  });

  // Product feeds for Skroutz and Google Merchant Center: only while the store is open and the
  // feed is turned on (Settings → Product feeds). SkroutzBot cannot sign in: the feed holds only
  // what the store shows anyway.
  const feed = (kind: FeedKind) => async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const db = getDb();
      const s = await getSettings(db);
      if (s.storeMode !== 'open' || !s.merchantFeeds[kind]) return res.status(404).type('text/plain').set('Cache-Control', 'no-store').send('This feed is off\n');
      // Only the configured public address: links in a cached feed never follow a request's Host.
      const base = await publicBase(db);
      if (!base) return res.status(404).type('text/plain').set('Cache-Control', 'no-store').send('Set the public address of the shop first\n');
      const built = await buildFeed(db, kind, s, base);
      res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600', ETag: built.etag, Vary: 'Accept-Encoding', 'X-Robots-Tag': 'noindex' });
      if (req.fresh) return res.status(304).end();
      if (/\bgzip\b/i.test(req.get('accept-encoding') ?? '')) return res.set('Content-Encoding', 'gzip').send(built.gzip);
      res.send(zlib.gunzipSync(built.gzip));
    } catch (e) {
      next(e);
    }
  };
  app.get('/feeds/skroutz.xml', feed('skroutz'));
  app.get('/feeds/google.xml', feed('google'));

  if (!fs.existsSync(indexFile)) return; // not built (API-only deployments, tests)
  const indexHtml = fs.readFileSync(indexFile, 'utf8');
  app.use('/assets', express.static(path.join(webDist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  app.use(express.static(webDist, { index: false, maxAge: '1h', extensions: [] }));
  app.get(['/admin', '/admin/{*rest}'], (_req, res) => res.set('Cache-Control', 'no-store').sendFile(adminFile));

  app.get('/{*rest}', async (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/media/')) return next();
    try {
      const db = getDb();
      const s = await getSettings(db);
      const base = await publicBase(db, req);
      let title = s.storeName;
      let description = '';
      let extra = '';
      let status = 200;
      const m = /^\/p\/([^/]+)$/.exec(req.path);
      if (m && s.storeMode === 'open') {
        const p = await getPublic(db, s, decodeURIComponent(m[1]));
        if (!p) status = 404;
        else {
          title = `${p.seo.title} | ${s.storeName}`;
          description = p.seo.description ?? '';
          const url = `${base}/p/${encodeURIComponent(String(p.slug))}`;
          const image = p.images[0] ? `${base}${p.images[0].url}` : null;
          extra =
            `<link rel="canonical" href="${esc(url)}">` +
            `<meta property="og:type" content="product"><meta property="og:title" content="${esc(p.seo.title)}"><meta property="og:url" content="${esc(url)}">` +
            (image ? `<meta property="og:image" content="${esc(image)}">` : '') +
            `<script type="application/ld+json">${jsonLd({
              '@context': 'https://schema.org',
              '@type': 'Product',
              name: p.title,
              sku: p.sku,
              ...(p.barcode && /^\d{13}$/.test(String(p.barcode)) ? { gtin13: p.barcode } : {}),
              ...(p.brand ? { brand: { '@type': 'Brand', name: p.brand.name } } : {}),
              ...(image ? { image } : {}),
              ...(description ? { description } : {}),
              offers: { '@type': 'Offer', url, priceCurrency: 'EUR', price: p.salePrice ?? p.price, availability: p.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' },
            })}</script>`;
        }
      }
      const noindex = s.storeMode !== 'open' || PRIVATE.test(req.path) || status === 404;
      // The home page's picture for link previews (Appearance), when there is one.
      if (req.path === '/' && !extra) {
        const hero = (await siteImageInfo(db)).hero;
        extra = `<meta property="og:type" content="website"><meta property="og:title" content="${esc(s.storeName)}">` + (hero ? `<meta property="og:image" content="${esc(base + hero.url)}">` : '');
      }
      const head =
        `<title>${esc(title)}</title>` +
        (description ? `<meta name="description" content="${esc(description)}"><meta property="og:description" content="${esc(description)}">` : '') +
        (noindex ? '<meta name="robots" content="noindex, nofollow">' : '') +
        `<meta property="og:site_name" content="${esc(s.storeName)}">` +
        extra;
      // The shop's colour, light/dark choice and design on <html> itself: the first paint is already right.
      const look = s.appearance;
      const htmlTag = `<html lang="el" data-default-theme="${esc(look.theme)}" data-template="${esc(look.template)}" style="--brand:${esc(look.accent)};--brand-contrast:${contrastOn(look.accent)}">`;
      res
        .status(status)
        .set('Cache-Control', 'no-cache')
        .type('html')
        .send(indexHtml.replace(/<title>[^<]*<\/title>\s*<!--seo-->/, head).replace('<html lang="el">', htmlTag));
    } catch (e) {
      next(e);
    }
  });
}

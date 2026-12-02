import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { getDb } from './db/index.js';
import { variantFor } from './lib/thumbnails.js';
import { SITE_IMAGES, siteImageFor, type SiteImage } from './lib/siteImages.js';
import { appVersion } from './lib/backup.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { requireAdmin } from './middleware/auth.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { integrationRouter } from './routes/integration.js';
import { storeRouter } from './routes/store.js';
import { mountWeb } from './web.js';
import { shopperRouter } from './routes/shopper.js';
import { paymentsRouter } from './routes/payments.js';
import { commerceRouter } from './routes/adminCommerce.js';
import { importsRouter } from './routes/imports.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  // A ceiling per address for every request (sign-in, checkout and the warehouse API have lower ones).
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: config.requestsPerMinute,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skip: (req) => req.path === '/health',
      message: { error: { message: 'Too many requests: try again in a minute', code: 'RATE_LIMITED' } },
    }),
  );
  // Everything the pages use is served from the shop itself (fonts included): no other origin.
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'self'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: config.isProduction ? [] : null,
        },
      },
    }),
  );
  // A request id on every answer and log line, so a warehouse event can be traced end to end.
  app.use((req, res, next) => {
    const given = req.get('x-request-id') ?? req.get('x-warehouse-request-id');
    res.setHeader('x-request-id', given && /^[A-Za-z0-9._:-]{8,100}$/.test(given) ? given : crypto.randomUUID());
    next();
  });

  // The version too: the server tool (eshop) waits for the new version to answer after an update.
  app.get('/health', async (_req, res) => {
    try {
      await getDb().value('SELECT 1');
      res.json({ ok: true, database: 'ok', version: appVersion });
    } catch {
      res.status(503).json({ ok: false, database: 'unavailable', version: appVersion });
    }
  });

  // Machine-to-machine: parses (and signs over) its own body.
  app.use('/api/v1/integrations/warehouse', integrationRouter);
  // Payment provider webhooks: signed over their raw body.
  app.use('/api/v1/payments', paymentsRouter);

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Public store API: readable from the storefront's origin(s) only (CORS), no cookies.
  app.use('/api/v1/store', (req, res, next) => {
    const origin = req.get('origin');
    if (origin && config.storeOrigins.includes(origin)) {
      res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE', 'Access-Control-Allow-Headers': 'content-type, x-shop-csrf', 'Access-Control-Allow-Credentials': 'true' });
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use('/api/v1/store', storeRouter);
  app.use('/api/v1/store', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, shopperRouter);

  app.get('/media/:id', async (req, res, next) => {
    try {
      const n = Number(req.params.id);
      if (!Number.isSafeInteger(n) || n <= 0 || n > 2_147_483_647) return res.status(404).end();
      const db = getDb();
      // Only images of products that are on the public site.
      const pub = await db.get<{ content_type: string; variants_at: string | null }>(
        `SELECT im.content_type, im.variants_at FROM product_images im JOIN products p ON p.id = im.product_id
          WHERE im.id = ? AND p.status = 'PUBLISHED' AND p.wh_status = 'ACTIVE'`,
        n,
      );
      if (!pub) return res.status(404).end();
      // ?w=640: the smallest smaller copy at least that wide (lib/thumbnails.ts), else the original.
      const wanted = Number(req.query.w);
      if (Number.isInteger(wanted) && wanted > 0 && wanted <= 4000) {
        const v = await variantFor(db, n, wanted);
        if (v) {
          res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff' });
          return res.send(Buffer.from(v.data));
        }
      }
      const img = await db.get<{ data: Uint8Array }>('SELECT data FROM product_images WHERE id = ?', n);
      // A copy still being made: the original for now, kept only briefly under this address.
      const waiting = req.query.w !== undefined && !pub.variants_at;
      res.set({
        'Content-Type': pub.content_type,
        'Cache-Control': waiting ? 'public, max-age=60' : 'public, max-age=604800, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.send(Buffer.from(img!.data));
    } catch (e) {
      next(e);
    }
  });

  // The shop's logo and home picture (lib/siteImages.ts): public, like the shop's sign.
  app.get('/site/:kind', async (req, res, next) => {
    try {
      const kind = req.params.kind;
      if (!SITE_IMAGES.includes(kind as SiteImage)) return res.status(404).end();
      const wanted = Number(req.query.w);
      const img = await siteImageFor(getDb(), kind as SiteImage, Number.isInteger(wanted) && wanted > 0 && wanted <= 4000 ? wanted : null);
      if (!img) return res.status(404).set('Cache-Control', 'no-store').end();
      // The address carries the version: an old one is answered, but not kept long.
      const current = req.query.v === img.version;
      res.set({
        'Content-Type': 'image/webp',
        'Cache-Control': current ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      res.send(Buffer.from(img.data));
    } catch (e) {
      next(e);
    }
  });

  app.use('/api/admin/auth', authRouter);
  app.use('/api/admin', requireAdmin, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, adminRouter, commerceRouter, importsRouter);

  app.use('/api', notFoundHandler);
  mountWeb(app);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

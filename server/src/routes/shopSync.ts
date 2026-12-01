import { Router } from 'express';
import { getDb } from '../db/index.js';
import { actorOf } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { z } from 'zod';
import { badRequest } from '../lib/errors.js';
import {
  requestFullSync,
  retryNow,
  saveConnection,
  ShopConnectionError,
  shopSyncConfigured,
  shopSyncStatus,
  syncNow,
  testConnection,
} from '../lib/shopSync.js';

/** The e-shop connection, for administrators: state, send now, retry, full comparison. */
export const shopSyncRouter = Router();

shopSyncRouter.get('/', async (_req, res) => {
  res.json({ data: await shopSyncStatus() });
});

shopSyncRouter.post('/sync', async (_req, res) => {
  const round = shopSyncConfigured() ? await syncNow() : null;
  res.json({ data: { round, status: await shopSyncStatus() } });
});

shopSyncRouter.post('/retry', async (_req, res) => {
  await retryNow();
  const round = shopSyncConfigured() ? await syncNow() : null;
  res.json({ data: { round, status: await shopSyncStatus() } });
});

shopSyncRouter.post('/full-sync', async (req, res) => {
  const actor = actorOf(req);
  await requestFullSync();
  await audit(getDb(), actor, {
    action: 'SHOP_SYNC.FULL',
    entityType: 'system',
    description: `${actor.username} asked for a full comparison of the products with the e-shop.`,
  });
  const round = shopSyncConfigured() ? await syncNow() : null;
  res.status(202).json({ data: { round, status: await shopSyncStatus() } });
});

const connectionBody = z
  .object({
    url: z.string().trim().min(1).max(300),
    keyId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Key ids have letters, digits, - and _'),
    secret: z.string().trim().max(300).nullish(),
  })
  .strict();

const asHttp = (e: unknown) => (e instanceof ShopConnectionError ? badRequest(e.message, e.code) : e);

/** Check an address, key and secret against the shop without saving them. */
shopSyncRouter.post('/test', async (req, res) => {
  const body = connectionBody.parse(req.body);
  try {
    res.json({ data: await testConnection(body) });
  } catch (e) {
    throw asHttp(e);
  }
});

/** Save the connection and start sending (everything not yet sent goes first). */
shopSyncRouter.put('/connection', async (req, res) => {
  const actor = actorOf(req);
  const body = connectionBody.parse(req.body);
  try {
    await testConnection(body);
    await saveConnection(body);
  } catch (e) {
    throw asHttp(e);
  }
  await audit(getDb(), actor, { action: 'SHOP_SYNC.CONNECT', entityType: 'system', description: `${actor.username} connected the e-shop at ${body.url}.` });
  res.json({ data: await shopSyncStatus() });
});

shopSyncRouter.delete('/connection', async (req, res) => {
  const actor = actorOf(req);
  try {
    await saveConnection(null);
  } catch (e) {
    throw asHttp(e);
  }
  await audit(getDb(), actor, { action: 'SHOP_SYNC.DISCONNECT', entityType: 'system', description: `${actor.username} disconnected the e-shop.` });
  res.json({ data: await shopSyncStatus() });
});

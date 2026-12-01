import { Router } from 'express';
import { getDb } from '../db/index.js';
import { actorOf } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { requestFullSync, retryNow, shopSyncConfigured, shopSyncStatus, syncNow } from '../lib/shopSync.js';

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

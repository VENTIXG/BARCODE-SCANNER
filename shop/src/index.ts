import http from 'node:http';
import { config } from './config.js';
import { closeDb, getDb, initDb } from './db/index.js';
import { createApp } from './app.js';
import { ensureFirstAdmin } from './lib/users.js';

await initDb();
await ensureFirstAdmin(getDb());
const server = http.createServer(createApp());
server.listen(config.port, () => console.log(`[shop] listening on http://localhost:${config.port} (${config.env})`));
if (!config.warehouseKeys.size) console.warn('[shop] WAREHOUSE_KEYS is not set: the warehouse cannot send changes yet.');

// Unpaid orders past their hold: cancelled, stock released (every minute).
const { expireReservations } = await import('./lib/orders.js');
const sweep = setInterval(() => {
  expireReservations(getDb())
    .then((n) => n && console.log(`[shop] ${n} unpaid order(s) expired, stock released`))
    .catch((e) => console.error('[shop] expiry failed', (e as Error).message));
}, 60_000);
sweep.unref();

// Automatic feeds whose time has come, and images imports asked for.
const { runDueFeeds } = await import('./lib/feeds.js');
const { processImageJobs } = await import('./lib/imageJobs.js');
let busy = false;
const background = setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    for (const r of await runDueFeeds()) if (r.status === 'failed') console.error('[shop] feed failed:', r.error);
    await processImageJobs(20);
  } catch (e) {
    console.error('[shop] background job failed', (e as Error).message);
  } finally {
    busy = false;
  }
}, 30_000);
background.unref();

// E-mail waiting to be sent (written with the order that caused it): every few seconds.
const { processEmailQueue } = await import('./lib/email.js');
let mailing = false;
const mail = setInterval(async () => {
  if (mailing) return;
  mailing = true;
  try {
    const r = await processEmailQueue(getDb());
    if (r.failed) console.error(`[shop] ${r.failed} e-mail(s) could not be sent (see Notifications)`);
  } catch (e) {
    console.error('[shop] e-mail queue failed', (e as Error).message);
  } finally {
    mailing = false;
  }
}, 5_000);
mail.unref();

const stop = () => {
  server.close(() => closeDb().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

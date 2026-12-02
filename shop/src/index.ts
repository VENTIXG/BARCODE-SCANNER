import http from 'node:http';
import { config } from './config.js';
import { closeDb, getDb, initDb } from './db/index.js';
import { createApp } from './app.js';
import { ensureFirstAdmin } from './lib/users.js';

await initDb();
await ensureFirstAdmin(getDb());
const server = http.createServer(createApp());
server.listen(config.port, () => console.log(`[shop] listening on http://localhost:${config.port} (${config.env})`));
if (!config.warehouseKeys.size && !(await getDb().value('SELECT 1 FROM integration_keys WHERE revoked_at IS NULL')))
  console.warn('[shop] No warehouse key yet: create one in the admin (Warehouse sync → New key) and enter it in the warehouse app.');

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

// Smaller copies of new product images (lib/thumbnails.ts): every few seconds, a few at a time.
const { processThumbnails } = await import('./lib/thumbnails.js');
let resizing = false;
const thumbnails = setInterval(async () => {
  if (resizing) return;
  resizing = true;
  try {
    await processThumbnails(5);
  } catch (e) {
    console.error('[shop] image copies failed', (e as Error).message);
  } finally {
    resizing = false;
  }
}, 3_000);
thumbnails.unref();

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

// A backup every day (lib/backup.ts); a failure is told to the owner, once a day at most.
const { backupDir, backupDue, runBackup } = await import('./lib/backup.js');
const { notify } = await import('./lib/email.js');
if (!backupDir()) console.warn('[shop] SHOP_BACKUP_DIR is not set: no automatic backups.');
const dailyBackup = async () => {
  try {
    if (!backupDue()) return;
    const f = await runBackup(getDb(), 'auto');
    console.log(`[shop] backup ${f.name} (${Math.round(f.size / 1024)} KB)`);
  } catch (e) {
    const message = (e as Error).message;
    console.error('[shop] backup failed', message);
    const db = getDb();
    if (!(await db.value("SELECT 1 FROM notifications WHERE type = 'BACKUP_FAILED' AND created_at > now() - interval '1 day'").catch(() => null)))
      await notify(db, 'BACKUP_FAILED', `Το αυτόματο αντίγραφο ασφαλείας απέτυχε: ${message}`).catch(() => {});
  }
};
setTimeout(() => void dailyBackup(), 60_000).unref();
setInterval(() => void dailyBackup(), 30 * 60_000).unref();

// Copies of the backups in cloud storage, when the server has S3_* settings (lib/offsite.ts).
const { offsiteSettings, startOffsiteSync } = await import('./lib/offsite.js');
if (offsiteSettings()) {
  startOffsiteSync();
  console.log('[shop] backups are also copied to cloud storage');
}

const stop = () => {
  server.close(() => closeDb().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

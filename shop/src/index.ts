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

const stop = () => {
  server.close(() => closeDb().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

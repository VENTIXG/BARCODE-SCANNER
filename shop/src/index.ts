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

const stop = () => {
  server.close(() => closeDb().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

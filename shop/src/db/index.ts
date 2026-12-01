import fs from 'node:fs';
import { config } from '../config.js';
import { migrations } from './migrations.js';
import { openPglite, openPostgres, type Database } from './sql.js';

export type { Database, Sql } from './sql.js';

export async function connect(url = config.databaseUrl, pgliteDir = config.pgliteDir): Promise<Database> {
  if (/^postgres(ql)?:\/\//i.test(url)) return openPostgres(url);
  if (url === 'memory://') return openPglite();
  if (url) throw new Error('SHOP_DATABASE_URL must start with postgres:// (or be memory:// for tests)');
  if (config.isProduction) throw new Error('SHOP_DATABASE_URL is required in production (a PostgreSQL server)');
  if (!pgliteDir) throw new Error('Set SHOP_DATABASE_URL, or SHOP_DATA_DIR for a development database');
  fs.mkdirSync(pgliteDir, { recursive: true });
  return openPglite(pgliteDir);
}

export async function migrate(db: Database) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const applied = new Set(await db.column<number>('SELECT version FROM schema_migrations'));
  const newest = Math.max(0, ...applied);
  const known = Math.max(...migrations.map((m) => m.version));
  if (newest > known) throw new Error(`This database was upgraded by a newer version of the shop (schema ${newest}; this version knows up to ${known}).`);
  const pending = migrations.filter((m) => !applied.has(m.version)).sort((a, b) => a.version - b.version);
  if (!pending.length) return;
  await db.tx(async (t) => {
    for (const m of pending) {
      await t.exec(m.sql);
      await t.run('INSERT INTO schema_migrations (version, name) VALUES (?, ?)', m.version, m.name);
    }
  });
}

let db: Database | null = null;

export async function initDb(): Promise<Database> {
  if (db) return db;
  const opened = await connect();
  try {
    await migrate(opened);
  } catch (e) {
    await opened.close().catch(() => {});
    throw e;
  }
  db = opened;
  return db;
}

export function getDb(): Database {
  if (!db) throw new Error('Database not initialised: call initDb() first');
  return db;
}

export async function closeDb() {
  const d = db;
  db = null;
  await d?.close();
}

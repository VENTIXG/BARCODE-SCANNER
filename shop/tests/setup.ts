import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll } from 'vitest';

process.env.SHOP_JWT_SECRET = 'test-shop-jwt-secret-0123456789abcdef';
process.env.WAREHOUSE_KEYS = 'wh-test:test-secret-0123456789abcdefghijklmnop,wh-next:next-secret-0123456789abcdefghijklmno';
process.env.SHOP_ADMIN_EMAIL = 'owner@example.com';
process.env.SHOP_ADMIN_PASSWORD = 'Owner-Passw0rd';

// Shop database: the built-in PostgreSQL in memory; with TEST_DATABASE_URL (a PostgreSQL
// server, as in production) every test file gets a new database there, dropped at the end.
const server = process.env.TEST_DATABASE_URL?.trim();
if (server) {
  const name = `shop_test_${crypto.randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(server);
  url.pathname = `/${name}`;
  process.env.SHOP_DATABASE_URL = url.toString();
  afterAll(async () => {
    const { closeDb } = await import('../src/db/index.js');
    await closeDb();
    const c = new pg.Client({ connectionString: server });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await c.end();
  });
} else {
  process.env.SHOP_DATABASE_URL = 'memory://';
}

// The warehouse (the real server, for the end-to-end tests): its own throw-away database.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-wh-test-'));
process.env.DATABASE_URL = 'memory://';
process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'admin123';

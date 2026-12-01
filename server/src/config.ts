import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src or server/dist -> server/
const serverRoot = path.resolve(here, '..');

const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(serverRoot, 'data'));
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });

/**
 * JWT secret: taken from the environment, otherwise generated once and
 * persisted in the data directory so sessions survive restarts.
 */
function resolveJwtSecret(): string {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(dataDir, '.jwt-secret');
  const secret = crypto.randomBytes(48).toString('hex');
  try {
    // Created only if absent ('wx'): two processes starting together never overwrite each other's.
    fs.writeFileSync(file, secret, { mode: 0o600, flag: 'wx' });
    return secret;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return fs.readFileSync(file, 'utf8').trim();
  }
}

/** Version from server/package.json (bumped together with the root package.json). */
export const appVersion: string = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(serverRoot, 'package.json'), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT ?? 4000),
  /** Requests per minute from one address before it is told to slow down (RATE_LIMIT_PER_MINUTE). */
  requestsPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE) || 20_000,
  dataDir,
  uploadsDir: path.join(dataDir, 'uploads'),
  /**
   * PostgreSQL server: postgres://user:password@host:5432/database (Docker servers, hosted databases).
   * Empty: PostgreSQL inside the app (PGlite) with its files in pgliteDir. memory:// keeps it in memory (tests).
   */
  databaseUrl: process.env.DATABASE_URL?.trim() ?? '',
  pgliteDir: path.join(dataDir, 'pgdata'),
  /** SQLite database of versions up to 1.2: copied into PostgreSQL once, then left untouched. */
  legacyDbFile: process.env.DB_FILE ?? path.join(dataDir, 'inventory.db'),
  jwtSecret: resolveJwtSecret(),
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),
  /** Set COOKIE_SECURE=true when the app is served over HTTPS. */
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  /** Number of reverse proxies in front of the app (for correct client IPs). */
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  clientDist: path.resolve(serverRoot, '..', 'client', 'dist'),
  /** Server deployments: refuse to create the first admin with a default password. */
  requireAdminPassword: process.env.REQUIRE_ADMIN_PASSWORD === 'true',
  /**
   * E-shop connection (lib/shopSync.ts): the shop's address and the key pair the shop issued.
   * All three set: product, stock and price changes are sent to the shop. Empty: no shop.
   */
  shopSync: {
    url: (process.env.SHOP_SYNC_URL ?? '').trim().replace(/\/+$/, ''),
    keyId: (process.env.SHOP_SYNC_KEY_ID ?? '').trim(),
    secret: (process.env.SHOP_SYNC_SECRET ?? '').trim(),
    /** Seconds between checks for changes when nothing announced one. */
    intervalSeconds: Number(process.env.SHOP_SYNC_INTERVAL ?? 15),
    /** Plain http:// is refused except to this computer, unless explicitly allowed (tests, private networks). */
    allowHttp: process.env.SHOP_SYNC_ALLOW_HTTP === 'true',
  },
};

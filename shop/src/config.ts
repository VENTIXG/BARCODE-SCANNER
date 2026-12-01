import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Configuration from the environment. Secrets (database password, JWT secret, warehouse keys)
 * are only read from the environment, never stored in the code or the database.
 */
const env = process.env;
const isProduction = env.NODE_ENV === 'production';

/** WAREHOUSE_KEYS="key-id:secret[,key-id-2:secret-2]": two keys at once allow rotation without downtime. */
export function parseKeys(raw: string | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  for (const part of (raw ?? '').split(',')) {
    const i = part.indexOf(':');
    if (i <= 0) continue;
    const id = part.slice(0, i).trim();
    const secret = part.slice(i + 1).trim();
    if (id && secret.length >= 32) keys.set(id, secret);
  }
  return keys;
}

function jwtSecret() {
  if (env.SHOP_JWT_SECRET && env.SHOP_JWT_SECRET.length >= 32) return env.SHOP_JWT_SECRET;
  if (isProduction) throw new Error('SHOP_JWT_SECRET (at least 32 characters) is required in production');
  // Development: generated once and kept in the data folder, so sessions and the secrets
  // stored in the admin survive a restart.
  if (env.SHOP_DATA_DIR) {
    const file = path.join(env.SHOP_DATA_DIR, '.jwt-secret');
    try {
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      fs.mkdirSync(env.SHOP_DATA_DIR, { recursive: true });
      const secret = crypto.randomBytes(48).toString('hex');
      fs.writeFileSync(file, secret, { mode: 0o600 });
      return secret;
    }
  }
  return crypto.randomBytes(48).toString('hex');
}

export const config = {
  env: env.NODE_ENV ?? 'development',
  isProduction,
  port: Number(env.SHOP_PORT ?? env.PORT ?? 4100),
  /** Requests per minute from one address before it is told to slow down. */
  requestsPerMinute: Number(env.SHOP_RATE_LIMIT_PER_MINUTE) || 3000,
  /** postgres://... ; memory:// (tests); or a folder for the built-in PostgreSQL (development). */
  databaseUrl: (env.SHOP_DATABASE_URL ?? '').trim(),
  pgliteDir: env.SHOP_DATA_DIR ? `${env.SHOP_DATA_DIR}/pgdata` : '',
  jwtSecret: jwtSecret(),
  sessionHours: Number(env.SHOP_SESSION_HOURS ?? 8),
  cookieSecure: env.SHOP_COOKIE_SECURE === 'true' || isProduction,
  trustProxy: Number(env.SHOP_TRUST_PROXY ?? 0),
  warehouseKeys: parseKeys(env.WAREHOUSE_KEYS),
  /** Allowed difference between the warehouse's clock and ours, for signed requests. */
  signatureToleranceSeconds: Number(env.WAREHOUSE_SIGNATURE_TOLERANCE ?? 300),
  /** Public site origin(s) allowed to call the store API from a browser (CORS). */
  storeOrigins: (env.SHOP_STORE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  /** The first administrator (created once, when there are no users). */
  initialAdmin: { email: (env.SHOP_ADMIN_EMAIL ?? '').trim(), password: env.SHOP_ADMIN_PASSWORD ?? '' },
};

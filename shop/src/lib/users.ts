import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import type { Sql } from '../db/sql.js';

/**
 * The first administrator, only when there are no users. Production: SHOP_ADMIN_EMAIL and
 * SHOP_ADMIN_PASSWORD are required (no default credentials). Development without them: a
 * random password is printed once and must be changed at the first sign-in.
 */
export async function ensureFirstAdmin(t: Sql, log = console.log) {
  if ((await t.value<number>('SELECT COUNT(*) FROM users')) ?? 0) return null;
  let { email, password } = config.initialAdmin;
  let temporary = false;
  if (!email || !password) {
    if (config.isProduction) {
      log('[shop] No administrator yet: set SHOP_ADMIN_EMAIL and SHOP_ADMIN_PASSWORD, or run "npm run create-admin -w shop".');
      return null;
    }
    email ||= 'admin@localhost';
    password = crypto.randomBytes(12).toString('base64url');
    temporary = true;
  }
  if (password.length < 10) throw new Error('SHOP_ADMIN_PASSWORD must have at least 10 characters');
  const hash = await bcrypt.hash(password, 12);
  await t.run(
    "INSERT INTO users (email, full_name, role, password_hash, must_change_password) VALUES (?, 'Administrator', 'SUPER_ADMIN', ?, ?)",
    email,
    hash,
    temporary,
  );
  if (temporary) log(`[shop] Development administrator: ${email} / ${password} (change it at the first sign-in)`);
  return email;
}

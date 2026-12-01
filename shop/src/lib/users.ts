import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import type { Sql } from '../db/sql.js';

/**
 * The first administrator, only when there are no users. Production: SHOP_ADMIN_EMAIL and
 * SHOP_ADMIN_PASSWORD are required (no default credentials). Development without them: a
 * random password, written to a file only this account can read (never to the log), that must
 * be changed at the first sign-in.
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
  if (temporary) {
    const dir = process.env.SHOP_DATA_DIR?.trim() || fs.mkdtempSync(path.join(os.tmpdir(), 'shop-admin-'));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'first-admin-password.txt');
    fs.writeFileSync(file, `${email}\n${password}\n`, { mode: 0o600 });
    log(`[shop] Development administrator: ${email}. The temporary password is in ${file} (change it at the first sign-in).`);
  }
  return email;
}

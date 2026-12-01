/**
 * Secrets the owner enters in the admin (warehouse integration keys, the SMTP password) are
 * stored encrypted (AES-256-GCM). The key is SHOP_SECRETS_KEY, or derived from SHOP_JWT_SECRET
 * when that is not set. Changing the key makes stored secrets unreadable: they are then
 * entered again (integration keys re-created), and nothing else is lost.
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import type { Sql } from '../db/sql.js';

let cached: Buffer | null = null;
function key(): Buffer {
  if (cached) return cached;
  const own = process.env.SHOP_SECRETS_KEY?.trim();
  cached = own
    ? crypto.createHash('sha256').update(own).digest()
    : Buffer.from(crypto.hkdfSync('sha256', config.jwtSecret, 'eshop', 'stored-secrets-v1', 32));
  return cached;
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

/** null when the value cannot be read with the current key (it was stored with another). */
export function decrypt(stored: string): string | null {
  try {
    if (!stored.startsWith('v1:')) return null;
    const raw = Buffer.from(stored.slice(3), 'base64');
    // The full 16-byte tag, always: a shortened tag would be easier to forge.
    if (raw.length < 28) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export async function getSecret(t: Sql, name: string): Promise<string | null> {
  const v = await t.value<string>('SELECT value_enc FROM secrets WHERE name = ?', name);
  return v ? decrypt(v) : null;
}

export async function setSecret(t: Sql, name: string, value: string | null) {
  if (value == null || value === '') await t.run('DELETE FROM secrets WHERE name = ?', name);
  else
    await t.run(
      'INSERT INTO secrets (name, value_enc) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value_enc = EXCLUDED.value_enc, updated_at = now()',
      name,
      encrypt(value),
    );
}

export const hasSecret = async (t: Sql, name: string) => Boolean(await t.value('SELECT 1 FROM secrets WHERE name = ?', name));

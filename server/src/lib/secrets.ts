/**
 * Secrets kept in the database (the authenticator secrets of two-step sign-in) are encrypted
 * (AES-256-GCM, full 16-byte tag). The key is SECRETS_KEY, or derived from the JWT secret when
 * that is not set (it is generated once and kept in the data folder). A changed key makes them
 * unreadable: two-step sign-in is then set up again (reset-password on the server turns it off).
 */
import crypto from 'node:crypto';
import { config } from '../config.js';

let cached: Buffer | null = null;
function key(): Buffer {
  if (cached) return cached;
  const own = process.env.SECRETS_KEY?.trim();
  cached = own
    ? crypto.createHash('sha256').update(own).digest()
    : Buffer.from(crypto.hkdfSync('sha256', config.jwtSecret, 'warehouse-ims', 'stored-secrets-v1', 32));
  return cached;
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

/** null when the value cannot be read with the current key. */
export function decrypt(stored: string): string | null {
  try {
    if (!stored.startsWith('v1:')) return null;
    const raw = Buffer.from(stored.slice(3), 'base64');
    if (raw.length < 28) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

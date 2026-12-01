import type { Request } from 'express';
import type { Sql } from '../db/sql.js';
import { getSettings } from './settings.js';

/**
 * The shop's public address (https://shop.example.com): SHOP_PUBLIC_URL, else the one set in
 * the admin, else (when answering a request) the address it came to. Used in e-mails, payment
 * pages, the sitemap and the warehouse connection instructions.
 */
export async function publicBase(t: Sql, req?: Request): Promise<string> {
  const env = (process.env.SHOP_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (env) return env;
  const saved = (await getSettings(t)).publicUrl.trim().replace(/\/+$/, '');
  if (saved) return saved;
  return req ? `${req.protocol}://${req.get('host')}` : '';
}

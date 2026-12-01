/**
 * Machine-to-machine authentication of the warehouse (and any other system holding a key):
 *
 *   X-Warehouse-Key-Id      which key (WAREHOUSE_KEYS; two at once during a rotation)
 *   X-Warehouse-Timestamp   Unix seconds; refused if more than the tolerance away from our clock
 *   X-Warehouse-Request-Id  unique per request; a request id is accepted once (replay protection)
 *   X-Warehouse-Signature   v1=hex(HMAC-SHA256(secret, timestamp + "." + request id + "." + raw body))
 *
 * The comparison is constant-time. Nothing about the key is ever sent to a browser.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { HttpError, unauthorized } from '../lib/errors.js';
import { decrypt } from '../lib/secrets.js';

export interface SignedRequest extends Request {
  rawBody?: Buffer;
  integration?: { keyId: string; requestId: string };
}

export function sign(secret: string, timestamp: string, requestId: string, body: string | Buffer) {
  return `v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${requestId}.`).update(body).digest('hex')}`;
}

/** A key from the environment (WAREHOUSE_KEYS) or one created in the admin and not revoked. */
async function secretFor(keyId: string): Promise<string | null> {
  const fromEnv = config.warehouseKeys.get(keyId);
  if (fromEnv) return fromEnv;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(keyId)) return null;
  const row = await getDb().get<{ secret_enc: string }>('SELECT secret_enc FROM integration_keys WHERE id = ? AND revoked_at IS NULL', keyId);
  if (!row) return null;
  const secret = decrypt(row.secret_enc);
  if (secret)
    await getDb().run("UPDATE integration_keys SET last_used_at = now() WHERE id = ? AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')", keyId);
  return secret;
}

export async function requireSignature(req: SignedRequest, _res: Response, next: NextFunction) {
  try {
    const keyId = req.get('x-warehouse-key-id') ?? '';
    const timestamp = req.get('x-warehouse-timestamp') ?? '';
    const requestId = req.get('x-warehouse-request-id') ?? '';
    const signature = req.get('x-warehouse-signature') ?? '';
    const secret = await secretFor(keyId);
    if (!secret) throw unauthorized('Unknown integration key', 'BAD_KEY');
    if (!/^\d{9,11}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > config.signatureToleranceSeconds)
      throw unauthorized('Timestamp missing or outside the allowed window (check the clock)', 'BAD_TIMESTAMP');
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(requestId)) throw unauthorized('Request id missing or invalid', 'BAD_REQUEST_ID');
    const expected = Buffer.from(sign(secret, timestamp, requestId, req.rawBody ?? Buffer.alloc(0)));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw unauthorized('Invalid signature', 'BAD_SIGNATURE');
    // Accepted once: a captured request sent again is refused.
    const fresh = await getDb().run('INSERT INTO sync_requests (request_id, key_id) VALUES (?, ?) ON CONFLICT DO NOTHING', requestId, keyId);
    if (!fresh.changes) throw new HttpError(409, 'This request was already received', 'REPLAY');
    // Old request ids are only needed while their timestamp is inside the window.
    if (Math.random() < 0.01) await getDb().run("DELETE FROM sync_requests WHERE received_at < now() - interval '1 day'");
    // Heartbeat: the shop knows whether the warehouse (the owner of stock) is reachable.
    await getDb().run(
      "INSERT INTO integration_state (key, value) VALUES ('warehouse_last_seen', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
      new Date().toISOString(),
    );
    req.integration = { keyId, requestId };
    next();
  } catch (e) {
    next(e);
  }
}

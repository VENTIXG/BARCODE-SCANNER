import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { sign } from '../src/middleware/integrationAuth.js';

export const KEY = { id: 'wh-test', secret: 'test-secret-0123456789abcdefghijklmnop' };

/** A signed request to the integration API, as the warehouse sends it. */
export function signed(app: Express, method: 'post' | 'patch' | 'delete', path: string, body: unknown, opts: { key?: typeof KEY; timestamp?: number; requestId?: string; tamper?: boolean } = {}) {
  const key = opts.key ?? KEY;
  const raw = JSON.stringify(body);
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const rid = opts.requestId ?? crypto.randomUUID();
  const sent = opts.tamper ? raw.replace('"quantity":', '"quantity": ') : raw;
  return request(app)
    [method](path)
    .set('content-type', 'application/json')
    .set('x-warehouse-key-id', key.id)
    .set('x-warehouse-timestamp', ts)
    .set('x-warehouse-request-id', rid)
    .set('x-warehouse-signature', sign(key.secret, ts, rid, raw))
    .send(sent);
}

export const EVENTS = '/api/v1/integrations/warehouse/events';

let v = BigInt(Date.now()) * 1000n;
export const nextVersion = () => String(++v);

export const product = (over: Record<string, unknown> = {}) => ({
  externalId: '1',
  sku: 'ABC 123',
  barcode: '0012345678905',
  name: 'Premium Product Black',
  description: 'Premium Product Black',
  category: 'Ρούχα',
  supplier: 'BRANDBQ',
  unit: 'pcs',
  status: 'ACTIVE',
  purchasePrice: '12.5000',
  sellingPrice: '19.90',
  quantity: 15,
  ...over,
});

export const upsert = (p: Record<string, unknown>, id = `e-${crypto.randomUUID()}`, version = nextVersion()) => ({ id, type: 'product.updated', version, product: p });

/** A signed-in admin agent (with the CSRF header on every request). */
export async function login(app: Express, email: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/admin/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    agent,
    get: (p: string) => agent.get(p),
    post: (p: string, b?: unknown) => agent.post(p).set('x-shop-csrf', '1').send(b as object),
    patch: (p: string, b?: unknown) => agent.patch(p).set('x-shop-csrf', '1').send(b as object),
    put: (p: string, b?: unknown) => agent.put(p).set('x-shop-csrf', '1').send(b as object),
    del: (p: string) => agent.delete(p).set('x-shop-csrf', '1'),
    raw: (p: string, data: Buffer) => agent.post(p).set('x-shop-csrf', '1').set('content-type', 'application/octet-stream').send(data),
  };
}

/** A 1x1 PNG. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

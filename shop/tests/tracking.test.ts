/** Courier tracking links (lib/tracking.ts) and the shipping method fields that hold them. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { trackingLink, trackingTemplate } from '../src/lib/tracking.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { login } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
});

describe('tracking links', () => {
  it('the number goes where {tracking} is, encoded', () => {
    expect(trackingLink('https://c.example/t/{tracking}', 'AB 12/3')).toBe('https://c.example/t/AB%2012%2F3');
    expect(trackingLink('https://c.example/?a=1&n={tracking}&b={tracking}', 'X&Y')).toBe('https://c.example/?a=1&n=X%26Y&b=X%26Y');
    expect(trackingLink('https://c.example/?n={tracking}', '  42 ')).toBe('https://c.example/?n=42');
  });

  it('no link without a template, a number or https', () => {
    expect(trackingLink(null, '1')).toBeNull();
    expect(trackingLink('https://c.example/?n={tracking}', '')).toBeNull();
    expect(trackingLink('https://c.example/?n={tracking}', null)).toBeNull();
    expect(trackingLink('https://c.example/static', '1')).toBeNull();
    expect(trackingLink('http://c.example/?n={tracking}', '1')).toBeNull();
    expect(trackingLink('javascript:alert({tracking})', '1')).toBeNull();
  });

  it('templates: https, with {tracking}, no credentials', () => {
    expect(trackingTemplate.safeParse('https://c.example/?n={tracking}').success).toBe(true);
    for (const bad of ['https://c.example/?n=1', 'http://c.example/{tracking}', 'javascript:{tracking}', 'https://u:p@c.example/{tracking}', `https://c.example/${'x'.repeat(500)}{tracking}`, 'not a url {tracking}'])
      expect(trackingTemplate.safeParse(bad).success, bad).toBe(false);
  });

  it('shipping methods keep the courier and the tracking page; an empty value removes them', async () => {
    const base = { code: 'acs', name: 'ACS', kind: 'flat', price: '3.50', freeOver: null, countries: 'GR', codAllowed: true, codFee: '1.50', active: true, sort: 1 };
    const created = await owner.post('/api/admin/shipping-methods', { ...base, carrier: 'ACS Courier', trackingUrl: 'https://track.example.gr/{tracking}' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const list = async () => ((await owner.get('/api/admin/shipping-methods')).body.data as { id: number; carrier: string | null; trackingUrl: string | null }[]).find((m) => m.id === created.body.data.id)!;
    expect(await list()).toMatchObject({ carrier: 'ACS Courier', trackingUrl: 'https://track.example.gr/{tracking}' });
    for (const bad of ['http://track.example.gr/{tracking}', 'https://track.example.gr/', 'javascript:alert({tracking})'])
      expect((await owner.patch(`/api/admin/shipping-methods/${created.body.data.id}`, { trackingUrl: bad })).status, bad).toBe(400);
    expect((await owner.patch(`/api/admin/shipping-methods/${created.body.data.id}`, { trackingUrl: '', carrier: '' })).status).toBe(200);
    expect(await list()).toMatchObject({ carrier: null, trackingUrl: null });
  });
});

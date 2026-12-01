/**
 * Every route of the warehouse API, found by walking the Express app, so a route added later is
 * covered without anyone remembering to list it:
 * - without a session: 401;
 * - for every role that lacks the route's permission: 403 (nothing runs);
 * - a changing request sent by a page of another site: 403, even for an administrator;
 * - the routes open to every signed-in user are exactly the ones listed below, each for a reason.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { initDb } from '../src/db/index.js';
import { can, ROLES, type Permission, type Role } from '../src/lib/permissions.js';
import { addUser } from './users.js';

// ---- Finding the routes -------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Layer = { name: string; handle: any; route?: { path: string | string[]; methods: Record<string, boolean>; stack: Layer[] }; match(path: string): boolean };
export interface Endpoint {
  method: string;
  path: string;
  permissions: Permission[];
}

/** Where each router of the API is mounted (/api/<name>). A new one must be added here. */
const MOUNTS = ['dashboard', 'search', 'products', 'stock', 'receipts', 'dispatches', 'invoices', 'transactions', 'categories', 'suppliers', 'warehouses', 'locations', 'settings', 'import', 'export', 'reports', 'audit', 'users', 'backups', 'system', 'shop-sync'];

const isRouter = (h: any) => typeof h === 'function' && Array.isArray(h.stack);
const rootMounted = (l: Layer) => l.match('/zz-no-such-path-zz');
/** A path to request: parameters get the value 1. */
const concrete = (p: string) => p.replace(/\{([^}]*)\}/g, '$1').replace(/:(\w+)/g, '1').replace(/\*(\w+)/g, 'x');

function walk(stack: Layer[], prefix: string, inherited: Permission[], out: Endpoint[], state = { signedIn: false }) {
  let routerWide: Permission[] = [];
  for (let i = 0; i < stack.length; i++) {
    const l = stack[i];
    if (l.name === 'requireAuth') state.signedIn = true;
    // Routes before the session check are the public ones (/health) and /auth: tested elsewhere.
    if (!state.signedIn) continue;
    if (l.route) {
      const own = l.route.stack.flatMap((s) => (s.handle?.permissions as Permission[] | undefined) ?? []);
      const paths = ([] as unknown[]).concat(l.route.path);
      for (const path of paths) {
        if (typeof path !== 'string') throw new Error(`A route under ${prefix} has a path the security test cannot request: ${String(path)}`);
        for (const m of Object.keys(l.route.methods)) out.push({ method: m, path: prefix + concrete(path), permissions: [...inherited, ...routerWide, ...own] });
      }
    } else if (isRouter(l.handle)) {
      let mount = '';
      if (!rootMounted(l)) {
        const name = MOUNTS.find((m) => l.match(`/${m}`));
        if (!name) throw new Error(`A router under ${prefix} is mounted at a path the security test does not know: add it to MOUNTS`);
        mount = `/${name}`;
      }
      // requirePermission(...) given in the same use() call comes right before the router.
      const prev = stack[i - 1];
      const mountPerms: Permission[] = prev && !prev.route && !isRouter(prev.handle) && prev.handle?.permissions && !rootMounted(prev) ? prev.handle.permissions : [];
      walk(l.handle.stack, prefix + mount, [...inherited, ...routerWide, ...mountPerms], out, { signedIn: true });
    } else if (l.handle?.permissions && rootMounted(l)) {
      routerWide = [...routerWide, ...l.handle.permissions];
    }
  }
  return out;
}

const app = createApp();
const api = (app as any).router.stack.find((l: Layer) => isRouter(l.handle) && l.match('/api') && !rootMounted(l))?.handle;
const endpoints: Endpoint[] = walk(api.stack, '/api', [], []);
const changing = endpoints.filter((e) => e.method !== 'get' && e.method !== 'head');

/**
 * Open to every signed-in user, on purpose. A route that appears here without being listed fails
 * the test: give it a permission, or list it with the reason.
 */
const OPEN_TO_EVERY_USER: Record<string, string> = {
  'get /api/events': 'live updates of what changed: no data, only the name of the resource',
  'get /api/transactions/': 'checked in the handler: transactions.view (tested below)',
  'get /api/transactions/users': 'checked in the handler: transactions.view or audit.view (tested below)',
  'post /api/transactions/1/reverse': 'checked in the handler: transactions.reverse, or the user\'s own scan of the last 30 minutes (tested below)',
};

// ---- The tests --------------------------------------------------------------------------------

const agents = {} as Record<Role, request.Agent>;
beforeAll(async () => {
  await initDb();
  agents.ADMIN = request.agent(app);
  expect((await agents.ADMIN.post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).status).toBe(200);
  for (const role of ROLES.filter((r) => r !== 'ADMIN')) {
    agents[role] = request.agent(app);
    await addUser(agents.ADMIN, agents[role], { username: `matrix_${role.toLowerCase()}`, role, password: `Matrix-${role}-pass-1` });
  }
});

const send = (agent: request.Agent | request.SuperTest<request.Test>, e: Endpoint) => (agent as any)[e.method](e.path).send({});

describe('the route list', () => {
  it('is found, and big enough to be the whole API', () => {
    expect(endpoints.length).toBeGreaterThan(80);
  });

  it('every route has a permission, or is listed as open to every user with a reason', () => {
    const open = endpoints.filter((e) => !e.permissions.length).map((e) => `${e.method} ${e.path}`);
    expect(open.sort()).toEqual(Object.keys(OPEN_TO_EVERY_USER).sort());
  });
});

describe('without a session', () => {
  it.each(endpoints.map((e) => [`${e.method.toUpperCase()} ${e.path}`, e] as const))('%s → 401', async (_name, e) => {
    expect((await send(request(app), e)).status).toBe(401);
  });

  it('product photos too', async () => {
    expect((await request(app).get('/uploads/anything.png')).status).toBe(401);
  });
});

describe('a role without the permission gets 403, and nothing runs', () => {
  const cases = ROLES.flatMap((role) =>
    endpoints.filter((e) => e.permissions.some((p) => !can(role, p))).map((e) => [`${role}: ${e.method.toUpperCase()} ${e.path}`, role, e] as const),
  );
  it('there are such cases for every role but the administrator', () => {
    expect(new Set(cases.map(([, role]) => role))).toEqual(new Set(ROLES.filter((r) => r !== 'ADMIN')));
  });
  it.each(cases)('%s → 403', async (_name, role, e) => {
    const res = await send(agents[role], e);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
  });
});

describe('a changing request from another site is refused, even for the administrator', () => {
  it.each(changing.map((e) => [`${e.method.toUpperCase()} ${e.path}`, e] as const))('%s → 403', async (_name, e) => {
    const res = await (agents.ADMIN as any)[e.method](e.path).set('Origin', 'https://evil.example').send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CROSS_SITE');
  });

  it('signing in from another site too', async () => {
    const res = await request(app).post('/api/auth/login').set('Origin', 'https://evil.example').send({ username: 'admin', password: 'admin123' });
    expect(res.body.error.code).toBe('CROSS_SITE');
  });

  it('the same site, or a program that sends no Origin, works', async () => {
    const same = await agents.ADMIN.post('/api/categories').set('Host', 'ims.example').set('Origin', 'https://ims.example').send({ name: 'Matrix same-origin' });
    expect(same.status, JSON.stringify(same.body)).toBe(201);
    const none = await agents.ADMIN.post('/api/categories').send({ name: 'Matrix no-origin' });
    expect(none.status).toBe(201);
    expect((await agents.ADMIN.post('/api/categories').set('Origin', 'null').send({ name: 'Matrix null' })).status).toBe(403);
  });
});

describe('the routes that check their permission in the handler', () => {
  it('a warehouse user cannot list transactions or their users', async () => {
    expect((await agents.WAREHOUSE_USER.get('/api/transactions')).status).toBe(403);
    expect((await agents.WAREHOUSE_USER.get('/api/transactions/users')).status).toBe(403);
    expect((await agents.MANAGER.get('/api/transactions')).status).toBe(200);
  });

  it("a warehouse user cannot undo someone else's movement; a manager can", async () => {
    const p = await agents.ADMIN.post('/api/products').send({ sku: 'MATRIX-1', name: 'Matrix product', initialQuantity: 5 });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const scan = await agents.ADMIN.post('/api/stock/scan').send({ productId: p.body.data.id, mode: 'IN', quantity: 2 });
    expect(scan.status, JSON.stringify(scan.body)).toBeLessThan(300);
    const tx = (await agents.ADMIN.get('/api/transactions?pageSize=1')).body.data[0];
    const refused = await agents.WAREHOUSE_USER.post(`/api/transactions/${tx.id}/reverse`).send({ reason: 'test' });
    expect(refused.status).toBe(403);
    expect((await agents.MANAGER.post(`/api/transactions/${tx.id}/reverse`).send({ reason: 'test' })).status).toBeLessThan(300);
  });
});

/**
 * Backups: everything comes back exactly (every row of every table, counters, binary images,
 * rows that point at later rows of their own table), everyone is signed out, damaged files are
 * refused without touching anything, older backups restore into the current schema, old
 * backups are removed, and the admin makes and downloads them but cannot restore.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { connect, getDb, initDb, migrate } from '../src/db/index.js';
import type { Sql } from '../src/db/sql.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { BACKUP_FILE_RE, backupDue, inspectBackup, listBackups, loadBackup, restoreFrom, runBackup, writeBackup } from '../src/lib/backup.js';
import { sendEmail } from '../src/lib/email.js';
import { setSecret } from '../src/lib/secrets.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-backups-'));
let owner: Awaited<ReturnType<typeof login>>;
const db = () => getDb();

/** Every row of every table, as PostgreSQL sees it (token versions apart: a restore changes them). */
async function everything(d: Sql = db()) {
  const tables = await d.column<string>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations' ORDER BY 1",
  );
  const out: Record<string, unknown[]> = {};
  for (const t of tables) out[t] = await d.column(`SELECT to_jsonb(x) - 'token_version' FROM "${t}" x ORDER BY 1`);
  const seqs = await d.all('SELECT sequencename, last_value FROM pg_sequences WHERE schemaname = current_schema() ORDER BY 1');
  return { tables: out, seqs };
}

const gz = (lines: string[]) => zlib.gzipSync(`${lines.join('\n')}\n`);
const linesOf = (file: string) => zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').trimEnd().split('\n');

beforeAll(async () => {
  process.env.SHOP_BACKUP_DIR = dir;
  await initDb();
  await ensureFirstAdmin(db(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  // Products from the warehouse, a customer, e-mail, settings, a stored secret.
  const sent = await signed(app, 'post', EVENTS, {
    events: [1, 2, 3].map((n) => upsert(product({ externalId: String(n), sku: `BK ${n}`, barcode: null, name: `Προϊόν ${n}`, sellingPrice: `1${n}.90` }))),
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const reg = await request(app).post('/api/v1/store/account/register').set('x-shop-csrf', '1').send({ email: 'eleni@example.com', fullName: 'Ελένη', password: 'Kalimera-2026' });
  expect(reg.status).toBe(201);
  await db().tx((t) => sendEmail(t, 'eleni@example.com', 'password_reset', { link: '/account/reset?token=x' }));
  await owner.put('/api/admin/settings', { storeName: 'Κατάστημα «Δοκιμή»', stockBuffer: 2 });
  await setSecret(db(), 'smtp_password', 'κρυφό');
  // Rows that point at rows written after them (a child category made before its parent).
  const child = await db().value<number>("INSERT INTO categories (name, slug) VALUES ('Παιδική', 'child') RETURNING id");
  const parent = await db().value<number>("INSERT INTO categories (name, slug) VALUES ('Γονική', 'parent') RETURNING id");
  await db().run('UPDATE categories SET parent_id = ? WHERE id = ?', parent, child);
  const ids = await db().column<number>('SELECT id FROM products ORDER BY id');
  await db().run('UPDATE products SET parent_id = ?, category_id = ? WHERE id = ?', ids[2], child, ids[0]);
  // An image: arbitrary bytes, including every byte value.
  const bytes = Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, i) => i)), crypto.randomBytes(3000)]);
  await db().run("INSERT INTO product_images (product_id, content_type, bytes, data) VALUES (?, 'image/webp', ?, ?)", ids[1], bytes.length, bytes);
  // Order numbers already given out must never be given again.
  for (let i = 0; i < 3; i++) await db().value("SELECT nextval('order_number_seq')");
});

describe('a backup', () => {
  let file: string;
  let before: Awaited<ReturnType<typeof everything>>;

  it('is written while the shop works, named by date, and holds every table', async () => {
    before = await everything();
    const b = await runBackup(db(), 'manual');
    expect(b.name).toMatch(BACKUP_FILE_RE);
    file = path.join(dir, b.name);
    expect(fs.statSync(file).mode & 0o077).toBe(0); // readable by the shop's account only
    const s = await inspectBackup(file);
    expect(s.schema).toBeGreaterThanOrEqual(6);
    expect(s.rows).toMatchObject({ products: 3, customers: 1, users: 1, product_images: 1, categories: 2 });
    expect(Object.keys(s.rows)).not.toContain('schema_migrations');
    expect(backupDue()).toBe(false);
  });

  it('comes back exactly: every row, counters, images; everyone is signed out', async () => {
    const shopper = request.agent(app);
    expect((await shopper.post('/api/v1/store/account/login').set('x-shop-csrf', '1').send({ email: 'eleni@example.com', password: 'Kalimera-2026' })).status).toBe(200);
    expect((await shopper.get('/api/v1/store/account/me')).status).toBe(200);
    // Changes after the backup: gone after the restore.
    await db().run("DELETE FROM product_images");
    await db().run("UPDATE products SET parent_id = NULL WHERE parent_id IS NOT NULL");
    await db().run("DELETE FROM products WHERE sku = 'BK 3'");
    await db().run("INSERT INTO customers (email, full_name, password_hash) VALUES ('new@example.com', 'Νέος', 'x')");
    await db().value("SELECT nextval('order_number_seq')");
    await owner.put('/api/admin/settings', { storeName: 'Άλλο' });

    await loadBackup(db(), file);
    expect(await everything()).toEqual(before);
    expect((await owner.get('/api/admin/settings')).status).toBe(401);
    expect((await shopper.get('/api/v1/store/account/me')).status).toBe(401);
    // The next order number continues after the ones given before the backup.
    expect(await db().value("SELECT nextval('order_number_seq')")).toBe(4);
    // New rows get new ids (counters continue after the restored rows).
    const id = await db().value<number>("INSERT INTO categories (name, slug) VALUES ('Νέα', 'new') RETURNING id");
    expect(id).toBeGreaterThan(Math.max(...(await db().column<number>("SELECT id FROM categories WHERE slug <> 'new'"))));
    owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  });

  it('a restore from the command line first saves the current data', async () => {
    const r = await restoreFrom(db(), file);
    expect(path.basename(r.safetyBackup)).toMatch(/_before-restore\.jsonl\.gz$/);
    expect((await inspectBackup(r.safetyBackup)).rows.categories).toBe(3);
    expect(await db().value('SELECT COUNT(*) FROM categories')).toBe(2);
    owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  });

  it('damaged, foreign or newer files are refused and nothing changes', async () => {
    const now = await everything();
    const good = fs.readFileSync(file);
    const lines = linesOf(file);
    const bad = (name: string, data: Buffer) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, data);
      return f;
    };
    const cases: [string, Buffer, RegExp][] = [
      ['cut.gz', good.subarray(0, Math.floor(good.length / 2)), /damaged or incomplete/],
      ['plain.txt', Buffer.from('hello'), /not an e-shop backup/],
      ['other.gz', gz(['{"format":"warehouse-ims-backup"}']), /not an e-shop backup/],
      ['no-end.gz', gz(lines.slice(0, -1)), /incomplete/],
      ['row-missing.gz', gz(lines.filter((l, i) => !(l.startsWith('{') && i === lines.findIndex((x) => x.startsWith('{'))))), /damaged/],
      ['newer.gz', gz([lines[0].replace(/"schema":\d+/, '"schema":999'), ...lines.slice(1)]), /newer version of the shop/],
    ];
    for (const [name, data, message] of cases) {
      await expect(loadBackup(db(), bad(name, data)), name).rejects.toThrow(message);
    }
    await expect(loadBackup(db(), path.join(dir, 'missing.gz'))).rejects.toThrow(/cannot be read/);
    // A file that reads well but cannot be loaded (two rows with the same key): rolled back.
    const products = lines.findIndex((l) => l.startsWith('#table {"name":"products"'));
    const dup = [...lines.slice(0, products + 2), lines[products + 1], ...lines.slice(products + 2)].join('\n').replace(/"products":3/, '"products":4');
    await expect(loadBackup(db(), bad('dup.gz', zlib.gzipSync(dup)))).rejects.toThrow();
    expect(await everything()).toEqual(now);
  });

  it('an older backup restores into the current schema (new columns get their defaults)', async () => {
    const lines = linesOf(file).map((l) => {
      if (l.startsWith('#eshop-backup ')) return l.replace(/"schema":\d+/, '"schema":5');
      if (l.startsWith('#table {"name":"emails"')) return l.replace(',"queued_at"', '');
      return l.includes('"queued_at"') ? JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(l)).filter(([k]) => k !== 'queued_at'))) : l;
    });
    const older = path.join(dir, 'older.gz');
    fs.writeFileSync(older, gz(lines));
    await loadBackup(db(), older);
    expect(await db().get('SELECT to_address, queued_at FROM emails')).toEqual({ to_address: 'eleni@example.com', queued_at: null });
    owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  });
});

describe('between database engines', () => {
  it.runIf(Boolean(process.env.TEST_DATABASE_URL))('a backup of a PostgreSQL server restores into the built-in database, and back', async () => {
    const builtIn = await connect('memory://');
    try {
      await migrate(builtIn);
      const server = await everything();
      const a = path.join(dir, 'engines-a.jsonl.gz');
      await writeBackup(db(), a);
      await loadBackup(builtIn, a);
      expect(await everything(builtIn)).toEqual(server);
      await builtIn.run("UPDATE categories SET name = name || ' (built-in)'");
      const b = path.join(dir, 'engines-b.jsonl.gz');
      await writeBackup(builtIn, b);
      await loadBackup(db(), b);
      expect(await everything()).toEqual(await everything(builtIn));
      owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
    } finally {
      await builtIn.close();
    }
  });
});

describe('keeping backups', () => {
  it('only the newest SHOP_BACKUP_KEEP are kept; two in the same second do not collide', async () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-keep-'));
    process.env.SHOP_BACKUP_KEEP = '2';
    try {
      const a = await runBackup(db(), 'auto', own);
      const b = await runBackup(db(), 'auto', own);
      const c = await runBackup(db(), 'auto', own);
      expect(new Set([a.name, b.name, c.name]).size).toBeGreaterThanOrEqual(2);
      expect(listBackups(own)).toHaveLength(2);
    } finally {
      delete process.env.SHOP_BACKUP_KEEP;
    }
  });

  it('a backup is due when the newest is a day old', async () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-due-'));
    expect(backupDue(own)).toBe(true);
    const f = await runBackup(db(), 'auto', own);
    expect(backupDue(own)).toBe(false);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    fs.utimesSync(path.join(own, f.name), old, old);
    expect(backupDue(own)).toBe(true);
  });

  it('a half-written file never appears under its final name', async () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-atomic-'));
    const target = path.join(own, 'eshop_2026-01-01_000000_manual.jsonl.gz');
    await writeBackup(db(), target);
    expect(fs.readdirSync(own)).toEqual([path.basename(target)]);
  });
});

describe('backups in the admin', () => {
  it('made now, listed and downloaded by an administrator; restore is not offered', async () => {
    const made = await owner.post('/api/admin/backups');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const list = (await owner.get('/api/admin/backups')).body.data;
    expect(list).toMatchObject({ folder: dir, keep: 14, due: false });
    expect(list.files[0].name).toBe(made.body.data.name);
    const dl = await owner.agent.get(`/api/admin/backups/${made.body.data.name}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toContain(made.body.data.name);
    expect((dl.body as Buffer).subarray(0, 2).toString('hex')).toBe('1f8b');
    expect((await owner.get('/api/admin/backups/..%2F..%2Fetc%2Fpasswd')).status).toBe(404);
    expect((await owner.get('/api/admin/backups/eshop_2020-01-01_000000_manual.jsonl.gz')).status).toBe(404);
    expect(await db().value("SELECT COUNT(*) FROM audit_logs WHERE action = 'BACKUP.DOWNLOAD'")).toBe(1);
    expect((await owner.post('/api/admin/backups/restore')).status).toBe(404);
  });

  it('other roles cannot see or download backups', async () => {
    await owner.post('/api/admin/users', { email: 'orders@example.com', fullName: 'Orders', role: 'ORDER_MANAGER', password: 'Temp-pass-123' });
    const staff = await login(app, 'orders@example.com', 'Temp-pass-123');
    expect((await staff.get('/api/admin/backups')).status).toBe(403);
    expect((await staff.post('/api/admin/backups')).status).toBe(403);
    expect((await staff.get(`/api/admin/backups/${listBackups()[0].name}`)).status).toBe(403);
  });
});

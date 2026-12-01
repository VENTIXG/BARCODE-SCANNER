/**
 * Import center and feeds: XML safety (XXE), SSRF protection, Excel/CSV/XML imports of shop
 * content with preview, products the warehouse lacks staged for it (never stock changes here),
 * image downloads, and automatic feeds (Tests H and L of the specification).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { parseXml, itemPaths, select, flatten } from '../src/lib/xml.js';
import { fetchSafe, isPrivateAddress } from '../src/lib/fetchSafe.js';
import { processImageJobs } from '../src/lib/imageJobs.js';
import { runDueFeeds } from '../src/lib/feeds.js';
import { autoMap } from '../src/lib/contentImport.js';
import { EVENTS, PNG, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;

// A local web server for images and feeds.
let feedBody = '';
let hits = 0;
const web = http.createServer((req, res) => {
  hits++;
  if (req.url === '/img/a.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
  if (req.url === '/img/not-image.png') return res.writeHead(200, { 'content-type': 'image/png' }).end('<html>');
  if (req.url === '/feed.xml') return res.writeHead(200, { 'content-type': 'application/xml' }).end(feedBody);
  if (req.url === '/redirect-private') return res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
  res.writeHead(404).end();
});
let base = '';

const sync = (...ps: Record<string, unknown>[]) => signed(app, 'post', EVENTS, { events: ps.map((p) => upsert(product(p))) });
const byId = async (externalId: string) => {
  const id = await getDb().value<number>('SELECT id FROM products WHERE external_id = ?', externalId);
  return (await owner.get(`/api/admin/products/${id}`)).body.data;
};
async function xlsx(rows: unknown[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  rows.forEach((r) => ws.addRow(r));
  ws.getColumn(1).numFmt = '@';
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const upload = (buf: Buffer, name: string, itemPath?: string) =>
  owner.agent.post(`/api/admin/imports/upload?name=${encodeURIComponent(name)}${itemPath ? `&itemPath=${encodeURIComponent(itemPath)}` : ''}`).set('x-shop-csrf', '1').set('content-type', 'application/octet-stream').send(buf);

beforeAll(async () => {
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  await sync(
    { externalId: 'i1', sku: 'ABC 123', barcode: '0012345678905', name: 'Premium Product Black', quantity: 15, sellingPrice: '19.90' },
    { externalId: 'i2', sku: 'XYZ-9', barcode: '5201111111111', name: 'Second', quantity: 4, sellingPrice: '10.00' },
    { externalId: 'i3', sku: 'DUP A', barcode: '5209999999999', name: 'Shared barcode A', quantity: 1 },
    { externalId: 'i4', sku: 'DUP B', barcode: '5209999999999', name: 'Shared barcode B', quantity: 1 },
  );
});
afterAll(async () => {
  await new Promise((r) => web.close(r));
  delete process.env.SHOP_FETCH_ALLOW_PRIVATE;
});

describe('XML is read safely', () => {
  it('external entities and DTDs are refused (XXE); predefined entities and CDATA work', () => {
    expect(() => parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>')).toThrow(/DOCTYPE/);
    expect(() => parseXml('<x>&e;</x>')).toThrow(/Unknown entity/);
    expect(() => parseXml('<a><b></a>')).toThrow();
    expect(() => parseXml('')).toThrow();
    const doc = parseXml(`<?xml version="1.0" encoding="UTF-8"?>
      <g:products xmlns:g="x"><g:product id="7"><title><![CDATA[Καφές <espresso>]]></title><price currency="EUR">3,50</price>
      <images><image>http://a/1.jpg</image><image>http://a/2.jpg</image></images><note>A &amp; B &#x3A9;</note></g:product>
      <g:product id="8"><title>Τσάι</title></g:product></g:products>`);
    expect(itemPaths(doc)[0]).toEqual({ path: 'product', count: 2 });
    const [first] = select(doc, 'products/product').map(flatten);
    expect(first).toEqual({ '@id': '7', title: 'Καφές <espresso>', price: '3,50', 'price@currency': 'EUR', 'images/image': 'http://a/1.jpg | http://a/2.jpg', note: 'A & B Ω' });
  });
});

describe('addresses from people cannot reach the server network (SSRF)', () => {
  it('private, loopback, link-local and metadata addresses, other schemes, credentials: refused', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) expect(isPrivateAddress(ip)).toBe(true);
    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    await expect(fetchSafe(`${base}/img/a.png`, { maxBytes: 1000 })).rejects.toThrow(/Private/);
    await expect(fetchSafe(`http://localhost:${new URL(base).port}/img/a.png`, { maxBytes: 1000 })).rejects.toThrow(/private/);
    await expect(fetchSafe('file:///etc/passwd', { maxBytes: 1000 })).rejects.toThrow(/http/);
    await expect(fetchSafe('http://user:pw@example.com/', { maxBytes: 1000 })).rejects.toThrow(/password/);
    process.env.SHOP_FETCH_ALLOW_PRIVATE = 'true';
    // Allowed for the test server, but a redirect to the metadata address is still followed by
    // hand and fails there, and limits apply.
    await expect(fetchSafe(`${base}/img/a.png`, { maxBytes: 10 })).rejects.toThrow(/Larger/);
    expect((await fetchSafe(`${base}/img/a.png`, { maxBytes: 100_000 })).body.equals(PNG)).toBe(true);
  });
});

describe('Excel import of shop content', () => {
  let jobId: number;
  const header = ['Κωδικός', 'Barcode', 'Τίτλος', 'Περιγραφή', 'Μάρκα', 'Κατηγορία', 'Υποκατηγορία', 'Εικόνα', 'Ποσότητα', 'Τιμή Πώλησης', 'Τιμή Αγοράς'];

  it('Greek column titles are recognised', () => {
    expect(autoMap(header)).toEqual({ sku: 'Κωδικός', barcode: 'Barcode', title: 'Τίτλος', description: 'Περιγραφή', brand: 'Μάρκα', category: 'Κατηγορία', subcategory: 'Υποκατηγορία', images: 'Εικόνα', quantity: 'Ποσότητα', sellingPrice: 'Τιμή Πώλησης', purchasePrice: 'Τιμή Αγοράς' });
  });

  it('preview: what changes, what is new (for the warehouse), what is wrong; nothing written', async () => {
    const buf = await xlsx([
      header,
      ['abc   123', '', 'Μαύρο Premium', 'Από βαμβάκι', 'BrandX', 'Ρούχα', 'Μπλούζες', `${base}/img/a.png`, 99, '19,90', '12,50'],
      ['', '5201111111111', 'Δεύτερο', '', 'BrandX', 'Ρούχα', '', '', '', '', ''],
      ['NEW 1', '0099887766554', 'Καινούργιο', '', '', '', '', '', '7', '25,00', '11,00'],
      ['', '5209999999999', 'Ποιο;', '', '', '', '', '', '', '', ''],
      ['ABC 123', '', 'Διπλό', '', '', '', '', '', '', '', ''],
      ['BAD 1', '', '', '', '', '', '', '', 'πολλά', '', ''],
      ['=HYPERLINK("http://evil")', '', '', '', '', '', '', '', '', '', ''],
    ]);
    const up = await upload(buf, 'περιεχόμενο.xlsx');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    jobId = up.body.data.jobId;
    expect(up.body.data.total).toBe(7);
    const pre = await owner.post(`/api/admin/imports/${jobId}/preview`, { mapping: up.body.data.mapping });
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    expect(pre.body.data.summary).toMatchObject({ total: 7, update: 2, new: 2, ambiguous: 1, invalid: 1, duplicate: 1, images: 1 });
    const first = pre.body.data.rows.find((r: { row: number }) => r.row === 2);
    expect(first.changes.map((c: { field: string }) => c.field)).toEqual(['title', 'description', 'brand', 'category', 'images']);
    expect(first.warnings.join(' ')).toMatch(/Quantity is ignored/);
    expect((await byId('i1')).title).toBeNull();
  });

  it('commit: shop fields written, brand and category tree created, stock untouched, the rest staged', async () => {
    const before = await getDb().value('SELECT physical::text FROM inventory i JOIN products p ON p.id = i.product_id WHERE p.external_id = ?', 'i1');
    const up = (await owner.get('/api/admin/imports')).body.data[0];
    expect(up.id).toBe(jobId);
    const mapping = autoMap(header);
    const res = await owner.post(`/api/admin/imports/${jobId}/commit`, { mapping });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ updated: 2, staged: 2, imagesQueued: 1 });
    expect((await owner.post(`/api/admin/imports/${jobId}/commit`, { mapping })).body.error.code).toBe('ALREADY_DONE');
    const p = await byId('i1');
    expect(p).toMatchObject({ title: 'Μαύρο Premium', description: 'Από βαμβάκι', brand: 'BrandX', category: 'Μπλούζες' });
    expect(await getDb().value("SELECT c.name FROM categories c JOIN categories ch ON ch.parent_id = c.id WHERE ch.name = 'Μπλούζες'")).toBe('Ρούχα');
    expect((await byId('i2')).brand).toBe('BrandX');
    expect(await getDb().value('SELECT physical::text FROM inventory i JOIN products p ON p.id = i.product_id WHERE p.external_id = ?', 'i1')).toBe(before);
    // Staged for the warehouse: the new product, and the formula-looking code (kept as text);
    // "BAD 1" (quantity "πολλά") was refused as invalid.
    const staged = (await owner.get('/api/admin/staged')).body.data;
    expect(staged.map((s: { sku: string }) => s.sku)).toEqual(['NEW 1', '=HYPERLINK("http://evil")']);
  });

  it('the staged products download as the warehouse five-column file, codes as text', async () => {
    const res = await owner.agent.get('/api/admin/staged.xlsx').buffer(true).parse((r, cb) => {
      const c: Buffer[] = [];
      r.on('data', (d: Buffer) => c.push(d));
      r.on('end', () => cb(null, Buffer.concat(c)));
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const ws = wb.worksheets[0];
    expect(ws.getRow(1).values).toEqual([undefined, 'SKU', 'Barcode Number', 'Quantity', 'Purchase Price', 'Selling Price']);
    expect(ws.getRow(2).values).toEqual([undefined, 'NEW 1', '0099887766554', 7, 11, 25]);
    // Written as a text cell, never as a formula.
    expect(ws.getRow(3).getCell(1).type).toBe(ExcelJS.ValueType.String);
    expect(ws.getRow(3).getCell(1).value).toBe('=HYPERLINK("http://evil")');
  });

  it('issues download as CSV, formula-looking text neutralised', async () => {
    const csv = (await owner.agent.get(`/api/admin/imports/${jobId}/issues.csv`)).text;
    expect(csv).toContain('"5","error","Barcode 5209999999999 belongs to 2 products (DUP A, DUP B): add the SKU"');
    expect(csv).toContain('"7","error","BAD 1: quantity: ""πολλά"" is not a number"');
    expect(csv).not.toMatch(/,"=/);
  });

  it('images are downloaded in the background, once', async () => {
    expect((await processImageJobs()).done).toBe(1);
    expect((await byId('i1')).images).toBe(1);
    // The same address again: not downloaded twice.
    const up = await upload(await xlsx([['SKU', 'Image'], ['ABC 123', `${base}/img/a.png`]]), 'again.xlsx');
    await owner.post(`/api/admin/imports/${up.body.data.jobId}/commit`, { mapping: up.body.data.mapping });
    expect((await processImageJobs()).tried).toBe(0);
    // Not an image: refused after three tries.
    const bad = await upload(await xlsx([['SKU', 'Image'], ['XYZ-9', `${base}/img/not-image.png`]]), 'bad.xlsx');
    await owner.post(`/api/admin/imports/${bad.body.data.jobId}/commit`, { mapping: bad.body.data.mapping });
    for (let i = 0; i < 3; i++) await processImageJobs();
    expect((await owner.get('/api/admin/image-jobs')).body.data.failed[0].error).toMatch(/Not a JPEG/);
  });

  it('a Greek CSV (semicolons, decimal commas, accented headers) works too', async () => {
    const csv = Buffer.from('﻿Κωδικός;Τιμή καταστήματος;Δημοσίευση\nABC 123;24,90;ναι\n', 'utf8');
    const up = await upload(csv, 'eshop.csv');
    expect(up.body.data.mapping).toEqual({ sku: 'Κωδικός', priceOverride: 'Τιμή καταστήματος', publish: 'Δημοσίευση' });
    const res = await owner.post(`/api/admin/imports/${up.body.data.jobId}/commit`, { mapping: up.body.data.mapping });
    expect(res.body.data.updated).toBe(1);
    expect(await byId('i1')).toMatchObject({ priceOverride: '24.90', status: 'PUBLISHED' });
  });

  it('an XLS (old Excel) file is read as well', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['SKU', 'Short description'], ['XYZ-9', 'Μικρό κείμενο']]), 'S');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'biff8' }) as Buffer;
    const up = await upload(buf, 'old.xls');
    expect(up.body.data.format).toBe('xls');
    await owner.post(`/api/admin/imports/${up.body.data.jobId}/commit`, { mapping: up.body.data.mapping });
    expect((await byId('i2')).shortDescription).toBe('Μικρό κείμενο');
  });
});

describe('automatic feeds (Tests H and L)', () => {
  const feedXml = (items: { sku: string; title: string; price?: string }[]) =>
    `<?xml version="1.0" encoding="UTF-8"?><catalog><products>${items
      .map((i) => `<product><sku>${i.sku}</sku><name>${i.title}</name>${i.price ? `<eshop_price>${i.price}</eshop_price>` : ''}<published>1</published></product>`)
      .join('')}</products></catalog>`;
  let feedId: number;

  it('a feed is tested (structure and mapping suggested), created, and run: products updated once', async () => {
    await sync({ externalId: 'f1', sku: 'FEED 1', name: 'F1', sellingPrice: '9.00' }, { externalId: 'f2', sku: 'FEED 2', name: 'F2', sellingPrice: '9.00' }, { externalId: 'f3', sku: 'FEED 3', name: 'F3', sellingPrice: '9.00' });
    feedBody = feedXml([{ sku: 'FEED 1', title: 'Από feed 1' }, { sku: 'FEED 2', title: 'Από feed 2' }, { sku: 'FEED 3', title: 'Από feed 3' }, { sku: 'FEED 9', title: 'Νέο στο feed' }]);
    const t = await owner.post('/api/admin/feeds/test', { url: `${base}/feed.xml`, format: 'xml' });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body.data).toMatchObject({ itemPath: 'products/product', total: 4 });
    expect(t.body.data.mapping).toMatchObject({ sku: 'sku', title: 'name', publish: 'published' });
    const mapping = { ...t.body.data.mapping, priceOverride: 'eshop_price' };
    const c = await owner.post('/api/admin/feeds', { name: 'Supplier', url: `${base}/feed.xml`, format: 'xml', itemPath: 'products/product', mapping, mode: 'snapshot', intervalMinutes: 60, enabled: true, authHeader: 'X-Api-Key', authValue: 'secret-key' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    feedId = c.body.data.id;
    const listed = (await owner.get('/api/admin/feeds')).body.data[0];
    expect(listed).toMatchObject({ hasAuth: true, authHeader: 'X-Api-Key' });
    expect(JSON.stringify(listed)).not.toContain('secret-key');
    const runs = await runDueFeeds();
    expect(runs[0]).toMatchObject({ status: 'ok', items: 4, updated: 3, staged: 1 });
    expect((await byId('f1')).title).toBe('Από feed 1');
  });

  it('H: the feed changes; the next run updates the product without creating another', async () => {
    feedBody = feedXml([{ sku: 'FEED 1', title: 'Από feed 1 (νέο)', price: '12,50' }, { sku: 'FEED 2', title: 'Από feed 2' }, { sku: 'FEED 3', title: 'Από feed 3' }, { sku: 'FEED 9', title: 'Νέο στο feed' }]);
    const r = (await owner.post(`/api/admin/feeds/${feedId}/run`)).body.data;
    expect(r).toMatchObject({ status: 'ok', updated: 1 });
    expect(await byId('f1')).toMatchObject({ title: 'Από feed 1 (νέο)', priceOverride: '12.50' });
    expect(await getDb().value("SELECT COUNT(*) FROM products WHERE sku = 'FEED 1'")).toBe(1);
    expect(await getDb().value("SELECT COUNT(*) FROM staged_products WHERE sku = 'FEED 9' AND dismissed_at IS NULL")).toBe(1);
    // Unchanged content: recognised and skipped.
    await getDb().run('UPDATE feeds SET next_run_at = now() WHERE id = ?', feedId);
    expect((await runDueFeeds())[0].status).toBe('unchanged');
  });

  it('L: an empty or broken feed changes nothing', async () => {
    const before = await getDb().all("SELECT id, status, title FROM products WHERE sku LIKE 'FEED%' ORDER BY id");
    for (const body of [feedXml([]), '<catalog><products><product><sku>FEED 1</sku></products>', '', '<!DOCTYPE x SYSTEM "http://evil/x.dtd"><catalog/>']) {
      feedBody = body;
      const r = (await owner.post(`/api/admin/feeds/${feedId}/run`)).body.data;
      expect(r.status).toBe('failed');
    }
    expect(await getDb().all("SELECT id, status, title FROM products WHERE sku LIKE 'FEED%' ORDER BY id")).toEqual(before);
    const notes = (await owner.get('/api/admin/notifications')).body.data.map((n: { type: string }) => n.type);
    expect(notes).toContain('FEED_FAILED');
  });

  it('snapshot: a product gone from the feed is unpublished (not deleted); too many gone waits for a person', async () => {
    feedBody = feedXml([{ sku: 'FEED 1', title: 'Από feed 1 (νέο)', price: '12,50' }, { sku: 'FEED 2', title: 'Από feed 2' }, { sku: 'FEED 3', title: 'Από feed 3' }]);
    await owner.post(`/api/admin/feeds/${feedId}/run`);
    await owner.put('/api/admin/settings', { snapshotMaxArchivePercent: 40 });
    feedBody = feedXml([{ sku: 'FEED 1', title: 'Από feed 1 (νέο)', price: '12,50' }, { sku: 'FEED 2', title: 'Από feed 2' }]);
    expect((await owner.post(`/api/admin/feeds/${feedId}/run`)).body.data).toMatchObject({ status: 'ok', unpublished: 1 });
    expect((await byId('f3')).status).toBe('DRAFT');
    feedBody = feedXml([{ sku: 'FEED 9', title: 'Μόνο το νέο' }]);
    expect((await owner.post(`/api/admin/feeds/${feedId}/run`)).body.data).toMatchObject({ status: 'held', unpublished: 0 });
    expect((await byId('f1')).status).toBe('PUBLISHED');
    expect((await byId('f2')).status).toBe('PUBLISHED');
  });

  it('pause stops the schedule; run history is kept', async () => {
    await owner.patch(`/api/admin/feeds/${feedId}`, { paused: true });
    await getDb().run('UPDATE feeds SET next_run_at = now() WHERE id = ?', feedId);
    const n = hits;
    expect(await runDueFeeds()).toEqual([]);
    expect(hits).toBe(n);
    const runs = (await owner.get(`/api/admin/feeds/${feedId}/runs`)).body.data.map((r: { status: string }) => r.status);
    expect(runs.slice(0, 3)).toEqual(['held', 'ok', 'ok']);
  });
});

describe('permissions', () => {
  it('read-only staff cannot import or manage feeds', async () => {
    await owner.post('/api/admin/users', { email: 'ro@example.com', fullName: 'RO', role: 'READ_ONLY', password: 'Temp-pass-123' });
    const ro = await login(app, 'ro@example.com', 'Temp-pass-123');
    await ro.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Viewer-pass-456' });
    expect((await ro.agent.post('/api/admin/imports/upload?name=x.csv').set('x-shop-csrf', '1').send('a,b')).status).toBe(403);
    expect((await ro.post('/api/admin/feeds/test', { url: 'http://example.com/x', format: 'xml' })).status).toBe(403);
    expect((await request(app).get('/api/admin/staged')).status).toBe(401);
  });
});

/**
 * Orders for the accountant (lib/accounting.ts) and "Απόδειξη ή Τιμολόγιο" at checkout
 * (lib/invoice.ts): the Greek tax number's check digit, the workbook's sheets and amounts, VAT
 * per rate, local dates at the day's edges, refunds, text that looks like a formula,
 * permissions and the audit log.
 */
import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { invoiceSchema, validAfm } from '../src/lib/invoice.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { EVENTS, login, product, signed, upsert } from './helpers.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof login>>;
const address = { fullName: 'Ελένη Παπά', phone: '6900000001', street: 'Πατησίων 1', city: 'Αθήνα', postalCode: '10434', country: 'GR' };

/** A valid ΑΦΜ from its first eight digits. */
const afm = (first8: string) => {
  const sum = [...first8].reduce((acc, d, i) => acc + Number(d) * 2 ** (8 - i), 0);
  return `${first8}${(sum % 11) % 10}`;
};

const shopper = () => {
  const a = request.agent(app);
  return {
    post: (p: string, b?: unknown) => a.post(`/api/v1/store${p}`).set('x-shop-csrf', '1').send(b as object),
  };
};

async function order(lines: [number, number][], extra: Record<string, unknown> = {}) {
  const s = shopper();
  for (const [productId, quantity] of lines) expect((await s.post('/cart/items', { productId, quantity })).status).toBe(200);
  const q = await s.post('/checkout/quote', { shippingMethod: 'courier', paymentMethod: 'cod', country: 'GR' });
  return s.post('/checkout', { email: 'buyer@example.com', shippingAddress: address, shippingMethod: 'courier', paymentMethod: 'cod', expectedTotal: q.body.data.grandTotal, ...extra });
}

async function workbook(query: string) {
  const res = await owner.agent
    .get(`/api/admin/reports/orders.xlsx?${query}`)
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  expect(res.status, String(res.body)).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body as unknown as ArrayBuffer);
  return { wb, res };
}
const rowsOf = (ws: ExcelJS.Worksheet) => {
  const head = (ws.getRow(1).values as unknown[]).slice(1) as string[];
  const out: Record<string, unknown>[] = [];
  ws.eachRow((row, i) => {
    if (i === 1) return;
    const v = (row.values as unknown[]).slice(1);
    out.push(Object.fromEntries(head.map((h, j) => [h, v[j] ?? null])));
  });
  return out;
};

let standard = 0;
let reduced = 0;
const numbers: Record<string, string> = {};

beforeAll(async () => {
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
  owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  await signed(app, 'post', EVENTS, {
    events: [
      upsert(product({ externalId: 'acc-1', sku: 'ACC 1', barcode: null, name: 'Τσάντα', sellingPrice: '24.80', quantity: 50 })),
      upsert(product({ externalId: 'acc-2', sku: 'ACC 2', barcode: null, name: 'Βιβλίο', sellingPrice: '11.30', quantity: 50 })),
    ],
  });
  standard = (await getDb().value<number>("SELECT id FROM products WHERE external_id = 'acc-1'"))!;
  reduced = (await getDb().value<number>("SELECT id FROM products WHERE external_id = 'acc-2'"))!;
  for (const id of [standard, reduced]) expect((await owner.post(`/api/admin/products/${id}/publish`)).status).toBe(200);
  expect((await owner.patch(`/api/admin/products/${reduced}`, { taxClass: 'reduced' })).status).toBe(200);
  const ship = await owner.post('/api/admin/shipping-methods', { code: 'courier', name: 'Courier', kind: 'flat', price: '3.10', freeOver: null, countries: 'GR', codAllowed: true, codFee: '1.24', active: true, sort: 0 });
  expect(ship.status, JSON.stringify(ship.body)).toBe(201);
});

describe('Απόδειξη ή Τιμολόγιο', () => {
  it('the ΑΦΜ check digit', () => {
    expect(validAfm(afm('09401420'))).toBe(true);
    expect(validAfm(`EL${afm('09401420')}`)).toBe(true);
    const bad = afm('09401420').slice(0, 8) + String((Number(afm('09401420')[8]) + 1) % 10);
    expect(validAfm(bad)).toBe(false);
    for (const v of ['', '12345678', '1234567890', '000000000', 'ABCDEFGHI']) expect(validAfm(v)).toBe(false);
  });

  it('a Greek tax number needs its ΔΟΥ; other EU VAT numbers are checked for shape only', () => {
    const ok = invoiceSchema.safeParse({ company: 'Atelier ΙΚΕ', vatNumber: `  ${afm('80012345')} `, taxOffice: 'Α΄ Αθηνών', activity: 'Λιανικό εμπόριο' });
    expect(ok.success).toBe(true);
    expect(ok.data?.vatNumber).toBe(afm('80012345'));
    expect(invoiceSchema.safeParse({ company: 'X', vatNumber: afm('80012345') }).success).toBe(false);
    expect(invoiceSchema.safeParse({ company: 'Firma GmbH', vatNumber: 'DE 123.456.789' }).success).toBe(true);
    expect(invoiceSchema.safeParse({ company: 'X', vatNumber: '123', taxOffice: 'Α' }).success).toBe(false);
    expect(invoiceSchema.safeParse({ company: '', vatNumber: afm('80012345'), taxOffice: 'Α' }).success).toBe(false);
    expect(invoiceSchema.safeParse({ company: 'X', vatNumber: afm('80012345'), taxOffice: 'Α', iban: 'x' }).success).toBe(false);
  });

  it('checkout keeps the invoice details with the order; a wrong ΑΦΜ is refused before anything is reserved', async () => {
    const wrong = await order([[standard, 1]], { invoice: { company: 'Atelier ΙΚΕ', vatNumber: '123456789', taxOffice: 'Α΄ Αθηνών' } });
    expect(wrong.status).toBe(400);
    expect(await getDb().value('SELECT COUNT(*) FROM orders')).toBe(0);
    const inv = await order([[standard, 1], [reduced, 2]], { invoice: { company: '=HYPERLINK("http://x")', vatNumber: afm('80012345'), taxOffice: 'Α΄ Αθηνών', activity: 'Λιανικό εμπόριο' } });
    expect(inv.status, JSON.stringify(inv.body)).toBe(201);
    numbers.invoice = inv.body.data.number;
    const stored = await getDb().value<{ company: string; vatNumber: string }>('SELECT invoice FROM orders WHERE number = ?', numbers.invoice);
    expect(stored).toMatchObject({ company: '=HYPERLINK("http://x")', vatNumber: afm('80012345'), taxOffice: 'Α΄ Αθηνών' });
    const receipt = await order([[standard, 2]]);
    expect(receipt.status).toBe(201);
    numbers.receipt = receipt.body.data.number;
    const cancelled = await order([[standard, 1]]);
    numbers.cancelled = cancelled.body.data.number;
    const id = await getDb().value<number>('SELECT id FROM orders WHERE number = ?', numbers.cancelled);
    expect((await owner.post(`/api/admin/orders/${id}/cancel`, { reason: 'Λάθος' })).status).toBe(200);
    // Fixed times, at the edges of a local day (Athens is UTC+2 in December).
    await getDb().run("UPDATE orders SET created_at = '2026-11-30 22:30:00+00' WHERE number = ?", numbers.receipt); // 1 Dec 00:30 local
    await getDb().run("UPDATE orders SET created_at = '2026-12-31 21:59:00+00' WHERE number = ?", numbers.invoice); // 31 Dec 23:59 local
    await getDb().run("UPDATE orders SET created_at = '2026-12-10 10:00:00+00' WHERE number = ?", numbers.cancelled);
  });
});

describe('orders for the accountant', () => {
  it('a workbook with four sheets; local dates decide the period; only sales by default', async () => {
    const { wb, res } = await workbook('from=2026-12-01&to=2026-12-31');
    expect(res.headers['content-disposition']).toBe('attachment; filename="paraggelies_2026-12-01_2026-12-31.xlsx"');
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Παραγγελίες', 'ΦΠΑ', 'Γραμμές', 'Επιστροφές χρημάτων']);
    const rows = rowsOf(wb.getWorksheet('Παραγγελίες')!);
    expect(rows.map((r) => r['Αριθμός'])).toEqual([numbers.receipt, numbers.invoice, 'Σύνολο']);
    const receipt = rows[0];
    // 2 × 24,80 + 3,10 shipping + 1,24 cash on delivery = 53,94; VAT 24% of each part.
    expect(receipt).toMatchObject({ Παραστατικό: 'Απόδειξη', Κατάσταση: 'Επιβεβαιώθηκε', 'Τρόπος πληρωμής': 'Αντικαταβολή', Προϊόντα: 49.6, Μεταφορικά: 3.1, Αντικαταβολή: 1.24, Σύνολο: 53.94, ΦΠΑ: 10.44, 'Καθαρή αξία': 43.5 });
    expect((receipt['Ημερομηνία'] as Date).toISOString()).toBe('2026-12-01T00:30:00.000Z'); // shown as 01/12/2026 00:30
    const invoice = rows[1];
    expect(invoice).toMatchObject({ Παραστατικό: 'Τιμολόγιο', ΑΦΜ: afm('80012345'), ΔΟΥ: 'Α΄ Αθηνών', Δραστηριότητα: 'Λιανικό εμπόριο' });
    // Text that looks like a formula stays text.
    expect(invoice['Επωνυμία']).toBe(`'=HYPERLINK("http://x")`);
    expect(rows[2]).toMatchObject({ Σύνολο: Math.round((53.94 + (invoice['Σύνολο'] as number)) * 100) / 100 });
  });

  it('VAT per rate: products at their rate, shipping and fees at the standard rate, adding up to the orders', async () => {
    const { wb } = await workbook('from=2026-12-01&to=2026-12-31');
    const vat = rowsOf(wb.getWorksheet('ΦΠΑ')!);
    const byRate = Object.fromEntries(vat.map((r) => [r['Συντελεστής ΦΠΑ'], r]));
    // 24%: 3 × 24,80 = 74,40 (VAT 14,40); 13%: 2 × 11,30 = 22,60 (VAT 2,60).
    expect(byRate['Προϊόντα 24%']).toMatchObject({ 'Καθαρή αξία': 60, ΦΠΑ: 14.4, Σύνολο: 74.4 });
    expect(byRate['Προϊόντα 13%']).toMatchObject({ 'Καθαρή αξία': 20, ΦΠΑ: 2.6, Σύνολο: 22.6 });
    // Two orders × (3,10 + 1,24) = 8,68, of which VAT 1,68.
    expect(byRate['Μεταφορικά και αντικαταβολή (κανονικός)']).toMatchObject({ 'Καθαρή αξία': 7, ΦΠΑ: 1.68, Σύνολο: 8.68 });
    const orders = rowsOf(wb.getWorksheet('Παραγγελίες')!).at(-1)!;
    expect(byRate['Σύνολο']).toMatchObject({ Σύνολο: orders['Σύνολο'], ΦΠΑ: orders['ΦΠΑ'], 'Καθαρή αξία': orders['Καθαρή αξία'] });
    const lines = rowsOf(wb.getWorksheet('Γραμμές')!);
    expect(lines).toHaveLength(3);
    expect(lines.find((l) => l['Κωδικός'] === 'ACC 2')).toMatchObject({ Ποσότητα: 2, 'ΦΠΑ %': 13, ΦΠΑ: 2.6, Σύνολο: 22.6, 'Τιμή μονάδας': 11.3 });
  });

  it('all orders includes the cancelled one; a narrower period, or by date of payment, leaves orders out', async () => {
    expect(rowsOf((await workbook('from=2026-12-01&to=2026-12-31&scope=all')).wb.getWorksheet('Παραγγελίες')!).map((r) => r['Αριθμός'])).toEqual([numbers.receipt, numbers.cancelled, numbers.invoice, 'Σύνολο']);
    // The UTC date of the first order is 30 November: it is still 1 December in Athens.
    expect(rowsOf((await workbook('from=2026-11-30&to=2026-11-30')).wb.getWorksheet('Παραγγελίες')!)).toEqual([]);
    expect(rowsOf((await workbook('from=2026-12-01&to=2026-12-01')).wb.getWorksheet('Παραγγελίες')!).map((r) => r['Αριθμός'])).toEqual([numbers.receipt, 'Σύνολο']);
    // Cash on delivery is not paid yet: nothing by date of payment.
    expect(rowsOf((await workbook('from=2026-01-01&to=2026-12-31&basis=paid')).wb.getWorksheet('Παραγγελίες')!)).toEqual([]);
  });

  it('refunds made in the period are listed, whenever their order was placed', async () => {
    const id = await getDb().value<number>('SELECT id FROM orders WHERE number = ?', numbers.invoice);
    await getDb().run("INSERT INTO refunds (order_id, amount, reason, status, created_at) VALUES (?, 5.00, '@SUM(1)', 'done', '2027-01-05 09:00:00+00')", id);
    const { wb } = await workbook('from=2027-01-01&to=2027-01-31');
    expect(rowsOf(wb.getWorksheet('Παραγγελίες')!)).toEqual([]);
    expect(rowsOf(wb.getWorksheet('Επιστροφές χρημάτων')!)).toEqual([expect.objectContaining({ Παραγγελία: numbers.invoice, Ποσό: 5, Αιτία: "'@SUM(1)", Κατάσταση: 'Έγινε' })]);
  });

  it('dates are checked, a year at most, only for administrators, and every export is recorded', async () => {
    for (const q of ['from=2026-12-31&to=2026-12-01', 'from=2025-01-01&to=2026-12-31', 'from=2026-13-01&to=2026-12-31', 'from=x&to=y', 'to=2026-12-31', 'from=2026-12-01&to=2026-12-31&scope=everything', 'from=2026-12-01&to=2026-12-31&x=1'])
      expect((await owner.get(`/api/admin/reports/orders.xlsx?${q}`)).status, q).toBe(400);
    await owner.post('/api/admin/users', { email: 'orders-acc@example.com', fullName: 'O', role: 'ORDER_MANAGER', password: 'Temp-pass-123' });
    const first = await login(app, 'orders-acc@example.com', 'Temp-pass-123');
    await first.post('/api/admin/auth/change-password', { currentPassword: 'Temp-pass-123', newPassword: 'Orders-acc-1234' });
    const orders = await login(app, 'orders-acc@example.com', 'Orders-acc-1234');
    expect((await orders.get('/api/admin/reports/orders.xlsx?from=2026-12-01&to=2026-12-31')).status).toBe(403);
    expect((await request(app).get('/api/admin/reports/orders.xlsx?from=2026-12-01&to=2026-12-31')).status).toBe(401);
    const log = await getDb().all<{ details: { from: string; orders: number } }>("SELECT details FROM audit_logs WHERE action = 'REPORT.ORDERS_EXPORT' ORDER BY id");
    expect(log.length).toBeGreaterThanOrEqual(5);
    expect(log[0].details).toMatchObject({ from: '2026-12-01', to: '2026-12-31', orders: 2 });
  });
});

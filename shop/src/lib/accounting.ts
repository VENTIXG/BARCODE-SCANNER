/**
 * Orders for the accountant, as an Excel workbook:
 *  - Παραγγελίες: one row per order, with receipt or invoice details, amounts and VAT;
 *  - ΦΠΑ: net, VAT and gross per VAT rate (shipping and cash-on-delivery fees at the standard
 *    rate, as at checkout);
 *  - Γραμμές: what was sold, as it was sold;
 *  - Επιστροφές χρημάτων: refunds made in the period.
 * Dates are the shop's local time (Europe/Athens unless SHOP_TIMEZONE says otherwise). Text that
 * starts like a formula is written as text. Amounts are numbers with two decimals.
 */
import ExcelJS from 'exceljs';
import type { Sql } from '../db/sql.js';
import { safeCell } from './contentImport.js';

export const TIMEZONE = process.env.SHOP_TIMEZONE?.trim() || 'Europe/Athens';

export interface AccountingQuery {
  from: string;
  to: string;
  /** Which date puts an order in the period: when it was placed, paid or shipped. */
  basis: 'created' | 'paid' | 'shipped';
  /** 'sales': confirmed orders (and those returned or refunded later); 'all': every order. */
  scope: 'sales' | 'all';
}

const SALES = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'RETURNED', 'REFUNDED'];
const STATUS: Record<string, string> = {
  PENDING: 'Αναμένει πληρωμή με κάρτα',
  AWAITING_PAYMENT: 'Αναμένει κατάθεση',
  CONFIRMED: 'Επιβεβαιώθηκε',
  PROCESSING: 'Ετοιμάζεται',
  SHIPPED: 'Στάλθηκε',
  DELIVERED: 'Παραδόθηκε',
  CANCELLED: 'Ακυρώθηκε',
  RETURNED: 'Επιστράφηκε',
  REFUNDED: 'Επιστροφή χρημάτων',
};
const PAYMENT: Record<string, string> = { card: 'Κάρτα', bank_transfer: 'Κατάθεση', cod: 'Αντικαταβολή' };
const PAYMENT_STATUS: Record<string, string> = {
  unpaid: 'Απλήρωτη',
  pending: 'Σε εξέλιξη',
  paid: 'Πληρωμένη',
  failed: 'Απέτυχε',
  refunded: 'Επιστράφηκε',
  partially_refunded: 'Μερική επιστροφή',
};
const REFUND_STATUS: Record<string, string> = { done: 'Έγινε', pending: 'Σε εξέλιξη', failed: 'Απέτυχε' };

interface OrderRow {
  id: number;
  number: string;
  status: string;
  payment_method: string;
  payment_status: string;
  shipping_method: string;
  shipping_address: Record<string, string | null>;
  invoice: { company: string; vatNumber: string; taxOffice?: string | null; activity?: string | null } | null;
  email: string;
  phone: string | null;
  subtotal: string;
  discount_total: string;
  shipping_total: string;
  cod_fee: string;
  tax_total: string;
  grand_total: string;
  refunded_total: string;
  discount_code: string | null;
  carrier: string | null;
  tracking_number: string | null;
  created_local: string;
  paid_local: string | null;
  shipped_local: string | null;
  lines_total: string;
  lines_tax: string;
}

const local = (col: string) => `to_char(${col} AT TIME ZONE @tz, 'YYYY-MM-DD HH24:MI:SS')`;
/** A local time as written by the database, as an Excel date showing that same time. */
const excelDate = (v: string | null) => (v ? new Date(`${v.replace(' ', 'T')}Z`) : null);
const n = (v: string | number | null | undefined) => (v == null ? null : Math.round(Number(v) * 100) / 100);
const text = (v: unknown) => safeCell(v ?? '');

export async function accountingWorkbook(t: Sql, q: AccountingQuery): Promise<{ workbook: ExcelJS.Workbook; orders: number }> {
  const dateCol = { created: 'o.created_at', paid: 'o.paid_at', shipped: 'o.shipped_at' }[q.basis];
  const params = { tz: TIMEZONE, from: q.from, to: q.to, sales: SALES };
  const inPeriod = `${dateCol} IS NOT NULL AND (${dateCol} AT TIME ZONE @tz)::date BETWEEN @from::date AND @to::date`;
  const scope = q.scope === 'sales' ? ' AND o.status = ANY(@sales::text[])' : '';
  const orders = await t.all<OrderRow>(
    `SELECT o.id, o.number, o.status, o.payment_method, o.payment_status, o.shipping_method, o.shipping_address, o.invoice,
            o.email::text AS email, o.phone, o.subtotal::text AS subtotal, o.discount_total::text AS discount_total,
            o.shipping_total::text AS shipping_total, o.cod_fee::text AS cod_fee, o.tax_total::text AS tax_total,
            o.grand_total::text AS grand_total, o.refunded_total::text AS refunded_total, o.discount_code, o.carrier, o.tracking_number,
            ${local('o.created_at')} AS created_local, ${local('o.paid_at')} AS paid_local, ${local('o.shipped_at')} AS shipped_local,
            COALESCE(l.total, 0)::text AS lines_total, COALESCE(l.tax, 0)::text AS lines_tax
       FROM orders o
       LEFT JOIN LATERAL (SELECT SUM(line_total) AS total, SUM(tax_amount) AS tax FROM order_items WHERE order_id = o.id) l ON true
      WHERE ${inPeriod}${scope}
      ORDER BY ${dateCol}, o.id`,
    params as never,
  );
  const ids = orders.map((o) => o.id);
  const lines = ids.length
    ? await t.all<{ order_id: number; sku: string; barcode: string | null; title: string; size: string | null; quantity: number; unit_price: string; discount: string; tax_rate: string; tax_amount: string; line_total: string }>(
        `SELECT order_id, sku, barcode, title, size, quantity, unit_price::text AS unit_price, discount::text AS discount,
                tax_rate::text AS tax_rate, tax_amount::text AS tax_amount, line_total::text AS line_total
           FROM order_items WHERE order_id = ANY(@ids::int[]) ORDER BY order_id, id`,
        { ids } as never,
      )
    : [];
  const refunds = await t.all<{ number: string; amount: string; reason: string | null; status: string; at: string }>(
    `SELECT o.number, r.amount::text AS amount, r.reason, r.status, ${local('r.created_at')} AS at
       FROM refunds r JOIN orders o ON o.id = r.order_id
      WHERE (r.created_at AT TIME ZONE @tz)::date BETWEEN @from::date AND @to::date
      ORDER BY r.created_at, r.id`,
    params as never,
  );

  const wb = new ExcelJS.Workbook();
  wb.creator = 'E-shop';
  wb.created = new Date();
  const money = { numFmt: '#,##0.00' };
  const date = { numFmt: 'dd/mm/yyyy hh:mm' };
  const head = (ws: ExcelJS.Worksheet) => {
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  };

  // ---- Orders
  const ws = wb.addWorksheet('Παραγγελίες');
  ws.columns = [
    { header: 'Αριθμός', key: 'number', width: 14 },
    { header: 'Ημερομηνία', key: 'created', width: 17, style: date },
    { header: 'Πληρώθηκε', key: 'paid', width: 17, style: date },
    { header: 'Στάλθηκε', key: 'shipped', width: 17, style: date },
    { header: 'Κατάσταση', key: 'status', width: 20 },
    { header: 'Τρόπος πληρωμής', key: 'payment', width: 15 },
    { header: 'Πληρωμή', key: 'paymentStatus', width: 16 },
    { header: 'Παραστατικό', key: 'document', width: 12 },
    { header: 'Επωνυμία', key: 'company', width: 28 },
    { header: 'ΑΦΜ', key: 'vat', width: 13, style: { numFmt: '@' } },
    { header: 'ΔΟΥ', key: 'taxOffice', width: 16 },
    { header: 'Δραστηριότητα', key: 'activity', width: 24 },
    { header: 'Ονοματεπώνυμο', key: 'name', width: 24 },
    { header: 'E-mail', key: 'email', width: 26 },
    { header: 'Τηλέφωνο', key: 'phone', width: 14, style: { numFmt: '@' } },
    { header: 'Διεύθυνση', key: 'street', width: 26 },
    { header: 'Πόλη', key: 'city', width: 14 },
    { header: 'ΤΚ', key: 'postalCode', width: 8, style: { numFmt: '@' } },
    { header: 'Χώρα', key: 'country', width: 6 },
    { header: 'Προϊόντα', key: 'items', width: 12, style: money },
    { header: 'Έκπτωση', key: 'discount', width: 11, style: money },
    { header: 'Μεταφορικά', key: 'shipping', width: 11, style: money },
    { header: 'Αντικαταβολή', key: 'cod', width: 12, style: money },
    { header: 'Σύνολο', key: 'total', width: 12, style: money },
    { header: 'Καθαρή αξία', key: 'net', width: 12, style: money },
    { header: 'ΦΠΑ', key: 'tax', width: 11, style: money },
    { header: 'Επιστροφές χρημάτων', key: 'refunded', width: 12, style: money },
    { header: 'Κωδικός έκπτωσης', key: 'code', width: 14 },
    { header: 'Τρόπος αποστολής', key: 'method', width: 14 },
    { header: 'Courier', key: 'carrier', width: 14 },
    { header: 'Αριθμός αποστολής', key: 'tracking', width: 18, style: { numFmt: '@' } },
  ];
  head(ws);
  const sum = { items: 0, discount: 0, shipping: 0, cod: 0, total: 0, net: 0, tax: 0, refunded: 0 };
  for (const o of orders) {
    const a = o.shipping_address ?? {};
    const row = {
      number: text(o.number),
      created: excelDate(o.created_local),
      paid: excelDate(o.paid_local),
      shipped: excelDate(o.shipped_local),
      status: STATUS[o.status] ?? o.status,
      payment: PAYMENT[o.payment_method] ?? o.payment_method,
      paymentStatus: PAYMENT_STATUS[o.payment_status] ?? o.payment_status,
      document: o.invoice ? 'Τιμολόγιο' : 'Απόδειξη',
      company: text(o.invoice?.company),
      vat: text(o.invoice?.vatNumber),
      taxOffice: text(o.invoice?.taxOffice),
      activity: text(o.invoice?.activity),
      name: text(a.fullName),
      email: text(o.email),
      phone: text(o.phone ?? a.phone),
      street: text(a.street),
      city: text(a.city),
      postalCode: text(a.postalCode),
      country: text(a.country),
      items: n(o.lines_total),
      discount: n(o.discount_total),
      shipping: n(o.shipping_total),
      cod: n(o.cod_fee),
      total: n(o.grand_total),
      net: n(Number(o.grand_total) - Number(o.tax_total)),
      tax: n(o.tax_total),
      refunded: n(o.refunded_total),
      code: text(o.discount_code),
      method: text(o.shipping_method),
      carrier: text(o.carrier),
      tracking: text(o.tracking_number),
    };
    ws.addRow(row);
    for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += row[k] ?? 0;
  }
  if (orders.length) {
    const total = ws.addRow({ number: 'Σύνολο', ...Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, n(v)])) });
    total.font = { bold: true };
  }

  // ---- VAT per rate (lines at their rate; shipping and fees at the standard rate)
  const vat = wb.addWorksheet('ΦΠΑ');
  vat.columns = [
    { header: 'Συντελεστής ΦΠΑ', key: 'rate', width: 30 },
    { header: 'Καθαρή αξία', key: 'net', width: 14, style: money },
    { header: 'ΦΠΑ', key: 'tax', width: 12, style: money },
    { header: 'Σύνολο', key: 'gross', width: 14, style: money },
  ];
  head(vat);
  const byRate = new Map<string, { net: number; tax: number; gross: number }>();
  const add = (key: string, gross: number, tax: number) => {
    const r = byRate.get(key) ?? { net: 0, tax: 0, gross: 0 };
    r.gross += gross;
    r.tax += tax;
    r.net += gross - tax;
    byRate.set(key, r);
  };
  for (const l of lines) add(`${Number(l.tax_rate)}%`, Number(l.line_total), Number(l.tax_amount));
  let feesGross = 0;
  let feesTax = 0;
  for (const o of orders) {
    feesGross += Number(o.shipping_total) + Number(o.cod_fee);
    feesTax += Number(o.tax_total) - Number(o.lines_tax);
  }
  for (const [rate, r] of [...byRate].sort((a, b) => parseFloat(b[0]) - parseFloat(a[0]))) vat.addRow({ rate: `Προϊόντα ${rate}`, net: n(r.net), tax: n(r.tax), gross: n(r.gross) });
  if (feesGross) vat.addRow({ rate: 'Μεταφορικά και αντικαταβολή (κανονικός)', net: n(feesGross - feesTax), tax: n(feesTax), gross: n(feesGross) });
  const allNet = [...byRate.values()].reduce((s, r) => s + r.net, 0) + feesGross - feesTax;
  const allTax = [...byRate.values()].reduce((s, r) => s + r.tax, 0) + feesTax;
  const totalRow = vat.addRow({ rate: 'Σύνολο', net: n(allNet), tax: n(allTax), gross: n(allNet + allTax) });
  totalRow.font = { bold: true };

  // ---- Lines
  const ls = wb.addWorksheet('Γραμμές');
  ls.columns = [
    { header: 'Παραγγελία', key: 'number', width: 14 },
    { header: 'Ημερομηνία', key: 'created', width: 17, style: date },
    { header: 'Κωδικός', key: 'sku', width: 18, style: { numFmt: '@' } },
    { header: 'Barcode', key: 'barcode', width: 15, style: { numFmt: '@' } },
    { header: 'Προϊόν', key: 'title', width: 36 },
    { header: 'Μέγεθος', key: 'size', width: 9 },
    { header: 'Ποσότητα', key: 'quantity', width: 9 },
    { header: 'Τιμή μονάδας', key: 'unit', width: 12, style: money },
    { header: 'Έκπτωση', key: 'discount', width: 10, style: money },
    { header: 'ΦΠΑ %', key: 'rate', width: 7 },
    { header: 'ΦΠΑ', key: 'tax', width: 10, style: money },
    { header: 'Σύνολο', key: 'total', width: 12, style: money },
  ];
  head(ls);
  const orderOf = new Map(orders.map((o) => [o.id, o]));
  for (const l of lines) {
    const o = orderOf.get(l.order_id)!;
    ls.addRow({
      number: text(o.number),
      created: excelDate(o.created_local),
      sku: text(l.sku),
      barcode: text(l.barcode),
      title: text(l.title),
      size: text(l.size),
      quantity: l.quantity,
      unit: n(l.unit_price),
      discount: n(l.discount),
      rate: Number(l.tax_rate),
      tax: n(l.tax_amount),
      total: n(l.line_total),
    });
  }

  // ---- Refunds made in the period (whenever the order was placed)
  const rs = wb.addWorksheet('Επιστροφές χρημάτων');
  rs.columns = [
    { header: 'Ημερομηνία', key: 'at', width: 17, style: date },
    { header: 'Παραγγελία', key: 'number', width: 14 },
    { header: 'Ποσό', key: 'amount', width: 12, style: money },
    { header: 'Αιτία', key: 'reason', width: 40 },
    { header: 'Κατάσταση', key: 'status', width: 12 },
  ];
  head(rs);
  for (const r of refunds)
    rs.addRow({ at: excelDate(r.at), number: text(r.number), amount: n(r.amount), reason: text(r.reason), status: REFUND_STATUS[r.status] ?? r.status });

  return { workbook: wb, orders: orders.length };
}

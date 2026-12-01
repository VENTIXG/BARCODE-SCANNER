/**
 * Admin: orders, refunds, returns, shipping methods, tax rates, discount codes, customers,
 * e-mail (the mail server, the messages and their sending) and notifications. Permissions
 * checked on every route.
 */
import { Router } from 'express';
import { z } from 'zod';
import { trackingLink, trackingTemplate } from '../lib/tracking.js';
import { accountingWorkbook } from '../lib/accounting.js';
import { customerData, deleteCustomer } from '../lib/privacy.js';
import { getSettings } from '../lib/settings.js';
import { getDb } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { emailQueueStatus, resetQueuePause, sendEmail, sendTestEmail } from '../lib/email.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { fromCents, normDecimal, toCents } from '../lib/money.js';
import { cancelOrder, lockOrder, markPaid, queueReturn } from '../lib/orders.js';
import { refundCard } from '../lib/payments.js';
import { candidate, mailConfig, mailSettingsView, removeMailSettings, saveMailSettings, smtpFromEnvironment, smtpSchema, verifyMailServer } from '../lib/mailer.js';
import { publicBase } from '../lib/publicUrl.js';
import { actorOf, requirePermission, type AuthedRequest } from '../middleware/auth.js';

export const commerceRouter = Router();

const id = (v: unknown) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 2_147_483_647) throw badRequest('Invalid id');
  return n;
};
const amount = z.string().trim().regex(/^\d{1,10}([.,]\d{1,2})?$/).transform((s) => normDecimal(s.replace(',', '.'), 2)!);
const page = z.object({ page: z.coerce.number().int().min(1).max(100_000).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) });

async function orderEvent(t: import('../db/sql.js').Sql, orderId: number, type: string, message: string | null, userId: number) {
  await t.run('INSERT INTO order_events (order_id, type, message, user_id) VALUES (?, ?, ?, ?)', orderId, type, message, userId);
}

// ---- Orders ---------------------------------------------------------------------------------

commerceRouter.get('/orders', requirePermission('orders.view'), async (req, res) => {
  const q = page.extend({ status: z.string().max(30).optional(), q: z.string().max(100).optional(), attention: z.enum(['1', 'true']).optional() }).parse(req.query);
  const params = { status: q.status ?? null, q: q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null, att: Boolean(q.attention), limit: q.pageSize, offset: (q.page - 1) * q.pageSize };
  const where = `(@status::text IS NULL OR status = @status) AND (@att::boolean = false OR attention IS NOT NULL)
    AND (@q::text IS NULL OR number ILIKE @q OR email ILIKE @q OR shipping_address->>'fullName' ILIKE @q)`;
  const rows = await getDb().all(
    `SELECT id, number, status, payment_method, payment_status, stock_status, email::text AS email, shipping_address->>'fullName' AS customer,
            grand_total::text AS grand_total, attention, created_at FROM orders WHERE ${where} ORDER BY id DESC LIMIT @limit OFFSET @offset`,
    params,
  );
  const total = await getDb().value<number>(`SELECT COUNT(*) FROM orders WHERE ${where}`, params);
  res.json({ data: { items: rows, total, page: q.page, pageSize: q.pageSize } });
});

commerceRouter.get('/orders/:id', requirePermission('orders.view'), async (req, res) => {
  const db = getDb();
  const oid = id(req.params.id);
  const o = await db.get(
    `SELECT o.*, o.email::text AS email, o.subtotal::text AS subtotal, o.discount_total::text AS discount_total, o.shipping_total::text AS shipping_total,
            o.cod_fee::text AS cod_fee, o.tax_total::text AS tax_total, o.grand_total::text AS grand_total, o.refunded_total::text AS refunded_total
       FROM orders o WHERE id = ?`,
    oid,
  );
  if (!o) throw notFound('Order not found');
  delete o.access_hash;
  const [items, events, payments, refunds, commitments] = await Promise.all([
    db.all('SELECT id, product_id, sku, barcode, title, size, quantity, unit_price::text AS unit_price, discount::text AS discount, tax_rate::text AS tax_rate, tax_amount::text AS tax_amount, line_total::text AS line_total FROM order_items WHERE order_id = ? ORDER BY id', oid),
    db.all('SELECT e.type, e.message, e.created_at, u.email::text AS user_email FROM order_events e LEFT JOIN users u ON u.id = e.user_id WHERE order_id = ? ORDER BY e.id', oid),
    db.all('SELECT id, provider, provider_ref, amount::text AS amount, status, created_at, updated_at FROM payments WHERE order_id = ? ORDER BY id', oid),
    db.all('SELECT id, amount::text AS amount, reason, status, provider_ref, created_at FROM refunds WHERE order_id = ? ORDER BY id', oid),
    db.all('SELECT id, kind, status, attempts, message, warehouse_ref, created_at, fetched_at, closed_at FROM warehouse_commitments WHERE order_id = ? ORDER BY id', oid),
  ]);
  res.json({ data: { ...o, items, events, payments, refunds, commitments } });
});

commerceRouter.post('/orders/:id/mark-paid', requirePermission('orders.manage'), async (req: AuthedRequest, res) => {
  const oid = id(req.params.id);
  const r = await getDb().tx(async (t) => {
    const o = await lockOrder(t, oid);
    if (!o) throw notFound('Order not found');
    if (o.payment_method === 'card') throw badRequest('Card payments are confirmed by the payment provider');
    await t.run("INSERT INTO payments (order_id, provider, amount, status) VALUES (?, ?, ?, 'paid')", oid, o.payment_method, o.grand_total);
    const out = await markPaid(t, oid, `marked paid by ${req.staff!.email}`, req.staff!.id);
    await audit(t, actorOf(req), 'ORDER.MARK_PAID', 'order', oid);
    return out;
  });
  res.json({ data: r });
});

const TRANSITIONS: Record<string, { from: string[]; to: string }> = {
  process: { from: ['CONFIRMED'], to: 'PROCESSING' },
  ship: { from: ['CONFIRMED', 'PROCESSING'], to: 'SHIPPED' },
  deliver: { from: ['SHIPPED'], to: 'DELIVERED' },
};

for (const action of Object.keys(TRANSITIONS))
commerceRouter.post(`/orders/:id/${action}`, requirePermission('orders.manage'), async (req: AuthedRequest, res) => {
  const oid = id(req.params.id);
  const body = z.object({ carrier: z.string().trim().max(100).optional(), trackingNumber: z.string().trim().max(100).optional() }).strict().parse(req.body ?? {});
  await getDb().tx(async (t) => {
    const o = await lockOrder(t, oid);
    if (!o) throw notFound('Order not found');
    const tr = TRANSITIONS[action];
    if (!tr.from.includes(o.status)) throw conflict(`Cannot ${action} an order that is ${o.status}`, 'BAD_TRANSITION');
    if (action === 'ship' && o.stock_status !== 'committed') throw conflict('The warehouse has not dispatched the stock yet', 'STOCK_NOT_COMMITTED');
    // Shipping: the courier of the order's shipping method unless one is given, and the link to
    // its tracking page when the method has one.
    const method = action === 'ship'
      ? await t.get<{ carrier: string | null; tracking_url: string | null }>(
          'SELECT carrier, tracking_url FROM shipping_methods WHERE code = (SELECT shipping_method FROM orders WHERE id = ?)',
          oid,
        )
      : undefined;
    const carrier = body.carrier || method?.carrier || null;
    const tracking = body.trackingNumber || null;
    const link = action === 'ship' ? trackingLink(method?.tracking_url, tracking) : null;
    await t.run(
      `UPDATE orders SET status = ?, updated_at = now(), carrier = COALESCE(?, carrier), tracking_number = COALESCE(?, tracking_number),
              tracking_url = COALESCE(?, tracking_url), shipped_at = CASE WHEN ? = 'SHIPPED' THEN now() ELSE shipped_at END WHERE id = ?`,
      tr.to,
      carrier,
      tracking,
      link,
      tr.to,
      oid,
    );
    await orderEvent(t, oid, tr.to, tracking ? `${carrier ?? ''} ${tracking}`.trim() : null, req.staff!.id);
    if (tr.to === 'SHIPPED') await sendEmail(t, o.email, 'order_shipped', { number: o.number, carrier: carrier ?? '', tracking: tracking ?? '', trackingUrl: link ?? '' });
    await audit(t, actorOf(req), `ORDER.${tr.to}`, 'order', oid, body);
  });
  res.json({ data: { ok: true } });
});

commerceRouter.post('/orders/:id/cancel', requirePermission('orders.manage'), async (req: AuthedRequest, res) => {
  const oid = id(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(1).max(500) }).parse(req.body);
  await getDb().tx(async (t) => {
    await cancelOrder(t, oid, reason, req.staff!.id);
    await audit(t, actorOf(req), 'ORDER.CANCEL', 'order', oid, { reason });
  });
  res.json({ data: { ok: true } });
});

/** The parcel came back to the shop: the stock goes back into the warehouse (a receipt). */
commerceRouter.post('/orders/:id/return-received', requirePermission('orders.manage'), async (req: AuthedRequest, res) => {
  const oid = id(req.params.id);
  const { notes } = z.object({ notes: z.string().max(1000).optional() }).parse(req.body ?? {});
  await getDb().tx(async (t) => {
    const o = await lockOrder(t, oid);
    if (!o) throw notFound('Order not found');
    if (!['SHIPPED', 'DELIVERED'].includes(o.status)) throw conflict('Only shipped orders can be returned', 'BAD_TRANSITION');
    await queueReturn(t, oid);
    await t.run("UPDATE orders SET status = 'RETURNED', updated_at = now() WHERE id = ?", oid);
    await orderEvent(t, oid, 'RETURNED', notes ?? null, req.staff!.id);
    await audit(t, actorOf(req), 'ORDER.RETURN_RECEIVED', 'order', oid, { notes });
  });
  res.json({ data: { ok: true } });
});

commerceRouter.post('/orders/:id/refund', requirePermission('refunds.manage'), async (req: AuthedRequest, res) => {
  const oid = id(req.params.id);
  const body = z.object({ amount, reason: z.string().trim().min(1).max(500) }).strict().parse(req.body);
  const db = getDb();
  // Checked and reserved first, so two clicks cannot refund twice.
  const prepared = await db.tx(async (t) => {
    const o = await lockOrder(t, oid);
    if (!o) throw notFound('Order not found');
    if (o.payment_status !== 'paid' && o.payment_status !== 'partially_refunded') throw conflict('Nothing paid to refund', 'NOT_PAID');
    const left = toCents(o.grand_total) - toCents(o.refunded_total);
    const cents = toCents(body.amount);
    if (cents <= 0 || cents > left) throw badRequest(`At most ${fromCents(left)} can be refunded`, 'REFUND_TOO_LARGE');
    const card = await t.get<{ id: number; intent: string | null }>(
      "SELECT id, details->>'payment_intent' AS intent FROM payments WHERE order_id = ? AND provider = 'stripe' AND status IN ('paid','partially_refunded') ORDER BY id DESC LIMIT 1",
      oid,
    );
    const refundId = await t.value<number>(
      "INSERT INTO refunds (order_id, payment_id, amount, reason, status, user_id) VALUES (?, ?, ?, ?, 'pending', ?) RETURNING id",
      oid,
      card?.id ?? null,
      body.amount,
      body.reason,
      req.staff!.id,
    );
    await t.run('UPDATE orders SET refunded_total = refunded_total + ? WHERE id = ?', body.amount, oid);
    return { refundId: refundId!, card, cents, full: cents === left && toCents(o.refunded_total) + cents === toCents(o.grand_total), number: o.number, email: o.email };
  });
  let providerRef: string | null = null;
  let status: 'done' | 'failed' = 'done';
  let error: string | null = null;
  if (prepared.card?.intent) {
    try {
      providerRef = (await refundCard(prepared.card.intent, prepared.cents, `refund-${prepared.refundId}`)).ref;
    } catch (e) {
      status = 'failed';
      error = (e as Error).message;
    }
  }
  await db.tx(async (t) => {
    await t.run('UPDATE refunds SET status = ?, provider_ref = ? WHERE id = ?', status, providerRef, prepared.refundId);
    if (status === 'failed') {
      await t.run('UPDATE orders SET refunded_total = refunded_total - ? WHERE id = ?', body.amount, oid);
    } else {
      await t.run(
        `UPDATE orders SET payment_status = CASE WHEN refunded_total >= grand_total THEN 'refunded' ELSE 'partially_refunded' END,
                status = CASE WHEN refunded_total >= grand_total AND status IN ('CANCELLED','RETURNED') THEN 'REFUNDED' ELSE status END,
                attention = CASE WHEN refunded_total >= grand_total THEN NULL ELSE attention END, updated_at = now() WHERE id = ?`,
        oid,
      );
      await orderEvent(t, oid, 'REFUNDED', `${body.amount} EUR: ${body.reason}${prepared.card ? ' (card)' : ' (manual: pay it back yourself)'}`, req.staff!.id);
      await sendEmail(t, prepared.email, 'order_refunded', { number: prepared.number, amount: body.amount.replace('.', ',') });
    }
    await audit(t, actorOf(req), 'ORDER.REFUND', 'order', oid, { amount: body.amount, status, error });
  });
  if (status === 'failed') throw conflict(`The payment provider refused the refund: ${error}`, 'REFUND_FAILED');
  res.json({ data: { refundId: prepared.refundId, status, providerRef } });
});

commerceRouter.post('/orders/:id/clear-attention', requirePermission('orders.manage'), async (req: AuthedRequest, res) => {
  const oid = id(req.params.id);
  await getDb().tx(async (t) => {
    await t.run('UPDATE orders SET attention = NULL WHERE id = ?', oid);
    await orderEvent(t, oid, 'ATTENTION_CLEARED', null, req.staff!.id);
  });
  res.json({ data: { ok: true } });
});

// ---- Orders for the accountant (lib/accounting.ts) ---------------------------------------------

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'A date');
commerceRouter.get('/reports/orders.xlsx', requirePermission('reports.financial'), async (req: AuthedRequest, res) => {
  const q = z
    .object({ from: day, to: day, basis: z.enum(['created', 'paid', 'shipped']).default('created'), scope: z.enum(['sales', 'all']).default('sales') })
    .strict()
    .refine((v) => v.from <= v.to, { message: 'The start date is after the end date', path: ['to'] })
    .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 366 * 86_400_000, { message: 'At most one year at a time', path: ['to'] })
    .parse(req.query);
  const db = getDb();
  const { workbook, orders } = await accountingWorkbook(db, q);
  // Customers' personal data leaves the shop: recorded.
  await audit(db, actorOf(req), 'REPORT.ORDERS_EXPORT', 'report', undefined, { ...q, orders });
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="paraggelies_${q.from}_${q.to}.xlsx"`,
    'Cache-Control': 'no-store',
  });
  await workbook.xlsx.write(res);
  res.end();
});

// ---- Shipping, tax, discounts ----------------------------------------------------------------

const shippingSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9_-]{2,40}$/),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['flat', 'pickup']),
  price: amount,
  freeOver: amount.nullable(),
  countries: z.string().trim().regex(/^[A-Z]{2}(,[A-Z]{2})*$/),
  codAllowed: z.boolean(),
  codFee: amount,
  active: z.boolean(),
  sort: z.number().int().min(0).max(1000),
  /** The courier's name, filled into the shipping form. */
  carrier: z.string().trim().max(100).nullable().optional(),
  /** The courier's tracking page, with {tracking} where the number goes ('' or null: none). */
  trackingUrl: z.union([z.literal(''), trackingTemplate]).nullable().optional(),
});

commerceRouter.get('/shipping-methods', requirePermission('orders.view'), async (_req, res) => {
  res.json({
    data: await getDb().all(
      `SELECT id, code, name, kind, price::text AS price, free_over::text AS "freeOver", countries, cod_allowed AS "codAllowed", cod_fee::text AS "codFee", active, sort,
              carrier, tracking_url AS "trackingUrl" FROM shipping_methods ORDER BY sort, id`,
    ),
  });
});

commerceRouter.post('/shipping-methods', requirePermission('commerce.manage'), async (req: AuthedRequest, res) => {
  const b = shippingSchema.strict().parse(req.body);
  const newId = await getDb().tx(async (t) => {
    const i = await t.value<number>(
      'INSERT INTO shipping_methods (code, name, kind, price, free_over, countries, cod_allowed, cod_fee, active, sort, carrier, tracking_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      b.code, b.name, b.kind, b.price, b.freeOver, b.countries, b.codAllowed, b.codFee, b.active, b.sort, b.carrier || null, b.trackingUrl || null,
    );
    await audit(t, actorOf(req), 'SHIPPING.CREATE', 'shipping_method', i, b);
    return i;
  });
  res.status(201).json({ data: { id: newId } });
});

commerceRouter.patch('/shipping-methods/:id', requirePermission('commerce.manage'), async (req: AuthedRequest, res) => {
  const sid = id(req.params.id);
  const b = shippingSchema.partial().strict().parse(req.body);
  const cols: Record<string, string> = { code: 'code', name: 'name', kind: 'kind', price: 'price', freeOver: 'free_over', countries: 'countries', codAllowed: 'cod_allowed', codFee: 'cod_fee', active: 'active', sort: 'sort', carrier: 'carrier', trackingUrl: 'tracking_url' };
  const entries = Object.entries(b).map(([k, v]) => [k, (k === 'carrier' || k === 'trackingUrl') && v === '' ? null : v] as const);
  if (!entries.length) return res.json({ data: { ok: true } });
  await getDb().tx(async (t) => {
    const r = await t.run(`UPDATE shipping_methods SET ${entries.map(([k]) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`, ...entries.map(([, v]) => v as string), sid);
    if (!r.changes) throw notFound();
    await audit(t, actorOf(req), 'SHIPPING.UPDATE', 'shipping_method', sid, b);
  });
  res.json({ data: { ok: true } });
});

commerceRouter.get('/tax-rates', requirePermission('orders.view'), async (_req, res) => {
  res.json({ data: await getDb().all('SELECT tax_class AS "taxClass", name, rate::text AS rate FROM tax_rates ORDER BY rate DESC') });
});

commerceRouter.put('/tax-rates/:taxClass', requirePermission('commerce.manage'), async (req: AuthedRequest, res) => {
  const taxClass = z.string().regex(/^[a-z_]{2,40}$/).parse(req.params.taxClass);
  const b = z.object({ name: z.string().trim().min(1).max(100), rate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/) }).strict().parse(req.body);
  await getDb().tx(async (t) => {
    await t.run('INSERT INTO tax_rates (tax_class, name, rate) VALUES (?, ?, ?) ON CONFLICT (tax_class) DO UPDATE SET name = EXCLUDED.name, rate = EXCLUDED.rate', taxClass, b.name, b.rate);
    await audit(t, actorOf(req), 'TAX.SET', 'tax_rate', taxClass, b);
  });
  res.json({ data: { ok: true } });
});

const discountSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{3,40}$/),
  kind: z.enum(['percent', 'fixed', 'free_shipping']),
  value: amount,
  minSubtotal: amount.nullable(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  maxUses: z.number().int().positive().nullable(),
  active: z.boolean(),
});

commerceRouter.get('/discounts', requirePermission('orders.view'), async (_req, res) => {
  res.json({
    data: await getDb().all(
      `SELECT id, code::text AS code, kind, value::text AS value, min_subtotal::text AS "minSubtotal", starts_at AS "startsAt", ends_at AS "endsAt",
              max_uses AS "maxUses", used, active, created_at FROM discount_codes ORDER BY id DESC`,
    ),
  });
});

commerceRouter.post('/discounts', requirePermission('commerce.manage'), async (req: AuthedRequest, res) => {
  const b = discountSchema.strict().parse(req.body);
  if (b.kind === 'percent' && Number(b.value) > 100) throw badRequest('A percentage cannot be over 100');
  const newId = await getDb().tx(async (t) => {
    const i = await t.value<number>(
      'INSERT INTO discount_codes (code, kind, value, min_subtotal, starts_at, ends_at, max_uses, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      b.code, b.kind, b.value, b.minSubtotal, b.startsAt, b.endsAt, b.maxUses, b.active,
    );
    await audit(t, actorOf(req), 'DISCOUNT.CREATE', 'discount', i, b);
    return i;
  });
  res.status(201).json({ data: { id: newId } });
});

commerceRouter.patch('/discounts/:id', requirePermission('commerce.manage'), async (req: AuthedRequest, res) => {
  const did = id(req.params.id);
  const b = z.object({ active: z.boolean(), endsAt: z.iso.datetime().nullable(), maxUses: z.number().int().positive().nullable() }).partial().strict().parse(req.body);
  const cols: Record<string, string> = { active: 'active', endsAt: 'ends_at', maxUses: 'max_uses' };
  const entries = Object.entries(b);
  if (entries.length)
    await getDb().tx(async (t) => {
      const r = await t.run(`UPDATE discount_codes SET ${entries.map(([k]) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`, ...entries.map(([, v]) => v as string), did);
      if (!r.changes) throw notFound();
      await audit(t, actorOf(req), 'DISCOUNT.UPDATE', 'discount', did, b);
    });
  res.json({ data: { ok: true } });
});

// ---- Customers, e-mails, notifications, reports ---------------------------------------------

commerceRouter.get('/customers', requirePermission('customers.view'), async (req, res) => {
  const q = page.extend({ q: z.string().max(100).optional() }).parse(req.query);
  const like = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  res.json({
    data: await getDb().all(
      `SELECT c.id, c.email::text AS email, c.full_name, c.phone, c.email_verified_at, c.is_active, c.created_at,
              (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS orders
         FROM customers c WHERE (?::text IS NULL OR c.email ILIKE ? OR c.full_name ILIKE ?) ORDER BY c.id DESC LIMIT ? OFFSET ?`,
      like, like, like, q.pageSize, (q.page - 1) * q.pageSize,
    ),
  });
});

/** GDPR: a customer's data, for staff to send them on request (lib/privacy.ts). */
commerceRouter.get('/customers/:id/export', requirePermission('customers.view'), async (req: AuthedRequest, res) => {
  const cid = id(req.params.id);
  const db = getDb();
  const data = await customerData(db, cid, (await getSettings(db)).storeName);
  if (!data) throw notFound('Customer not found');
  await audit(db, actorOf(req), 'CUSTOMER.EXPORT', 'customer', cid, { by: 'staff' });
  res
    .set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="customer-${cid}.json"`, 'Cache-Control': 'no-store' })
    .send(JSON.stringify(data, null, 2));
});

/** GDPR: the customer asked for their account to be deleted (by e-mail, phone, in person). */
commerceRouter.post('/customers/:id/delete', requirePermission('customers.manage'), async (req: AuthedRequest, res) => {
  const cid = id(req.params.id);
  const done = await getDb().tx(async (t) => {
    const r = await deleteCustomer(t, cid);
    if (!r) throw notFound('Customer not found');
    await audit(t, actorOf(req), 'CUSTOMER.DELETED', 'customer', cid, { by: 'staff', ordersKept: r.orders });
    await sendEmail(t, r.email, 'account_deleted', {});
    return r;
  });
  res.json({ data: { ordersKept: done.orders } });
});

// ---- E-mail ---------------------------------------------------------------------------------

commerceRouter.get('/emails', requirePermission('settings.manage'), async (req, res) => {
  const q = page.extend({ status: z.enum(['captured', 'pending', 'sent', 'failed']).optional() }).parse(req.query);
  res.json({
    data: await getDb().all(
      `SELECT id, to_address, subject, body, template, status, error, attempts, next_attempt_at, sent_at, created_at
         FROM emails WHERE (?::text IS NULL OR status = ?) ORDER BY id DESC LIMIT ? OFFSET ?`,
      q.status ?? null, q.status ?? null, q.pageSize, (q.page - 1) * q.pageSize,
    ),
  });
});

/** A message that failed, or was only kept while no mail server was set, goes into the queue again. */
commerceRouter.post('/emails/:id/send', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const emailId = id(req.params.id);
  await getDb().tx(async (t) => {
    if (!(await mailConfig(t))) throw badRequest('Set the mail server first (Settings → E-mail)', 'SMTP_NOT_SET');
    const r = await t.run(
      "UPDATE emails SET status = 'pending', attempts = 0, error = NULL, next_attempt_at = NULL, queued_at = now() WHERE id = ? AND status IN ('failed', 'captured')",
      emailId,
    );
    if (!r.changes) throw conflict('This message is already sent or waiting to be sent', 'EMAIL_NOT_RESENDABLE');
    await audit(t, actorOf(req), 'EMAIL.RESEND', 'email', String(emailId));
  });
  resetQueuePause();
  res.status(202).json({ data: { ok: true } });
});

async function mailStatus(t: import('../db/sql.js').Sql) {
  return { ...(await mailSettingsView(t)), publicUrl: await publicBase(t), queue: await emailQueueStatus(t) };
}

commerceRouter.get('/email-settings', requirePermission('settings.manage'), async (_req, res) => {
  res.json({ data: await mailStatus(getDb()) });
});

const mailBody = smtpSchema.extend({ password: z.string().max(500).nullish() });

/** Saved only after the server accepted the connection and the sign-in. The password is never sent back. */
commerceRouter.put('/email-settings', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  if (smtpFromEnvironment()) throw conflict('The mail server is set by the server environment (SHOP_SMTP_*)', 'SMTP_FROM_ENVIRONMENT');
  const { password, ...settings } = mailBody.parse(req.body);
  const db = getDb();
  if (!(await publicBase(db))) throw badRequest("Set the shop's public address first (Settings → Store): links in e-mails need it", 'NO_PUBLIC_URL');
  const c = await candidate(db, settings, password);
  await verifyMailServer(c);
  const data = await db.tx(async (t) => {
    await saveMailSettings(t, settings, password);
    // Messages kept while no server was set stay as they are; new ones are sent from now on.
    await audit(t, actorOf(req), 'SETTINGS.EMAIL', 'settings', 'smtp', { ...settings, password: password ? 'changed' : 'kept' });
    return mailStatus(t);
  });
  resetQueuePause();
  res.json({ data });
});

commerceRouter.delete('/email-settings', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  if (smtpFromEnvironment()) throw conflict('The mail server is set by the server environment (SHOP_SMTP_*)', 'SMTP_FROM_ENVIRONMENT');
  const data = await getDb().tx(async (t) => {
    await removeMailSettings(t);
    await audit(t, actorOf(req), 'SETTINGS.EMAIL_REMOVED', 'settings', 'smtp');
    return mailStatus(t);
  });
  res.json({ data });
});

/** Sends a test message now with the saved server (not through the queue) and says what happened. */
commerceRouter.post('/email-settings/test', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const { to } = z.object({ to: z.email().max(200) }).strict().parse(req.body);
  const db = getDb();
  const c = await mailConfig(db);
  if (!c) throw badRequest('Set the mail server first', 'SMTP_NOT_SET');
  await sendTestEmail(db, c, to);
  resetQueuePause();
  res.json({ data: { ok: true } });
});

commerceRouter.get('/notifications', requirePermission('dashboard.view'), async (req, res) => {
  const unread = req.query.unread === '1';
  res.json({ data: await getDb().all(`SELECT id, type, message, entity_type, entity_id, created_at, read_at FROM notifications ${unread ? 'WHERE read_at IS NULL' : ''} ORDER BY id DESC LIMIT 200`) });
});

commerceRouter.post('/notifications/read', requirePermission('dashboard.view'), async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.number().int().positive()).max(500).optional() }).parse(req.body ?? {});
  if (ids?.length) await getDb().run('UPDATE notifications SET read_at = now() WHERE read_at IS NULL AND id IN (SELECT jsonb_array_elements_text(?::jsonb)::int)', JSON.stringify(ids));
  else await getDb().run('UPDATE notifications SET read_at = now() WHERE read_at IS NULL');
  res.json({ data: { ok: true } });
});

commerceRouter.get('/reports/sales', requirePermission('reports.financial'), async (req, res) => {
  const q = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }).parse(req.query);
  const rows = await getDb().all(
    `SELECT to_char(date_trunc('day', paid_at AT TIME ZONE 'Europe/Athens'), 'YYYY-MM-DD') AS day, COUNT(*) AS orders,
            SUM(grand_total)::text AS revenue, SUM(tax_total)::text AS tax, SUM(refunded_total)::text AS refunded
       FROM orders WHERE paid_at IS NOT NULL
        AND (?::date IS NULL OR paid_at >= ?::date) AND (?::date IS NULL OR paid_at < ?::date + 1)
      GROUP BY 1 ORDER BY 1`,
    q.from ?? null, q.from ?? null, q.to ?? null, q.to ?? null,
  );
  res.json({ data: rows });
});

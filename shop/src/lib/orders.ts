/**
 * Orders and stock reservations.
 *
 *  checkout   one transaction: prices and stock re-checked on the server with the stock rows
 *             locked, the order written, every line reserved (inventory.reserved). Two buyers
 *             of the last unit: the second sees INSUFFICIENT_STOCK, never a second sale.
 *  payment    card: Stripe page, stock held cardReservationMinutes; bank transfer: held
 *             bankTransferHours; cash on delivery: confirmed at once.
 *  confirmed  a "dispatch" commitment is queued for the warehouse (the owner of physical
 *             stock). The warehouse collects it, posts a dispatch document, then acknowledges:
 *             only then is the reservation closed (its stock left the warehouse's count).
 *  expired    unpaid orders past their time are cancelled and their stock released.
 *  cancelled  before the warehouse dispatched: released. After: a "return" commitment puts the
 *             stock back in the warehouse (a receipt).
 *
 * If the warehouse has not been heard from for warehouseStaleMinutes, orders are still taken
 * against the last known stock but marked for a person to check (attention), never silently.
 */
import type { Invoice } from './invoice.js';
import crypto from 'node:crypto';
import type { Sql } from '../db/sql.js';
import { conflict, notFound, badRequest, HttpError } from './errors.js';
import { fromCents, toCents } from './money.js';
import { quote, type Quote } from './pricing.js';
import { getSettings, type Settings } from './settings.js';
import { sendEmail, notify } from './email.js';
import { amountText } from './payments.js';

const PAYMENT_NAMES: Record<string, string> = { card: 'Κάρτα', bank_transfer: 'Τραπεζική κατάθεση', cod: 'Αντικαταβολή' };

export type PaymentMethod = 'card' | 'bank_transfer' | 'cod';

export interface Address {
  fullName: string;
  phone?: string | null;
  street: string;
  city: string;
  postalCode: string;
  region?: string | null;
  country: string;
}

export interface CheckoutInput {
  lines: { productId: number; quantity: number }[];
  email: string;
  phone?: string | null;
  shippingAddress: Address;
  billingAddress?: Address | null;
  /** Company details for an invoice ("Τιμολόγιο"); none for a receipt. */
  invoice?: Invoice | null;
  shippingMethod: string;
  paymentMethod: PaymentMethod;
  discountCode?: string | null;
  notes?: string | null;
  /** The total the customer saw; a different total is refused (PRICE_CHANGED) with the new quote. */
  expectedTotal: string;
  customerId?: number | null;
}

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

async function event(t: Sql, orderId: number, type: string, message?: string, userId?: number | null) {
  await t.run('INSERT INTO order_events (order_id, type, message, user_id) VALUES (?, ?, ?, ?)', orderId, type, message ?? null, userId ?? null);
}

export async function warehouseLastSeen(t: Sql) {
  return (await t.value<string>("SELECT value FROM integration_state WHERE key = 'warehouse_last_seen'")) ?? null;
}

export async function placeOrder(t: Sql, input: CheckoutInput): Promise<{ orderId: number; number: string; accessToken: string; quote: Quote }> {
  const settings = await getSettings(t);
  if (!settings.paymentMethods[input.paymentMethod]) throw badRequest('This payment method is not available', 'PAYMENT_METHOD_DISABLED');
  const q = await quote(t, settings, {
    lines: input.lines,
    shippingMethod: input.shippingMethod,
    paymentMethod: input.paymentMethod,
    discountCode: input.discountCode,
    country: input.shippingAddress.country,
    lock: true,
  });
  if (!q.lines.length && !q.problems.length) throw badRequest('The cart is empty', 'EMPTY_CART');
  if (q.problems.length) throw conflict('Some products are not available in the quantity requested', 'STOCK_PROBLEM', { problems: q.problems });
  if (q.shippingError) throw badRequest(`Shipping: ${q.shippingError}`, q.shippingError);
  if (input.discountCode && q.discountError) throw badRequest(`Discount code: ${q.discountError}`, q.discountError);
  if (toCents(input.expectedTotal) !== q.grandTotal) throw new HttpError(409, 'Prices changed: please review the new total', 'PRICE_CHANGED', { grandTotal: fromCents(q.grandTotal) });

  // Discount codes with a use limit: counted atomically.
  if (q.discountCode) {
    const used = await t.run('UPDATE discount_codes SET used = used + 1 WHERE code = ? AND (max_uses IS NULL OR used < max_uses)', q.discountCode);
    if (!used.changes) throw conflict('The discount code was just used up', 'CODE_USED_UP');
  }

  const seq = (await t.value<number>("SELECT nextval('order_number_seq')"))!;
  const number = `${new Date().getUTCFullYear()}-${String(seq).padStart(6, '0')}`;
  const accessToken = crypto.randomBytes(24).toString('base64url');
  const status = input.paymentMethod === 'cod' ? 'CONFIRMED' : input.paymentMethod === 'bank_transfer' ? 'AWAITING_PAYMENT' : 'PENDING';
  const expiresMinutes = input.paymentMethod === 'card' ? settings.cardReservationMinutes : input.paymentMethod === 'bank_transfer' ? settings.bankTransferHours * 60 : null;
  const lastSeen = await warehouseLastSeen(t);
  const stale = !lastSeen || Date.now() - new Date(lastSeen).getTime() > settings.warehouseStaleMinutes * 60_000;
  const attention = stale ? `STOCK_UNCONFIRMED: no contact with the warehouse since ${lastSeen ?? 'never'}` : null;

  const orderId = (await t.value<number>(
    `INSERT INTO orders (number, access_hash, customer_id, email, phone, status, payment_method, payment_status, stock_status, shipping_method,
                         shipping_address, billing_address, subtotal, discount_total, shipping_total, cod_fee, tax_total, grand_total,
                         prices_include_tax, discount_code, customer_notes, attention, invoice, reservation_expires_at)
     VALUES (@number, @hash, @customer, @email, @phone, @status, @pm, @ps, 'reserved', @ship, @addr::jsonb, @billing::jsonb, @subtotal, @discount,
             @shipping, @cod, @tax, @total, @inclusive, @code, @notes, @attention, @invoice::jsonb,
             CASE WHEN @minutes::int IS NULL THEN NULL ELSE now() + make_interval(mins => @minutes::int) END)
     RETURNING id`,
    {
      number,
      hash: hashToken(accessToken),
      customer: input.customerId ?? null,
      email: input.email,
      phone: input.phone ?? input.shippingAddress.phone ?? null,
      status,
      pm: input.paymentMethod,
      ps: input.paymentMethod === 'card' ? 'pending' : 'unpaid',
      ship: input.shippingMethod,
      addr: JSON.stringify(input.shippingAddress),
      billing: input.billingAddress ? JSON.stringify(input.billingAddress) : null,
      subtotal: fromCents(q.subtotal),
      discount: fromCents(q.discountTotal),
      shipping: fromCents(q.shippingTotal),
      cod: fromCents(q.codFee),
      tax: fromCents(q.taxTotal),
      total: fromCents(q.grandTotal),
      inclusive: q.pricesIncludeTax,
      code: q.discountCode,
      notes: input.notes ?? null,
      attention,
      invoice: input.invoice ? JSON.stringify(input.invoice) : null,
      minutes: expiresMinutes,
    },
  ))!;

  for (const l of q.lines) {
    await t.run(
      `INSERT INTO order_items (order_id, product_id, external_id, sku, barcode, title, size, quantity, unit_price, discount, tax_class, tax_rate, tax_amount, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      orderId,
      l.productId,
      l.externalId,
      l.sku,
      l.barcode,
      l.title,
      l.size,
      l.quantity,
      fromCents(l.unitPrice),
      fromCents(l.discount),
      l.taxClass,
      l.taxRate,
      fromCents(l.tax),
      fromCents(l.total),
    );
    // Guarded update: even if something bypassed the lock, stock can never be over-reserved.
    const ok = await t.run(
      'UPDATE inventory SET reserved = reserved + @q, updated_at = now() WHERE product_id = @p AND physical - reserved - @buffer >= @q',
      { q: l.quantity, p: l.productId, buffer: settings.stockBuffer },
    );
    if (!ok.changes) throw conflict('Some products are not available in the quantity requested', 'STOCK_PROBLEM', { problems: [{ productId: l.productId, code: 'INSUFFICIENT_STOCK' }] });
    await t.run('INSERT INTO stock_reservations (order_id, product_id, quantity) VALUES (?, ?, ?)', orderId, l.productId, l.quantity);
  }
  await event(t, orderId, 'CREATED', `${input.paymentMethod}, ${fromCents(q.grandTotal)} EUR`);
  if (attention) {
    await event(t, orderId, 'ATTENTION', attention);
    await notify(t, 'ORDER_ATTENTION', `Παραγγελία ${number}: έγινε χωρίς πρόσφατη επικοινωνία με την αποθήκη· ελέγξτε ότι υπάρχει το απόθεμα`, 'order', orderId);
  }
  if (status === 'CONFIRMED') await queueDispatch(t, orderId);
  await notify(t, 'NEW_ORDER', `Νέα παραγγελία ${number}: ${amountText(q.grandTotal)} € (${PAYMENT_NAMES[input.paymentMethod]})`, 'order', orderId);
  const extra =
    input.paymentMethod === 'bank_transfer'
      ? `Στοιχεία κατάθεσης:\n${settings.bankDetails}\nΑιτιολογία: ${number}\nΤο απόθεμα κρατείται για ${settings.bankTransferHours} ώρες.`
      : input.paymentMethod === 'cod'
        ? 'Πληρωμή με αντικαταβολή.'
        : '';
  await sendEmail(t, input.email, 'order_received', {
    number,
    total: amountText(q.grandTotal),
    payment: PAYMENT_NAMES[input.paymentMethod],
    extra,
    link: `/order/${number}?token=${accessToken}`,
  });
  return { orderId, number, accessToken, quote: q };
}

async function queueDispatch(t: Sql, orderId: number) {
  const items = await t.all('SELECT external_id AS "externalId", sku, quantity, unit_price::text AS "unitPrice" FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  await t.run("INSERT INTO warehouse_commitments (order_id, kind, items) VALUES (?, 'dispatch', ?::jsonb)", orderId, JSON.stringify(items));
  await t.run("UPDATE orders SET stock_status = 'committing', reservation_expires_at = NULL, updated_at = now() WHERE id = ?", orderId);
  await event(t, orderId, 'STOCK_COMMIT_QUEUED', 'Dispatch queued for the warehouse');
}

interface OrderRow {
  id: number;
  number: string;
  email: string;
  status: string;
  payment_method: PaymentMethod;
  payment_status: string;
  stock_status: string;
  grand_total: string;
  refunded_total: string;
}
export const lockOrder = (t: Sql, id: number) =>
  t.get<OrderRow>(
    `SELECT id, number, email::text AS email, status, payment_method, payment_status, stock_status, grand_total::text AS grand_total,
            refunded_total::text AS refunded_total FROM orders WHERE id = ? FOR UPDATE`,
    id,
  );

/** Payment received (webhook, or staff for a bank transfer). Idempotent. */
export async function markPaid(t: Sql, orderId: number, source: string, userId?: number | null) {
  const o = await lockOrder(t, orderId);
  if (!o) throw notFound('Order not found');
  if (o.payment_status === 'paid') return { already: true };
  if (o.status === 'CANCELLED') {
    // Paid after the hold expired: money taken, stock released. A person decides (refund or re-reserve).
    await t.run("UPDATE orders SET payment_status = 'paid', paid_at = now(), attention = 'PAID_AFTER_CANCEL: refund or re-create the order', updated_at = now() WHERE id = ?", orderId);
    await event(t, orderId, 'PAID_AFTER_CANCEL', source, userId);
    await notify(t, 'ORDER_ATTENTION', `Η παραγγελία ${o.number} πληρώθηκε αφού είχε ακυρωθεί: επιστρέψτε τα χρήματα ή φτιάξτε την ξανά`, 'order', orderId);
    return { already: false };
  }
  await t.run(
    `UPDATE orders SET payment_status = 'paid', paid_at = now(), updated_at = now(),
            status = CASE WHEN status IN ('PENDING','AWAITING_PAYMENT') THEN 'CONFIRMED' ELSE status END WHERE id = ?`,
    orderId,
  );
  await event(t, orderId, 'PAID', source, userId);
  if (o.stock_status === 'reserved') await queueDispatch(t, orderId);
  await sendEmail(t, o.email, 'payment_received', { number: o.number, total: amountText(toCents(o.grand_total)) });
  return { already: false };
}

async function releaseReservations(t: Sql, orderId: number) {
  const rows = await t.all<{ id: number; product_id: number; quantity: number }>(
    "SELECT id, product_id, quantity FROM stock_reservations WHERE order_id = ? AND status = 'active' FOR UPDATE",
    orderId,
  );
  for (const r of rows) {
    await t.run('UPDATE inventory SET reserved = GREATEST(0, reserved - ?), updated_at = now() WHERE product_id = ?', r.quantity, r.product_id);
    await t.run("UPDATE stock_reservations SET status = 'released', closed_at = now() WHERE id = ?", r.id);
  }
  return rows.length;
}

export async function cancelOrder(t: Sql, orderId: number, reason: string, userId?: number | null, notifyCustomer = true) {
  const o = await lockOrder(t, orderId);
  if (!o) throw notFound('Order not found');
  if (['CANCELLED', 'RETURNED', 'REFUNDED'].includes(o.status)) throw conflict(`The order is already ${o.status.toLowerCase()}`, 'ALREADY_CLOSED');
  if (['SHIPPED', 'DELIVERED'].includes(o.status)) throw conflict('Shipped orders are returned, not cancelled', 'ALREADY_SHIPPED');
  if (o.stock_status === 'reserved') {
    await releaseReservations(t, orderId);
    await t.run("UPDATE orders SET stock_status = 'released' WHERE id = ?", orderId);
  } else if (o.stock_status === 'committing') {
    // Not collected by the warehouse yet: withdraw it. Collected: wait for its answer.
    const withdrawn = await t.run(
      "UPDATE warehouse_commitments SET status = 'failed', message = 'Withdrawn: order cancelled', closed_at = now() WHERE order_id = ? AND kind = 'dispatch' AND status = 'pending' AND fetched_at IS NULL",
      orderId,
    );
    if (!withdrawn.changes) throw conflict('The warehouse is processing this order right now; try again in a minute', 'WAREHOUSE_BUSY');
    await releaseReservations(t, orderId);
    await t.run("UPDATE orders SET stock_status = 'released' WHERE id = ?", orderId);
  } else if (o.stock_status === 'committed') {
    // The warehouse already took the stock out; the goods are still here: put it back.
    await queueReturn(t, orderId);
  }
  await t.run(
    `UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), reservation_expires_at = NULL, updated_at = now(),
            payment_status = CASE WHEN payment_status = 'pending' THEN 'failed' ELSE payment_status END WHERE id = ?`,
    orderId,
  );
  await t.run("UPDATE payments SET status = 'expired', updated_at = now() WHERE order_id = ? AND status = 'pending'", orderId);
  await event(t, orderId, 'CANCELLED', reason, userId);
  if (o.payment_status === 'paid') {
    await t.run("UPDATE orders SET attention = 'CANCELLED_PAID: refund the customer' WHERE id = ?", orderId);
    await notify(t, 'ORDER_ATTENTION', `Η παραγγελία ${o.number} ακυρώθηκε ενώ είχε πληρωθεί: επιστρέψτε τα χρήματα`, 'order', orderId);
  }
  if (notifyCustomer) await sendEmail(t, o.email, 'order_cancelled', { number: o.number, reason });
}

export async function queueReturn(t: Sql, orderId: number) {
  const items = await t.all('SELECT external_id AS "externalId", sku, quantity, unit_price::text AS "unitPrice" FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  await t.run("INSERT INTO warehouse_commitments (order_id, kind, items) VALUES (?, 'return', ?::jsonb)", orderId, JSON.stringify(items));
  await event(t, orderId, 'RETURN_QUEUED', 'Receipt queued for the warehouse');
}

/** Unpaid orders past their hold: cancelled, stock released. Returns how many. */
export async function expireReservations(t: Sql) {
  const due = await t.column<number>(
    "SELECT id FROM orders WHERE status IN ('PENDING','AWAITING_PAYMENT') AND payment_status <> 'paid' AND reservation_expires_at < now() ORDER BY id",
  );
  for (const id of due) await t.tx((tt) => cancelOrder(tt, id, 'Payment not received in time', null));
  return due.length;
}

// ---- Warehouse commitments -------------------------------------------------------------------

export async function pendingCommitments(t: Sql, limit: number) {
  const rows = await t.all<{ id: number; kind: string; items: unknown; number: string; created_at: string; customer: string }>(
    `SELECT c.id, c.kind, c.items, o.number, c.created_at, (o.shipping_address->>'fullName') AS customer
       FROM warehouse_commitments c JOIN orders o ON o.id = c.order_id
      WHERE c.status = 'pending' ORDER BY c.id LIMIT ?`,
    limit,
  );
  if (rows.length)
    await t.run(
      'UPDATE warehouse_commitments SET fetched_at = COALESCE(fetched_at, now()), attempts = attempts + 1 WHERE id IN (SELECT jsonb_array_elements_text(?::jsonb)::int)',
      JSON.stringify(rows.map((r) => r.id)),
    );
  return rows.map((r) => ({ id: r.id, kind: r.kind, orderNumber: r.number, customer: r.customer, createdAt: r.created_at, items: r.items }));
}

/** The warehouse's answer. Idempotent: a second identical answer changes nothing. */
export async function acknowledgeCommitment(t: Sql, id: number, result: { status: 'applied' | 'failed'; message?: string | null; warehouseRef?: string | null }) {
  const c = await t.get<{ id: number; order_id: number; kind: string; status: string }>('SELECT id, order_id, kind, status FROM warehouse_commitments WHERE id = ? FOR UPDATE', id);
  if (!c) throw notFound('Unknown commitment');
  if (c.status !== 'pending') return { status: c.status, already: true };
  await t.run(
    'UPDATE warehouse_commitments SET status = ?, message = ?, warehouse_ref = ?, closed_at = now() WHERE id = ?',
    result.status,
    result.message ?? null,
    result.warehouseRef ?? null,
    id,
  );
  const number = await t.value<string>('SELECT number FROM orders WHERE id = ?', c.order_id);
  if (result.status === 'applied' && c.kind === 'dispatch') {
    // The stock left the warehouse's count (and its new quantity was sent before this answer).
    const rows = await t.all<{ id: number; product_id: number; quantity: number }>(
      "SELECT id, product_id, quantity FROM stock_reservations WHERE order_id = ? AND status = 'active' FOR UPDATE",
      c.order_id,
    );
    for (const r of rows) {
      await t.run('UPDATE inventory SET reserved = GREATEST(0, reserved - ?), updated_at = now() WHERE product_id = ?', r.quantity, r.product_id);
      await t.run("UPDATE stock_reservations SET status = 'committed', closed_at = now() WHERE id = ?", r.id);
    }
    await t.run("UPDATE orders SET stock_status = 'committed', updated_at = now() WHERE id = ?", c.order_id);
    await event(t, c.order_id, 'STOCK_COMMITTED', `Warehouse document ${result.warehouseRef ?? ''}`.trim());
  } else if (result.status === 'applied') {
    await t.run("UPDATE orders SET stock_status = 'returned', updated_at = now() WHERE id = ?", c.order_id);
    await event(t, c.order_id, 'STOCK_RETURNED', `Warehouse document ${result.warehouseRef ?? ''}`.trim());
  } else {
    // E.g. the warehouse does not have the stock after all: a person decides.
    await t.run('UPDATE orders SET attention = ?, updated_at = now() WHERE id = ?', `WAREHOUSE_REFUSED: ${result.message ?? 'no reason given'}`, c.order_id);
    await event(t, c.order_id, 'STOCK_COMMIT_FAILED', result.message ?? undefined);
    await notify(t, 'ORDER_ATTENTION', `Παραγγελία ${number}: η αποθήκη δεν δέχτηκε ${c.kind === 'dispatch' ? 'την έξοδο' : 'την επιστροφή'} του αποθέματος${result.message ? ` (${result.message})` : ''}`, 'order', c.order_id);
  }
  return { status: result.status, already: false };
}

export async function addPayment(t: Sql, orderId: number, provider: string, amountCents: number, status: string, ref: string | null, checkoutUrl: string | null, details?: unknown) {
  return t.value<number>(
    'INSERT INTO payments (order_id, provider, provider_ref, amount, status, checkout_url, details) VALUES (?, ?, ?, ?, ?, ?, ?::jsonb) RETURNING id',
    orderId,
    provider,
    ref,
    fromCents(amountCents),
    status,
    checkoutUrl,
    details === undefined ? null : JSON.stringify(details),
  );
}

export { getSettings, type Settings };

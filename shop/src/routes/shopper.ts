/**
 * Store API for shoppers: cart, checkout, orders, customer accounts. Mounted under
 * /api/v1/store next to the catalog. Changing requests need the X-Shop-CSRF header (a page on
 * another site cannot send it). Prices and stock are always recalculated on the server.
 */
import { customerData, deleteCustomer } from '../lib/privacy.js';
import { audit } from '../lib/audit.js';
import { invoiceSchema } from '../lib/invoice.js';
import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import type { Sql } from '../db/sql.js';
import { sendEmail } from '../lib/email.js';
import { badRequest, forbidden, HttpError, notFound, unauthorized } from '../lib/errors.js';
import { fromCents } from '../lib/money.js';
import { addPayment, cancelOrder, hashToken, placeOrder } from '../lib/orders.js';
import { cardAvailable, createCardCheckout } from '../lib/payments.js';
import { presentQuote, quote } from '../lib/pricing.js';
import { getSettings } from '../lib/settings.js';
import { publicBase } from '../lib/publicUrl.js';
import { passwordSchema } from './auth.js';

export const shopperRouter = Router();

const CART_COOKIE = 'shop_cart';
const CUSTOMER_COOKIE = 'shop_customer';
const cookieOpts = () => ({ httpOnly: true, secure: config.cookieSecure, sameSite: 'lax' as const, path: '/api/v1/store' });

interface ShopperRequest extends Request {
  customer?: { id: number; email: string };
}

shopperRouter.use((req, _res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-shop-csrf') !== '1') return next(forbidden('Missing request header'));
  next();
});

// Who is shopping (optional): a signed-in customer.
shopperRouter.use(async (req: ShopperRequest, res: Response, next: NextFunction) => {
  const token = req.cookies?.[CUSTOMER_COOKIE] as string | undefined;
  if (!token) return next();
  try {
    const c = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], audience: 'customer' }) as { sub: string; tv: number };
    const row = await getDb().get<{ id: number; email: string; tv: number; is_active: boolean }>(
      'SELECT id, email::text AS email, token_version AS tv, is_active FROM customers WHERE id = ?',
      Number(c.sub),
    );
    if (row?.is_active && row.tv === c.tv) req.customer = { id: row.id, email: row.email };
    else res.clearCookie(CUSTOMER_COOKIE, cookieOpts());
  } catch {
    res.clearCookie(CUSTOMER_COOKIE, cookieOpts());
  }
  next();
});

const requireCustomer = (req: ShopperRequest, _res: Response, next: NextFunction) => (req.customer ? next() : next(unauthorized()));

// ---- Cart ---------------------------------------------------------------------------------------

/** The cart of this visitor: the customer's own, or the one in the cookie (created on demand). */
async function cartId(t: Sql, req: ShopperRequest, res: Response, create: boolean): Promise<string | null> {
  if (req.customer) {
    const own = await t.value<string>('SELECT id FROM carts WHERE customer_id = ?', req.customer.id);
    if (own || !create) return own ?? null;
    const id = crypto.randomUUID();
    await t.run('INSERT INTO carts (id, customer_id) VALUES (?, ?)', id, req.customer.id);
    return id;
  }
  const cookie = req.cookies?.[CART_COOKIE] as string | undefined;
  if (cookie && /^[0-9a-f-]{36}$/.test(cookie) && (await t.value('SELECT 1 FROM carts WHERE id = ? AND customer_id IS NULL', cookie))) return cookie;
  if (!create) return null;
  const id = crypto.randomUUID();
  await t.run('INSERT INTO carts (id) VALUES (?)', id);
  res.cookie(CART_COOKIE, id, { ...cookieOpts(), maxAge: 30 * 24 * 3600_000 });
  return id;
}

const cartLines = (t: Sql, id: string | null) =>
  id ? t.all<{ productId: number; quantity: number }>('SELECT product_id AS "productId", quantity FROM cart_items WHERE cart_id = ? ORDER BY added_at', id) : Promise.resolve([]);

async function cartView(t: Sql, id: string | null) {
  const settings = await getSettings(t);
  const q = await quote(t, settings, { lines: await cartLines(t, id) });
  return presentQuote(q);
}

shopperRouter.get('/cart', async (req: ShopperRequest, res) => {
  const db = getDb();
  res.json({ data: await cartView(db, await cartId(db, req, res, false)) });
});

const qty = z.number().int().min(1).max(1000);
shopperRouter.post('/cart/items', async (req: ShopperRequest, res) => {
  const body = z.object({ productId: z.number().int().positive(), quantity: qty }).strict().parse(req.body);
  const data = await getDb().tx(async (t) => {
    const id = (await cartId(t, req, res, true))!;
    if (!(await t.value('SELECT 1 FROM products WHERE id = ?', body.productId))) throw notFound('Product not found');
    await t.run(
      `INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)
       ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = LEAST(1000, cart_items.quantity + EXCLUDED.quantity)`,
      id,
      body.productId,
      body.quantity,
    );
    await t.run('UPDATE carts SET updated_at = now() WHERE id = ?', id);
    return cartView(t, id);
  });
  res.json({ data });
});

shopperRouter.patch('/cart/items/:productId', async (req: ShopperRequest, res) => {
  const { quantity } = z.object({ quantity: z.number().int().min(0).max(1000) }).strict().parse(req.body);
  const productId = Number(req.params.productId);
  const data = await getDb().tx(async (t) => {
    const id = await cartId(t, req, res, false);
    if (id) {
      if (quantity === 0) await t.run('DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?', id, productId);
      else await t.run('UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND product_id = ?', quantity, id, productId);
    }
    return cartView(t, id);
  });
  res.json({ data });
});

shopperRouter.delete('/cart/items/:productId', async (req: ShopperRequest, res) => {
  const data = await getDb().tx(async (t) => {
    const id = await cartId(t, req, res, false);
    if (id) await t.run('DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?', id, Number(req.params.productId));
    return cartView(t, id);
  });
  res.json({ data });
});

// ---- Checkout -----------------------------------------------------------------------------------

shopperRouter.get('/checkout/options', async (_req, res) => {
  const db = getDb();
  const s = await getSettings(db);
  const methods = await db.all(
    `SELECT code, name, kind, price::text AS price, free_over::text AS "freeOver", countries, cod_allowed AS "codAllowed", cod_fee::text AS "codFee"
       FROM shipping_methods WHERE active ORDER BY sort, id`,
  );
  const payments = (['card', 'bank_transfer', 'cod'] as const).filter((m) => s.paymentMethods[m] && (m !== 'card' || cardAvailable()));
  res.json({ data: { shippingMethods: methods, paymentMethods: payments, pricesIncludeTax: s.pricesIncludeTax } });
});

const choice = z.object({
  shippingMethod: z.string().max(50).optional(),
  paymentMethod: z.enum(['card', 'bank_transfer', 'cod']).optional(),
  discountCode: z.string().max(50).optional(),
  country: z.string().length(2).optional(),
});

shopperRouter.post('/checkout/quote', async (req: ShopperRequest, res) => {
  const c = choice.strict().parse(req.body);
  const db = getDb();
  const q = await quote(db, await getSettings(db), { lines: await cartLines(db, await cartId(db, req, res, false)), ...c });
  res.json({ data: presentQuote(q) });
});

const text = (max: number) => z.string().trim().min(1).max(max);
const address = z
  .object({
    fullName: text(200),
    phone: z.string().trim().max(40).nullish(),
    street: text(300),
    city: text(100),
    postalCode: z.string().trim().regex(/^[0-9A-Za-z -]{3,10}$/),
    region: z.string().trim().max(100).nullish(),
    country: z.string().trim().length(2).toUpperCase(),
  })
  .strict();

shopperRouter.post(
  '/checkout',
  rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (req: ShopperRequest, res) => {
    const body = z
      .object({
        email: z.email().max(200),
        phone: z.string().trim().max(40).nullish(),
        shippingAddress: address,
        billingAddress: address.nullish(),
        invoice: invoiceSchema.nullish(),
        shippingMethod: z.string().max(50),
        paymentMethod: z.enum(['card', 'bank_transfer', 'cod']),
        discountCode: z.string().max(50).nullish(),
        notes: z.string().max(2000).nullish(),
        expectedTotal: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
      })
      .strict()
      .parse(req.body);
    if (body.paymentMethod === 'card' && !cardAvailable()) throw badRequest('Card payments are not available', 'PAYMENT_METHOD_DISABLED');
    const db = getDb();
    const placed = await db.tx(async (t) => {
      const id = await cartId(t, req, res, false);
      const out = await placeOrder(t, { ...body, lines: await cartLines(t, id), customerId: req.customer?.id ?? null });
      if (id) await t.run('DELETE FROM cart_items WHERE cart_id = ?', id);
      return out;
    });
    let payment: Record<string, unknown> = { method: body.paymentMethod };
    if (body.paymentMethod === 'card') {
      // Outside the order's transaction: a slow payment provider never holds stock rows locked.
      try {
        const expires = await db.value<string>('SELECT reservation_expires_at FROM orders WHERE id = ?', placed.orderId);
        const s = await createCardCheckout({
          id: placed.orderId,
          number: placed.number,
          grandTotalCents: placed.quote.grandTotal,
          email: body.email,
          expiresAt: new Date(expires!),
          accessToken: placed.accessToken,
          base: await publicBase(db, req),
        });
        await addPayment(db, placed.orderId, 'stripe', placed.quote.grandTotal, 'pending', s.ref, s.url);
        payment = { method: 'card', checkoutUrl: s.url };
      } catch (e) {
        console.error('[checkout] card payment could not start', placed.number, (e as Error).message);
        await db.tx((t) => cancelOrder(t, placed.orderId, 'The card payment could not be started', null, false));
        throw new HttpError(502, 'Card payment is not available right now; please choose another method', 'PAYMENT_UNAVAILABLE');
      }
    } else if (body.paymentMethod === 'bank_transfer') {
      payment = { method: 'bank_transfer', bankDetails: (await getSettings(db)).bankDetails, reference: placed.number };
    }
    res.status(201).json({ data: { number: placed.number, accessToken: placed.accessToken, total: fromCents(placed.quote.grandTotal), payment } });
  },
);

// ---- Orders -------------------------------------------------------------------------------------

async function orderView(t: Sql, where: string, ...params: (string | number)[]) {
  const o = await t.get(
    `SELECT id, number, status, payment_method, payment_status, shipping_method, shipping_address, subtotal::text AS subtotal,
            discount_total::text AS discount_total, shipping_total::text AS shipping_total, cod_fee::text AS cod_fee,
            tax_total::text AS tax_total, grand_total::text AS grand_total, refunded_total::text AS refunded_total, currency,
            carrier, tracking_number, tracking_url, invoice, created_at, paid_at, shipped_at, cancelled_at,
            (SELECT checkout_url FROM payments p WHERE p.order_id = orders.id AND p.status = 'pending' ORDER BY id DESC LIMIT 1) AS checkout_url
       FROM orders WHERE ${where}`,
    ...params,
  );
  if (!o) return null;
  const items = await t.all(
    'SELECT sku, title, size, quantity, unit_price::text AS unit_price, discount::text AS discount, tax_rate::text AS tax_rate, line_total::text AS line_total FROM order_items WHERE order_id = ? ORDER BY id',
    o.id,
  );
  const { id: _id, ...rest } = o;
  if (rest.payment_method === 'bank_transfer' && rest.payment_status !== 'paid') rest.bank_details = (await getSettings(t)).bankDetails;
  return { ...rest, items };
}

/** A guest opens the order with the token from the confirmation page / e-mail. */
shopperRouter.get('/orders/:number', async (req: ShopperRequest, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const db = getDb();
  const o = req.customer && !token
    ? await orderView(db, 'number = ? AND customer_id = ?', String(req.params.number), req.customer.id)
    : await orderView(db, 'number = ? AND access_hash = ?', String(req.params.number), hashToken(token));
  if (!o) throw notFound('Order not found');
  res.set('Cache-Control', 'no-store').json({ data: o });
});

// ---- Customer accounts --------------------------------------------------------------------------

const authLimit = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });

function signIn(res: Response, c: { id: number; token_version: number }) {
  const token = jwt.sign({ sub: String(c.id), tv: c.token_version }, config.jwtSecret, { algorithm: 'HS256', audience: 'customer', expiresIn: '30d' });
  res.cookie(CUSTOMER_COOKIE, token, { ...cookieOpts(), maxAge: 30 * 24 * 3600_000 });
}

/** A guest cart becomes (part of) the customer's cart at sign-in. */
async function mergeCart(t: Sql, req: ShopperRequest, res: Response, customerId: number) {
  const guest = req.cookies?.[CART_COOKIE] as string | undefined;
  let own = await t.value<string>('SELECT id FROM carts WHERE customer_id = ?', customerId);
  if (guest && (await t.value('SELECT 1 FROM carts WHERE id = ? AND customer_id IS NULL', guest))) {
    if (!own) {
      await t.run('UPDATE carts SET customer_id = ? WHERE id = ?', customerId, guest);
      own = guest;
    } else {
      await t.run(
        `INSERT INTO cart_items (cart_id, product_id, quantity) SELECT ?, product_id, quantity FROM cart_items WHERE cart_id = ?
         ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = LEAST(1000, cart_items.quantity + EXCLUDED.quantity)`,
        own,
        guest,
      );
      await t.run('DELETE FROM carts WHERE id = ?', guest);
    }
  }
  res.clearCookie(CART_COOKIE, cookieOpts());
}

async function issueToken(t: Sql, customerId: number, purpose: 'verify' | 'reset', hours: number) {
  const token = crypto.randomBytes(32).toString('base64url');
  await t.run(
    'INSERT INTO customer_tokens (token_hash, customer_id, purpose, expires_at) VALUES (?, ?, ?, now() + make_interval(hours => ?))',
    hashToken(token),
    customerId,
    purpose,
    hours,
  );
  return token;
}

shopperRouter.post('/account/register', authLimit, async (req: ShopperRequest, res) => {
  const body = z.object({ email: z.email().max(200), fullName: text(200), phone: z.string().trim().max(40).nullish(), password: passwordSchema }).strict().parse(req.body);
  const hash = await bcrypt.hash(body.password, 12);
  const c = await getDb().tx(async (t) => {
    if (await t.value('SELECT 1 FROM customers WHERE email = ?', body.email)) throw new HttpError(409, 'An account with this e-mail exists; sign in or reset the password', 'EMAIL_TAKEN');
    const row = (await t.get<{ id: number; token_version: number }>(
      'INSERT INTO customers (email, full_name, phone, password_hash) VALUES (?, ?, ?, ?) RETURNING id, token_version',
      body.email,
      body.fullName,
      body.phone ?? null,
      hash,
    ))!;
    const token = await issueToken(t, row.id, 'verify', 48);
    await sendEmail(t, body.email, 'verify_email', { link: `/account/verify?token=${token}` });
    await mergeCart(t, req, res, row.id);
    return row;
  });
  signIn(res, c);
  res.status(201).json({ data: { id: c.id, email: body.email } });
});

let dummy: string | null = null;
shopperRouter.post('/account/login', authLimit, async (req: ShopperRequest, res) => {
  const body = z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }).parse(req.body);
  const db = getDb();
  const c = await db.get<{ id: number; password_hash: string; token_version: number; is_active: boolean; locked: boolean }>(
    'SELECT id, password_hash, token_version, is_active, (locked_until > now()) AS locked FROM customers WHERE email = ?',
    body.email,
  );
  const fail = unauthorized('Wrong e-mail or password', 'BAD_CREDENTIALS');
  if (!c || !c.is_active) {
    await bcrypt.compare(body.password, (dummy ??= bcrypt.hashSync('x', 12)));
    throw fail;
  }
  if (c.locked) throw unauthorized('Too many failed attempts; try again later', 'LOCKED');
  if (!(await bcrypt.compare(body.password, c.password_hash))) {
    await db.run(
      "UPDATE customers SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= 10 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id = ?",
      c.id,
    );
    throw fail;
  }
  await db.tx(async (t) => {
    await t.run('UPDATE customers SET failed_logins = 0, locked_until = NULL WHERE id = ?', c.id);
    await mergeCart(t, req, res, c.id);
  });
  signIn(res, c);
  res.json({ data: { id: c.id, email: body.email } });
});

shopperRouter.post('/account/logout', requireCustomer, async (req: ShopperRequest, res) => {
  await getDb().run('UPDATE customers SET token_version = token_version + 1 WHERE id = ?', req.customer!.id);
  res.clearCookie(CUSTOMER_COOKIE, cookieOpts());
  res.status(204).end();
});

shopperRouter.get('/account/me', requireCustomer, async (req: ShopperRequest, res) => {
  const me = await getDb().get(
    'SELECT id, email::text AS email, full_name, phone, email_verified_at, created_at FROM customers WHERE id = ?',
    req.customer!.id,
  );
  res.set('Cache-Control', 'no-store').json({ data: me });
});

/** GDPR: everything the shop holds about this account, as a file (lib/privacy.ts). */
shopperRouter.get('/account/export', requireCustomer, async (req: ShopperRequest, res) => {
  const db = getDb();
  const data = await customerData(db, req.customer!.id, (await getSettings(db)).storeName);
  if (!data) throw unauthorized();
  await audit(db, null, 'CUSTOMER.EXPORT', 'customer', req.customer!.id, { by: 'customer' });
  res
    .set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="ta-dedomena-mou.json"', 'Cache-Control': 'no-store' })
    .send(JSON.stringify(data, null, 2));
});

/** GDPR: the account is deleted (the password confirms it); orders stay, detached, as the law requires. */
shopperRouter.post('/account/delete', authLimit, requireCustomer, async (req: ShopperRequest, res) => {
  const { password } = z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
  const db = getDb();
  const done = await db.tx(async (t) => {
    const hash = await t.value<string>('SELECT password_hash FROM customers WHERE id = ?', req.customer!.id);
    if (!hash || !(await bcrypt.compare(password, hash))) throw badRequest('The current password is wrong', 'BAD_CREDENTIALS');
    const r = (await deleteCustomer(t, req.customer!.id))!;
    await audit(t, null, 'CUSTOMER.DELETED', 'customer', req.customer!.id, { by: 'customer', ordersKept: r.orders });
    await sendEmail(t, r.email, 'account_deleted', {});
    return r;
  });
  res.clearCookie(CUSTOMER_COOKIE, cookieOpts());
  res.json({ data: { ordersKept: done.orders } });
});

async function useToken(t: Sql, token: string, purpose: 'verify' | 'reset') {
  const row = await t.get<{ customer_id: number }>(
    'UPDATE customer_tokens SET used_at = now() WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > now() RETURNING customer_id',
    hashToken(token),
    purpose,
  );
  if (!row) throw badRequest('The link is invalid or has expired', 'BAD_TOKEN');
  return row.customer_id;
}

shopperRouter.post('/account/verify-email', authLimit, async (req, res) => {
  const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
  await getDb().tx(async (t) => {
    const id = await useToken(t, token, 'verify');
    await t.run('UPDATE customers SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = ?', id);
  });
  res.json({ data: { ok: true } });
});

shopperRouter.post('/account/request-reset', authLimit, async (req, res) => {
  const { email } = z.object({ email: z.string().trim().max(200) }).parse(req.body);
  await getDb().tx(async (t) => {
    const id = await t.value<number>('SELECT id FROM customers WHERE email = ? AND is_active', email);
    if (!id) return; // the same answer either way (no account enumeration)
    const token = await issueToken(t, id, 'reset', 1);
    await sendEmail(t, email, 'password_reset', { link: `/account/reset?token=${token}` });
  });
  res.status(202).json({ data: { ok: true } });
});

shopperRouter.post('/account/reset', authLimit, async (req, res) => {
  const { token, password } = z.object({ token: z.string().min(10).max(200), password: passwordSchema }).parse(req.body);
  const hash = await bcrypt.hash(password, 12);
  await getDb().tx(async (t) => {
    const id = await useToken(t, token, 'reset');
    // Every session ends; the account unlocks.
    await t.run('UPDATE customers SET password_hash = ?, token_version = token_version + 1, failed_logins = 0, locked_until = NULL WHERE id = ?', hash, id);
  });
  res.json({ data: { ok: true } });
});

shopperRouter.get('/account/orders', requireCustomer, async (req: ShopperRequest, res) => {
  const rows = await getDb().all(
    'SELECT number, status, payment_status, grand_total::text AS grand_total, created_at FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 200',
    req.customer!.id,
  );
  res.set('Cache-Control', 'no-store').json({ data: rows });
});

shopperRouter.get('/account/addresses', requireCustomer, async (req: ShopperRequest, res) => {
  res.json({
    data: await getDb().all(
      'SELECT id, full_name AS "fullName", phone, street, city, postal_code AS "postalCode", region, country, is_default AS "isDefault" FROM customer_addresses WHERE customer_id = ? ORDER BY is_default DESC, id',
      req.customer!.id,
    ),
  });
});

shopperRouter.post('/account/addresses', requireCustomer, async (req: ShopperRequest, res) => {
  const a = address.extend({ isDefault: z.boolean().optional() }).parse(req.body);
  const id = await getDb().tx(async (t) => {
    if ((await t.value<number>('SELECT COUNT(*) FROM customer_addresses WHERE customer_id = ?', req.customer!.id))! >= 20) throw badRequest('Too many addresses');
    if (a.isDefault) await t.run('UPDATE customer_addresses SET is_default = false WHERE customer_id = ?', req.customer!.id);
    return t.value<number>(
      'INSERT INTO customer_addresses (customer_id, full_name, phone, street, city, postal_code, region, country, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      req.customer!.id,
      a.fullName,
      a.phone ?? null,
      a.street,
      a.city,
      a.postalCode,
      a.region ?? null,
      a.country,
      a.isDefault ?? false,
    );
  });
  res.status(201).json({ data: { id } });
});

shopperRouter.delete('/account/addresses/:id', requireCustomer, async (req: ShopperRequest, res) => {
  const r = await getDb().run('DELETE FROM customer_addresses WHERE id = ? AND customer_id = ?', Number(req.params.id), req.customer!.id);
  if (!r.changes) throw notFound();
  res.status(204).end();
});

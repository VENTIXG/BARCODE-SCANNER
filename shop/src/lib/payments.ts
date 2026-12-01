/**
 * Payment providers.
 *  - bank_transfer: the order waits for the transfer; staff mark it paid.
 *  - cod (cash on delivery): confirmed at once, paid to the courier.
 *  - card: Stripe Checkout (hosted page; card numbers never reach this server). Needs
 *    STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET. Test keys (sk_test_...) for development; live
 *    keys only when the owner decides to take real payments.
 *
 * Webhooks are verified (Stripe-Signature: t=..., v1=HMAC-SHA256(secret, t + "." + body)), at
 * most 5 minutes old, and processed once per event id.
 */
import crypto from 'node:crypto';
import { fromCents } from './money.js';

export const stripeConfig = () => ({
  secretKey: process.env.STRIPE_SECRET_KEY ?? '',
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
  apiBase: (process.env.STRIPE_API_BASE ?? 'https://api.stripe.com').replace(/\/+$/, ''),
  publicUrl: (process.env.SHOP_PUBLIC_URL ?? '').replace(/\/+$/, ''),
});
export const cardAvailable = () => {
  const c = stripeConfig();
  return Boolean(c.secretKey && c.webhookSecret && c.publicUrl);
};

function form(obj: Record<string, string | number>) {
  return Object.entries(obj)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
}

async function stripe(path: string, body: Record<string, string | number>, idempotencyKey: string) {
  const c = stripeConfig();
  const res = await fetch(`${c.apiBase}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${c.secretKey}`, 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': idempotencyKey },
    body: form(body),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${String((json.error as { message?: string })?.message ?? 'error')}`);
  return json;
}

/** A hosted payment page for the whole order amount. */
export async function createCardCheckout(order: { id: number; number: string; grandTotalCents: number; email: string; expiresAt: Date; accessToken: string }) {
  const c = stripeConfig();
  const back = `${c.publicUrl}/order/${encodeURIComponent(order.number)}?token=${encodeURIComponent(order.accessToken)}`;
  const session = await stripe(
    '/v1/checkout/sessions',
    {
      mode: 'payment',
      'line_items[0][quantity]': 1,
      'line_items[0][price_data][currency]': 'eur',
      'line_items[0][price_data][unit_amount]': order.grandTotalCents,
      'line_items[0][price_data][product_data][name]': `Παραγγελία ${order.number}`,
      customer_email: order.email,
      client_reference_id: order.number,
      'metadata[order_id]': order.id,
      success_url: `${back}&paid=1`,
      cancel_url: `${back}&cancelled=1`,
      // Stripe requires at least 30 minutes.
      expires_at: Math.max(Math.floor(order.expiresAt.getTime() / 1000), Math.floor(Date.now() / 1000) + 31 * 60),
    },
    `checkout-${order.number}`,
  );
  return { ref: String(session.id), url: String(session.url) };
}

export async function refundCard(paymentIntent: string, cents: number, key: string) {
  const r = await stripe('/v1/refunds', { payment_intent: paymentIntent, amount: cents }, key);
  return { ref: String(r.id), status: String(r.status) };
}

export function verifyStripeSignature(raw: Buffer, header: string | undefined, secret: string, toleranceSeconds = 300) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((kv) => kv.split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.`).update(raw).digest('hex');
  const given = header
    .split(',')
    .filter((kv) => kv.startsWith('v1='))
    .map((kv) => kv.slice(3));
  return given.some((g) => g.length === expected.length && crypto.timingSafeEqual(Buffer.from(g), Buffer.from(expected)));
}

export const amountText = (cents: number) => fromCents(cents).replace('.', ',');

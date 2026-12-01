/**
 * Payment provider webhooks. Stripe: signature verified over the raw body, each event id
 * processed once, the amount checked against the order before it counts as paid.
 */
import { Router, raw } from 'express';
import { getDb } from '../db/index.js';
import { notify } from '../lib/email.js';
import { toCents } from '../lib/money.js';
import { cancelOrder, markPaid } from '../lib/orders.js';
import { amountText, stripeConfig, verifyStripeSignature } from '../lib/payments.js';

export const paymentsRouter = Router();

interface StripeEvent {
  id: string;
  type: string;
  data: { object: { id: string; payment_status?: string; payment_intent?: string; amount_total?: number; client_reference_id?: string } };
}

paymentsRouter.post('/stripe/webhook', raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifyStripeSignature(body, req.get('stripe-signature'), stripeConfig().webhookSecret)) {
    return res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: 'Invalid signature' } });
  }
  let ev: StripeEvent;
  try {
    ev = JSON.parse(body.toString('utf8')) as StripeEvent;
  } catch {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
  }
  const result = await getDb().tx(async (t) => {
    const fresh = await t.run("INSERT INTO webhook_events (provider, event_id, type) VALUES ('stripe', ?, ?) ON CONFLICT DO NOTHING", ev.id, ev.type);
    if (!fresh.changes) return 'duplicate';
    const s = ev.data?.object;
    if (!s?.id) return 'ignored';
    const p = await t.get<{ id: number; order_id: number; amount: string; status: string }>(
      "SELECT id, order_id, amount::text AS amount, status FROM payments WHERE provider = 'stripe' AND provider_ref = ? FOR UPDATE",
      s.id,
    );
    if (!p) return 'unknown';
    if ((ev.type === 'checkout.session.completed' && s.payment_status === 'paid') || ev.type === 'checkout.session.async_payment_succeeded') {
      if (s.amount_total !== toCents(p.amount)) {
        // Never accept a different amount as payment of the order.
        await t.run("UPDATE orders SET attention = 'PAYMENT_AMOUNT_MISMATCH' WHERE id = ?", p.order_id);
        await notify(t, 'ORDER_ATTENTION', `Πληρωμή κάρτας ${s.id}: το ποσό ${amountText(s.amount_total ?? 0)} € διαφέρει από το σύνολο ${amountText(toCents(p.amount))} € και δεν καταχωρήθηκε`, 'order', p.order_id);
        return 'mismatch';
      }
      await t.run(
        "UPDATE payments SET status = 'paid', details = jsonb_build_object('payment_intent', ?::text), updated_at = now() WHERE id = ?",
        s.payment_intent ?? null,
        p.id,
      );
      await markPaid(t, p.order_id, `stripe ${s.id}`);
      return 'paid';
    }
    if (ev.type === 'checkout.session.expired' || ev.type === 'checkout.session.async_payment_failed') {
      await t.run("UPDATE payments SET status = ?, updated_at = now() WHERE id = ? AND status = 'pending'", ev.type.endsWith('failed') ? 'failed' : 'expired', p.id);
      const status = await t.value<string>('SELECT status FROM orders WHERE id = ?', p.order_id);
      if (status === 'PENDING') await cancelOrder(t, p.order_id, 'The card payment was not completed', null);
      return 'closed';
    }
    return 'ignored';
  });
  res.json({ received: true, result });
});

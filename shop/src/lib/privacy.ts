/**
 * A customer's rights over their data (GDPR):
 *  - access and portability (art. 15, 20): everything the shop holds about the account, as one
 *    JSON file, downloaded by the customer or by staff for them;
 *  - erasure (art. 17): the account is deleted with its saved addresses, links and cart. Orders
 *    are kept, detached from the account: tax law requires the shop's sales records (art.
 *    17(3)(b)). The shop's e-mails to the address are kept for the same reason.
 * Never in the export: password hashes, token hashes, internal ids of other records.
 */
import type { Sql } from '../db/sql.js';

export async function customerData(t: Sql, customerId: number, storeName: string) {
  const profile = await t.get<{ email: string }>(
    `SELECT email::text AS email, full_name AS "fullName", phone, email_verified_at AS "emailVerifiedAt", created_at AS "createdAt"
       FROM customers WHERE id = ?`,
    customerId,
  );
  if (!profile) return null;
  const addresses = await t.all(
    `SELECT full_name AS "fullName", phone, street, city, postal_code AS "postalCode", region, country, is_default AS "isDefault", created_at AS "createdAt"
       FROM customer_addresses WHERE customer_id = ? ORDER BY id`,
    customerId,
  );
  const orders = await t.all<{ id: number } & Record<string, unknown>>(
    `SELECT id, number, status, payment_method AS "paymentMethod", payment_status AS "paymentStatus", shipping_method AS "shippingMethod",
            shipping_address AS "shippingAddress", billing_address AS "billingAddress", invoice, email::text AS email, phone,
            subtotal::text AS subtotal, discount_total::text AS "discountTotal", shipping_total::text AS "shippingTotal", cod_fee::text AS "codFee",
            tax_total::text AS "taxTotal", grand_total::text AS "grandTotal", refunded_total::text AS "refundedTotal", discount_code AS "discountCode",
            customer_notes AS "notes", carrier, tracking_number AS "trackingNumber", created_at AS "createdAt", paid_at AS "paidAt",
            shipped_at AS "shippedAt", cancelled_at AS "cancelledAt"
       FROM orders WHERE customer_id = ? ORDER BY id`,
    customerId,
  );
  const items = orders.length
    ? await t.all<{ order_id: number } & Record<string, unknown>>(
        `SELECT order_id, sku, title, size, quantity, unit_price::text AS "unitPrice", discount::text AS discount, tax_rate::text AS "taxRate",
                line_total::text AS "lineTotal"
           FROM order_items WHERE order_id = ANY(@ids::int[]) ORDER BY id`,
        { ids: orders.map((o) => o.id) } as never,
      )
    : [];
  const cart = await t.all(
    `SELECT COALESCE(p.title, p.wh_name) AS title, p.sku::text AS sku, ci.quantity, ci.added_at AS "addedAt"
       FROM carts c JOIN cart_items ci ON ci.cart_id = c.id JOIN products p ON p.id = ci.product_id
      WHERE c.customer_id = ? ORDER BY ci.added_at`,
    customerId,
  );
  // Messages to the address: what was sent and when (the texts may hold one-time links).
  const emails = await t.all(
    `SELECT subject, status, created_at AS "createdAt", sent_at AS "sentAt" FROM emails WHERE lower(to_address) = lower(?) ORDER BY id`,
    profile.email,
  );
  return {
    exportedAt: new Date().toISOString(),
    shop: storeName,
    profile,
    addresses,
    orders: orders.map(({ id, ...o }) => ({ ...o, items: items.filter((i) => i.order_id === id).map(({ order_id: _o, ...i }) => i) })),
    cart,
    emails,
  };
}

/** Deletes the account; returns how many orders were kept (detached), or null if it was not found. */
export async function deleteCustomer(t: Sql, customerId: number): Promise<{ email: string; orders: number } | null> {
  const c = await t.get<{ email: string }>('SELECT email::text AS email FROM customers WHERE id = ? FOR UPDATE', customerId);
  if (!c) return null;
  const orders = (await t.value<number>('SELECT COUNT(*) FROM orders WHERE customer_id = ?', customerId)) ?? 0;
  // Addresses, links and the cart go with the account (ON DELETE CASCADE); orders stay, detached.
  await t.run('DELETE FROM customers WHERE id = ?', customerId);
  return { email: c.email, orders };
}

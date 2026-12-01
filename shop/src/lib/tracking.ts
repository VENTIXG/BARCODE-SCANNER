/**
 * Links to a courier's tracking page. The owner sets, per shipping method, the courier's name
 * and the address of its tracking page with {tracking} where the number goes (copied from the
 * courier's site: their formats change, so none is built in). https only: the link goes into
 * e-mails and the customer's order page.
 */
import { z } from 'zod';

export const PLACEHOLDER = '{tracking}';

export const trackingTemplate = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v.includes(PLACEHOLDER), `Put ${PLACEHOLDER} where the tracking number goes`)
  .refine((v) => {
    try {
      const u = new URL(v.split(PLACEHOLDER).join('0'));
      return u.protocol === 'https:' && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'An https address');

/** The tracking page of one shipment, or null when there is no template or number. */
export function trackingLink(template: string | null | undefined, number: string | null | undefined): string | null {
  const n = number?.trim();
  if (!template || !n || !template.includes(PLACEHOLDER)) return null;
  try {
    const u = new URL(template.split(PLACEHOLDER).join(encodeURIComponent(n)));
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

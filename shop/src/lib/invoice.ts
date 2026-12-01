/**
 * "Απόδειξη ή Τιμολόγιο": a customer who wants an invoice gives the company's details. A Greek
 * tax number (ΑΦΜ) has 9 digits and a check digit; other EU VAT numbers are only checked for
 * their shape (the accountant verifies them in VIES).
 */
import { z } from 'zod';

/** The check digit of a Greek tax number (ΑΦΜ). */
export function validAfm(v: string): boolean {
  const s = v.replace(/\s/g, '').replace(/^EL/i, '');
  if (!/^\d{9}$/.test(s) || s === '000000000') return false;
  const d = [...s].map(Number);
  const sum = d.slice(0, 8).reduce((acc, x, i) => acc + x * 2 ** (8 - i), 0);
  return (sum % 11) % 10 === d[8];
}

const text = (max: number) => z.string().trim().min(1).max(max);

export const invoiceSchema = z
  .object({
    company: text(200),
    /** ΑΦΜ (Greece) or another EU VAT number with its country prefix. */
    vatNumber: z
      .string()
      .trim()
      .transform((v) => v.replace(/[\s.-]/g, '').toUpperCase())
      .refine((v) => (/^(EL)?\d{9}$/.test(v) ? validAfm(v) : /^[A-Z]{2}[0-9A-Z]{2,13}$/.test(v)), 'A valid tax number (ΑΦΜ)'),
    /** ΔΟΥ: required for a Greek tax number. */
    taxOffice: z.string().trim().max(100).nullish(),
    /** Line of business, printed on Greek invoices. */
    activity: z.string().trim().max(200).nullish(),
  })
  .strict()
  .refine((v) => !/^(EL)?\d{9}$/.test(v.vatNumber) || Boolean(v.taxOffice?.trim()), { message: 'The tax office (ΔΟΥ) is needed', path: ['taxOffice'] });

export type Invoice = z.infer<typeof invoiceSchema>;

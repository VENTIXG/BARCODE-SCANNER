/**
 * Outgoing e-mail. Every message is stored (table emails). Provider "capture" (the default,
 * and the only one until an e-mail service is configured) keeps it there only: visible in the
 * admin, nothing leaves the server, and it is never reported as sent.
 */
import type { Sql } from '../db/sql.js';

export type Template = 'order_received' | 'payment_received' | 'order_shipped' | 'order_cancelled' | 'order_refunded' | 'verify_email' | 'password_reset';

const SUBJECTS: Record<Template, (d: Record<string, string>) => string> = {
  order_received: (d) => `Λάβαμε την παραγγελία σας ${d.number}`,
  payment_received: (d) => `Η πληρωμή της παραγγελίας ${d.number} ολοκληρώθηκε`,
  order_shipped: (d) => `Η παραγγελία ${d.number} στάλθηκε`,
  order_cancelled: (d) => `Η παραγγελία ${d.number} ακυρώθηκε`,
  order_refunded: (d) => `Επιστροφή χρημάτων για την παραγγελία ${d.number}`,
  verify_email: () => 'Επιβεβαίωση e-mail',
  password_reset: () => 'Αλλαγή κωδικού',
};

const BODIES: Record<Template, (d: Record<string, string>) => string> = {
  order_received: (d) =>
    `Ευχαριστούμε για την παραγγελία ${d.number}.\nΣύνολο: ${d.total} €\nΤρόπος πληρωμής: ${d.payment}\n${d.extra ?? ''}\nΔείτε την κατάσταση: ${d.link}`,
  payment_received: (d) => `Λάβαμε την πληρωμή ${d.total} € για την παραγγελία ${d.number}. Θα σας ενημερώσουμε όταν σταλεί.`,
  order_shipped: (d) => `Η παραγγελία ${d.number} στάλθηκε με ${d.carrier ?? 'courier'}.${d.tracking ? `\nΑριθμός αποστολής: ${d.tracking}` : ''}`,
  order_cancelled: (d) => `Η παραγγελία ${d.number} ακυρώθηκε.${d.reason ? `\nΑιτία: ${d.reason}` : ''}`,
  order_refunded: (d) => `Επιστρέψαμε ${d.amount} € για την παραγγελία ${d.number}.`,
  verify_email: (d) => `Επιβεβαιώστε το e-mail σας: ${d.link}\nΟ σύνδεσμος ισχύει 48 ώρες.`,
  password_reset: (d) => `Για νέο κωδικό ανοίξτε: ${d.link}\nΟ σύνδεσμος ισχύει 1 ώρα. Αν δεν το ζητήσατε, αγνοήστε αυτό το μήνυμα.`,
};

export async function sendEmail(t: Sql, to: string, template: Template, data: Record<string, string>) {
  await t.run(
    "INSERT INTO emails (to_address, subject, body, template, status) VALUES (?, ?, ?, ?, 'captured')",
    to,
    SUBJECTS[template](data),
    BODIES[template](data),
    template,
  );
}

export async function notify(t: Sql, type: string, message: string, entityType?: string, entityId?: string | number) {
  await t.run(
    'INSERT INTO notifications (type, message, entity_type, entity_id) VALUES (?, ?, ?, ?)',
    type,
    message,
    entityType ?? null,
    entityId == null ? null : String(entityId),
  );
}

/**
 * Outgoing e-mail. Every message is written to the emails table in the same transaction as
 * what caused it (an order, a password reset) and then:
 *  - 'pending', when a mail server is set (lib/mailer.ts): the background queue sends it within
 *    seconds and tries again when the server is down or busy (after 1, 5, 15 minutes, 1, 3 and
 *    6 hours). It is given up, and the owner told, when the server refuses it for good, after
 *    the last try, or when it could not go out within 48 hours (an old password link helps no one);
 *  - 'captured', when none is set: kept here only, visible in the admin. Nothing leaves the
 *    server and it is never reported as sent.
 */
import type { Sql } from '../db/sql.js';
import { explain, mailConfig, mailEnabled, transport, type SmtpConfig } from './mailer.js';
import { publicBase } from './publicUrl.js';
import { getSettings } from './settings.js';

export type Template =
  | 'order_received'
  | 'payment_received'
  | 'order_shipped'
  | 'order_cancelled'
  | 'order_refunded'
  | 'verify_email'
  | 'password_reset'
  | 'account_deleted'
  | 'test';

const SUBJECTS: Record<Template, (d: Record<string, string>) => string> = {
  order_received: (d) => `Λάβαμε την παραγγελία σας ${d.number}`,
  payment_received: (d) => `Η πληρωμή της παραγγελίας ${d.number} ολοκληρώθηκε`,
  order_shipped: (d) => `Η παραγγελία ${d.number} στάλθηκε`,
  order_cancelled: (d) => `Η παραγγελία ${d.number} ακυρώθηκε`,
  order_refunded: (d) => `Επιστροφή χρημάτων για την παραγγελία ${d.number}`,
  verify_email: () => 'Επιβεβαίωση e-mail',
  password_reset: () => 'Αλλαγή κωδικού',
  account_deleted: (d) => `Ο λογαριασμός σας στο ${d.store} διαγράφηκε`,
  test: (d) => `Δοκιμαστικό μήνυμα από ${d.store}`,
};

const BODIES: Record<Template, (d: Record<string, string>) => string> = {
  order_received: (d) =>
    `Ευχαριστούμε για την παραγγελία ${d.number}.\nΣύνολο: ${d.total} €\nΤρόπος πληρωμής: ${d.payment}\n${d.extra ?? ''}\nΔείτε την κατάσταση: ${d.link}`,
  payment_received: (d) => `Λάβαμε την πληρωμή ${d.total} € για την παραγγελία ${d.number}. Θα σας ενημερώσουμε όταν σταλεί.`,
  order_shipped: (d) =>
    `Η παραγγελία ${d.number} στάλθηκε με ${d.carrier || 'courier'}.${d.tracking ? `\nΑριθμός αποστολής: ${d.tracking}` : ''}${d.trackingUrl ? `\nΠαρακολούθηση: ${d.trackingUrl}` : ''}`,
  order_cancelled: (d) => `Η παραγγελία ${d.number} ακυρώθηκε.${d.reason ? `\nΑιτία: ${d.reason}` : ''}`,
  order_refunded: (d) => `Επιστρέψαμε ${d.amount} € για την παραγγελία ${d.number}.`,
  verify_email: (d) => `Επιβεβαιώστε το e-mail σας: ${d.link}\nΟ σύνδεσμος ισχύει 48 ώρες.`,
  password_reset: (d) => `Για νέο κωδικό ανοίξτε: ${d.link}\nΟ σύνδεσμος ισχύει 1 ώρα. Αν δεν το ζητήσατε, αγνοήστε αυτό το μήνυμα.`,
  account_deleted: (d) =>
    `Ο λογαριασμός σας διαγράφηκε, μαζί με τις αποθηκευμένες διευθύνσεις.\n` +
    `Οι παραγγελίες σας φυλάσσονται όσο ορίζει ο νόμος για τα λογιστικά βιβλία, χωρίς σύνδεση με λογαριασμό.\n` +
    `Αν δεν το ζητήσατε εσείς, απαντήστε σε αυτό το μήνυμα.`,
  test: () => 'Αν διαβάζετε αυτό το μήνυμα, το κατάστημα στέλνει e-mail σωστά.',
};

/** Writes a message (in the caller's transaction). Links become absolute with the shop's public address. */
export async function sendEmail(t: Sql, to: string, template: Template, data: Record<string, string>) {
  const { subject, body } = await render(t, template, data);
  const status = (await mailEnabled(t)) ? 'pending' : 'captured';
  const row = await t.get<{ id: number }>(
    `INSERT INTO emails (to_address, subject, body, template, status, queued_at)
     VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 'pending' THEN now() END) RETURNING id`,
    to,
    subject,
    body,
    template,
    status,
    status,
  );
  return row!.id;
}

async function render(t: Sql, template: Template, data: Record<string, string>) {
  const settings = await getSettings(t);
  // Never the address a request came to: a forged Host header must not end up in a reset link.
  const base = await publicBase(t);
  const d: Record<string, string> = { ...data, store: settings.storeName };
  if (d.link?.startsWith('/')) d.link = `${base}${d.link}`;
  return { subject: SUBJECTS[template](d), body: `${BODIES[template](d)}\n\n-- \n${settings.storeName}${base ? `\n${base}` : ''}` };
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

// ---- The sending queue --------------------------------------------------------------------------

/** Minutes to wait after the 1st, 2nd, ... failed try; one more failure and the message is given up. */
export const RETRY_MINUTES = [1, 5, 15, 60, 180, 360];
const GIVE_UP_HOURS = 48;

/** What the owner reads in the admin, for each kind of failure (lib/mailer.ts explain()). */
const REASONS: Record<string, string> = {
  SMTP_AUTH: 'ο mail server δεν δέχτηκε το όνομα χρήστη ή τον κωδικό',
  SMTP_HOST: 'δεν υπάρχει mail server με αυτό το όνομα',
  SMTP_TLS: 'απέτυχε η ασφαλής σύνδεση με τον mail server',
  SMTP_TIMEOUT: 'ο mail server δεν απάντησε εγκαίρως',
  SMTP_UNREACHABLE: 'ο mail server δεν απαντά',
  SMTP_REJECTED: 'ο mail server απέρριψε το μήνυμα',
  SMTP_TEMPORARY: 'ο mail server δεν μπόρεσε να το δεχτεί προς το παρόν',
  SMTP_ERROR: 'σφάλμα αποστολής',
};
export const reasonText = (x: ReturnType<typeof explain>) =>
  `${REASONS[x.code ?? ''] ?? REASONS.SMTP_ERROR}${x.detail ? ` (${x.detail})` : ''}`;

/** After the mail server itself failed (down, wrong password) the queue rests, longer each time. */
let pause = { until: 0, failures: 0, reason: '' };
export const queuePause = () => (pause.until > Date.now() ? { until: new Date(pause.until).toISOString(), reason: pause.reason } : null);
export const resetQueuePause = () => {
  pause = { until: 0, failures: 0, reason: '' };
};

export interface QueueRound {
  sent: number;
  failed: number;
  retrying: number;
}

/** One round of the queue (lib/background, every few seconds). */
export async function processEmailQueue(db: Sql, limit = 20): Promise<QueueRound> {
  const round: QueueRound = { sent: 0, failed: 0, retrying: 0 };
  const stale = await db.run(
    `UPDATE emails SET status = 'failed', next_attempt_at = NULL,
            error = COALESCE(error || ' · ', '') || 'δεν στάλθηκε μέσα σε ${GIVE_UP_HOURS} ώρες'
      WHERE status = 'pending' AND COALESCE(queued_at, created_at) < now() - interval '${GIVE_UP_HOURS} hours'
      RETURNING id, to_address, subject`,
  );
  if (stale.changes) {
    round.failed += stale.changes;
    const first = stale.rows[0];
    await notifyFailure(db, stale.changes === 1 ? `Το e-mail «${first.subject}» προς ${first.to_address} δεν στάλθηκε μέσα σε ${GIVE_UP_HOURS} ώρες` : `${stale.changes} e-mail δεν στάλθηκαν μέσα σε ${GIVE_UP_HOURS} ώρες`, first.id);
  }
  if (pause.until > Date.now()) return round;
  const c = await mailConfig(db);
  if (!c) return round;
  const claimed = await db.run(
    `UPDATE emails SET next_attempt_at = now() + interval '10 minutes'
      WHERE id IN (SELECT id FROM emails WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= now())
                    ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED)
      RETURNING id, to_address, subject, body, attempts`,
    limit,
  );
  if (!claimed.changes) return round;
  const batch = [...claimed.rows].sort((a, b) => a.id - b.id) as { id: number; to_address: string; subject: string; body: string; attempts: number }[];
  const envelope = await envelopeOf(db, c);
  const m = transport(c);
  try {
    for (let i = 0; i < batch.length; i++) {
      const e = batch[i];
      try {
        await m.sendMail({ ...envelope, to: e.to_address, subject: e.subject, text: e.body });
        await db.run("UPDATE emails SET status = 'sent', sent_at = now(), attempts = attempts + 1, error = NULL, next_attempt_at = NULL WHERE id = ?", e.id);
        round.sent++;
        pause = { until: 0, failures: 0, reason: '' };
      } catch (err) {
        const x = explain(err, c);
        const attempts = e.attempts + 1;
        const reason = reasonText(x);
        if (x.permanent || attempts > RETRY_MINUTES.length) {
          await db.tx(async (t) => {
            await t.run("UPDATE emails SET status = 'failed', attempts = ?, error = ?, next_attempt_at = NULL WHERE id = ?", attempts, reason, e.id);
            await notifyFailure(t, `Το e-mail «${e.subject}» προς ${e.to_address} δεν στάλθηκε: ${reason}`, e.id);
          });
          round.failed++;
        } else {
          await db.run('UPDATE emails SET attempts = ?, error = ?, next_attempt_at = now() + make_interval(mins => ?) WHERE id = ?', attempts, reason, RETRY_MINUTES[attempts - 1], e.id);
          round.retrying++;
        }
        if (x.connection) {
          // The server is the problem, not this message: the rest wait without a try counted.
          const rest = batch.slice(i + 1).map((r) => r.id);
          if (rest.length) await db.run('UPDATE emails SET next_attempt_at = NULL WHERE id IN (SELECT jsonb_array_elements_text(?::jsonb)::bigint)', JSON.stringify(rest));
          pause.failures++;
          pause.until = Date.now() + RETRY_MINUTES[Math.min(pause.failures, RETRY_MINUTES.length) - 1] * 60_000;
          pause.reason = reason;
          break;
        }
      }
    }
  } finally {
    m.close();
  }
  return round;
}

/** The sender, and where replies go (the shop's own address when the sending account is another). */
async function envelopeOf(t: Sql, c: SmtpConfig) {
  const s = await getSettings(t);
  const replyTo = s.storeEmail && s.storeEmail.toLowerCase() !== c.fromAddress.toLowerCase() ? s.storeEmail : undefined;
  return {
    from: { name: c.fromName || s.storeName, address: c.fromAddress },
    replyTo,
    // RFC 3834: no "out of office" replies to these.
    headers: { 'Auto-Submitted': 'auto-generated' },
  };
}

/** One notification per hour at most, however many messages fail together. */
async function notifyFailure(t: Sql, message: string, emailId: number) {
  const recent = await t.value("SELECT 1 FROM notifications WHERE type = 'EMAIL_FAILED' AND read_at IS NULL AND created_at > now() - interval '1 hour'");
  if (!recent) await notify(t, 'EMAIL_FAILED', message, 'email', emailId);
}

/** A test message, sent now (not queued) so the owner sees the outcome at once. Throws explain(). */
export async function sendTestEmail(t: Sql, c: SmtpConfig, to: string) {
  const { subject, body } = await render(t, 'test', {});
  const m = transport(c);
  try {
    await m.sendMail({ ...(await envelopeOf(t, c)), to, subject, text: body });
  } catch (e) {
    throw explain(e, c);
  } finally {
    m.close();
  }
  await t.run("INSERT INTO emails (to_address, subject, body, template, status, attempts, sent_at) VALUES (?, ?, ?, 'test', 'sent', 1, now())", to, subject, body);
}

/** The queue at a glance, for the admin. */
export async function emailQueueStatus(t: Sql) {
  const row = await t.get<{ pending: number; failed: number; lastSentAt: string | null; lastError: string | null }>(
    `SELECT COUNT(*) FILTER (WHERE status = 'pending') AS pending,
            COUNT(*) FILTER (WHERE status = 'failed' AND created_at > now() - interval '7 days') AS failed,
            MAX(sent_at) AS "lastSentAt",
            (SELECT error FROM emails WHERE status = 'pending' AND error IS NOT NULL ORDER BY id DESC LIMIT 1) AS "lastError"
       FROM emails`,
  );
  return { ...row!, paused: queuePause() };
}

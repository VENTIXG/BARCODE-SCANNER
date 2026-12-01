/**
 * The shop's mail server (SMTP): where it is, checking it, and handing it a message.
 *
 * It is set in the admin (Settings → E-mail; the password is stored encrypted, lib/secrets.ts)
 * or by the server environment, which then wins:
 *   SHOP_SMTP_HOST, SHOP_SMTP_PORT, SHOP_SMTP_SECURITY (starttls | tls | none),
 *   SHOP_SMTP_USER, SHOP_SMTP_PASSWORD, SHOP_SMTP_FROM, SHOP_SMTP_FROM_NAME.
 *
 * Messages themselves are queued and retried by lib/email.ts; nothing here waits on an order.
 */
import nodemailer, { type NodemailerError } from 'nodemailer';
import { z } from 'zod';
import type { Sql } from '../db/sql.js';
import { HttpError, badRequest } from './errors.js';
import { getSecret, hasSecret, setSecret } from './secrets.js';

export const SECURITY = ['starttls', 'tls', 'none'] as const;
export type Security = (typeof SECURITY)[number];

const LOCAL = /^(localhost|127(?:\.\d{1,3}){3}|::1)$/i;

/** What the admin enters (the password travels separately and is never read back). */
export const smtpSchema = z
  .object({
    host: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/, 'Not a valid server name'),
    port: z.number().int().min(1).max(65535),
    security: z.enum(SECURITY),
    username: z.string().trim().max(200),
    fromAddress: z.email().max(200),
    fromName: z.string().trim().max(100),
  })
  .strict();
export type SmtpSettings = z.infer<typeof smtpSchema>;

export interface SmtpConfig extends SmtpSettings {
  password: string;
  source: 'environment' | 'settings';
}

/** Without encryption a password would cross the network readable: only a server on this machine may take one. */
function checkSafe(c: Pick<SmtpConfig, 'host' | 'security' | 'username'>) {
  if (c.security === 'none' && c.username && !LOCAL.test(c.host))
    throw badRequest('Without encryption the password would travel unprotected: choose STARTTLS or TLS', 'SMTP_PLAINTEXT_PASSWORD');
}

function fromEnvironment(): SmtpConfig | null {
  const e = process.env;
  const host = (e.SHOP_SMTP_HOST ?? '').trim();
  if (!host) return null;
  const port = Number(e.SHOP_SMTP_PORT || 0);
  const security = ((e.SHOP_SMTP_SECURITY ?? '').trim().toLowerCase() || (port === 465 ? 'tls' : 'starttls')) as Security;
  const username = (e.SHOP_SMTP_USER ?? '').trim();
  const parsed = smtpSchema.safeParse({
    host,
    port: port || (security === 'tls' ? 465 : security === 'none' ? 25 : 587),
    security,
    username,
    fromAddress: (e.SHOP_SMTP_FROM ?? '').trim() || (username.includes('@') ? username : ''),
    fromName: (e.SHOP_SMTP_FROM_NAME ?? '').trim(),
  });
  if (!parsed.success) {
    warnOnce(`SHOP_SMTP_* is incomplete or invalid (${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}): e-mail is not sent`);
    return null;
  }
  const c: SmtpConfig = { ...parsed.data, password: e.SHOP_SMTP_PASSWORD ?? '', source: 'environment' };
  try {
    checkSafe(c);
  } catch (err) {
    warnOnce(`SHOP_SMTP_*: ${(err as Error).message}: e-mail is not sent`);
    return null;
  }
  return c;
}

let warned = '';
function warnOnce(message: string) {
  if (warned === message) return;
  warned = message;
  console.error(`[shop] ${message}`);
}

export const smtpFromEnvironment = () => Boolean((process.env.SHOP_SMTP_HOST ?? '').trim());

/** The mail server in use, or null: e-mail is then only kept in the admin ("captured"). */
export async function mailConfig(t: Sql): Promise<SmtpConfig | null> {
  if (smtpFromEnvironment()) return fromEnvironment();
  const saved = smtpSchema.safeParse(await t.value("SELECT value FROM settings WHERE key = 'smtp'"));
  if (!saved.success) return null;
  return { ...saved.data, password: (await getSecret(t, 'smtp_password')) ?? '', source: 'settings' };
}

/** Cheap check for the order transaction: will a message written now be sent? */
export async function mailEnabled(t: Sql): Promise<boolean> {
  if (smtpFromEnvironment()) return fromEnvironment() !== null;
  return Boolean(await t.value("SELECT 1 FROM settings WHERE key = 'smtp'"));
}

/** For the admin: everything but the password, and whether the saved one can still be read. */
export async function mailSettingsView(t: Sql) {
  const c = await mailConfig(t);
  const saved = c?.source === 'settings' && (await hasSecret(t, 'smtp_password'));
  return {
    configured: Boolean(c),
    source: c?.source ?? (smtpFromEnvironment() ? 'environment' : null),
    host: c?.host ?? '',
    port: c?.port ?? 587,
    security: c?.security ?? 'starttls',
    username: c?.username ?? '',
    fromAddress: c?.fromAddress ?? '',
    fromName: c?.fromName ?? '',
    passwordSaved: c?.source === 'environment' ? Boolean(c.password) : saved,
    /** The server's secret key changed since the password was saved: it must be entered again. */
    passwordUnreadable: Boolean(saved && !c?.password),
  };
}

export async function saveMailSettings(t: Sql, s: SmtpSettings, password: string | null | undefined) {
  await t.run(
    "INSERT INTO settings (key, value) VALUES ('smtp', ?::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    JSON.stringify(s),
  );
  if (!s.username) await setSecret(t, 'smtp_password', null);
  else if (password) await setSecret(t, 'smtp_password', password);
}

export async function removeMailSettings(t: Sql) {
  await t.run("DELETE FROM settings WHERE key = 'smtp'");
  await setSecret(t, 'smtp_password', null);
}

/**
 * The settings the admin is about to save, completed with the saved password when none is
 * entered (it is kept), and checked for safety. A username needs a password.
 */
export async function candidate(t: Sql, s: SmtpSettings, password: string | null | undefined): Promise<SmtpConfig> {
  const c: SmtpConfig = { ...s, password: password || (s.username ? ((await getSecret(t, 'smtp_password')) ?? '') : ''), source: 'settings' };
  checkSafe(c);
  if (c.username && !c.password) throw badRequest('Enter the password of the e-mail account', 'SMTP_NO_PASSWORD');
  return c;
}

// ---- Talking to the server -------------------------------------------------------------------

export function transport(c: SmtpConfig) {
  return nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.security === 'tls',
    requireTLS: c.security === 'starttls',
    ignoreTLS: c.security === 'none',
    auth: c.username ? { user: c.username, pass: c.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    dnsTimeout: 10_000,
    socketTimeout: 60_000,
  });
}

/** Connects and signs in, sends nothing. Throws an HttpError the admin can act on. */
export async function verifyMailServer(c: SmtpConfig) {
  const m = transport(c);
  try {
    await m.verify();
  } catch (e) {
    throw explain(e, c);
  } finally {
    m.close();
  }
}

/**
 * A failure to send, in words the owner can act on (the admin shows them in Greek, by code),
 * with what the server said, whether the same message could ever go (permanent) and whether
 * the server itself is the problem (connection: every message would fail the same way now).
 */
export type MailFailure = HttpError & { permanent: boolean; connection: boolean; detail: string };

const PORTS = ' (port 465 is used with TLS, port 587 with STARTTLS)';

export function explain(e: unknown, c?: Pick<SmtpConfig, 'port' | 'security'>): MailFailure {
  const err = (e ?? {}) as NodemailerError;
  const code = err.code ?? '';
  const original = err.originalCode ?? '';
  const text = String(err.message ?? e).slice(0, 300);
  const response = String(err.response ?? '').trim().slice(0, 300);
  const portHint = Boolean(c && ((c.port === 465 && c.security !== 'tls') || (c.port === 587 && c.security === 'tls')));
  const fail = (message: string, kind: string, permanent: boolean, connection: boolean, detail = '') =>
    Object.assign(badRequest(message, kind, { detail, portHint }), { permanent, connection, detail });

  // 530: the server wants a sign-in it did not get (no username set): every message would fail.
  if (code === 'EAUTH' || code === 'ENOAUTH' || err.responseCode === 530)
    return fail('The mail server refused the username or password', 'SMTP_AUTH', false, true, response);
  if (code === 'EDNS' || original === 'ENOTFOUND' || original === 'EAI_AGAIN') return fail('There is no mail server with this name', 'SMTP_HOST', false, true);
  if (code === 'ETLS' || /ssl|tls|wrong version number|certificate/i.test(text))
    return fail(`The secure connection to the mail server failed${portHint ? PORTS : ': check the security setting'}`, 'SMTP_TLS', false, true, text);
  if (code === 'ETIMEDOUT') return fail(`The mail server did not answer in time${portHint ? PORTS : ': check the address and the port'}`, 'SMTP_TIMEOUT', false, true);
  if (code === 'ESOCKET' || code === 'ECONNECTION' || original.startsWith('ECONN'))
    return fail(`The mail server does not answer at this address and port${portHint ? PORTS : ''}`, 'SMTP_UNREACHABLE', false, true);
  if (err.responseCode) {
    const permanent = err.permanent ?? (err.responseCode >= 500 && err.responseCode !== 503);
    // 421: the server is closing the connection for everyone (overloaded, shutting down).
    if (permanent) return fail('The mail server refused the message', 'SMTP_REJECTED', true, false, response || text);
    return fail('The mail server could not take the message now', 'SMTP_TEMPORARY', false, err.responseCode === 421, response || text);
  }
  return fail('Sending failed', 'SMTP_ERROR', false, true, text);
}

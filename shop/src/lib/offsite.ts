/**
 * Off-site copies of the shop's backups, in S3-compatible cloud storage (AWS S3, Backblaze B2,
 * Cloudflare R2, Wasabi, Hetzner, MinIO…). The same design as the warehouse server's
 * (server/src/lib/offsite.ts): if the shop's server is lost, a new one restores from the bucket.
 *
 * Every backup (daily, manual, before an update) is uploaded right after it is made; uploads
 * that fail are retried every 30 minutes. The bucket keeps the newest S3_KEEP copies.
 *
 * Configured only through environment variables (set by `eshop offsite`), so keys never end up
 * in the database or in its backups:
 *   S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY   required
 *   S3_ENDPOINT        provider URL; empty means AWS S3
 *   S3_REGION          default us-east-1 (Cloudflare R2: auto)
 *   S3_PREFIX          folder inside the bucket, default eshop/
 *   S3_KEEP            copies to keep in the bucket, default 60
 *   BACKUP_PASSPHRASE  optional: encrypt copies (AES-256-GCM, key from scrypt) before they leave
 *                      the server; the same format as the warehouse's copies
 *
 * The last upload and the last error are kept in offsite-status.json in the backup folder
 * (shown in the admin): nothing is written to the database.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_FILE_RE, backupDir, listBackups, onBackup } from './backup.js';
import { badRequest } from './errors.js';
import { S3Client, type S3Config } from './s3.js';

export interface OffsiteSettings {
  s3: S3Config;
  prefix: string;
  keep: number;
  passphrase: string | null;
}

export function offsiteSettings(env: NodeJS.ProcessEnv = process.env): OffsiteSettings | null {
  const bucket = env.S3_BUCKET?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  let prefix = (env.S3_PREFIX ?? 'eshop/').trim().replace(/^\/+/, '');
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  return {
    s3: {
      endpoint: env.S3_ENDPOINT?.trim() || undefined,
      region: env.S3_REGION?.trim() || 'us-east-1',
      bucket,
      accessKeyId,
      secretAccessKey,
      pathStyle: env.S3_PATH_STYLE ? env.S3_PATH_STYLE === 'true' : undefined,
    },
    prefix,
    keep: Math.max(1, Number(env.S3_KEEP) || 60),
    passphrase: env.BACKUP_PASSPHRASE?.length ? env.BACKUP_PASSPHRASE : null,
  };
}

// ---- Encryption (the warehouse's format: one way to open both) ----------------------------------

const MAGIC = Buffer.from('IMSENC01');

const deriveKey = (passphrase: string, salt: Buffer) => crypto.scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

/** MAGIC | salt (16) | iv (12) | tag (16) | ciphertext */
export function encryptBackup(data: Buffer, passphrase: string): Buffer {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv, { authTagLength: 16 });
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export const isEncryptedBackup = (data: Buffer) => data.length > MAGIC.length && data.subarray(0, MAGIC.length).equals(MAGIC);

export function decryptBackup(data: Buffer, passphrase: string): Buffer {
  if (!isEncryptedBackup(data)) return data;
  const salt = data.subarray(8, 24);
  const iv = data.subarray(24, 36);
  const tag = data.subarray(36, 52);
  // The full 16-byte tag, always: a shortened tag would be easier to forge.
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data.subarray(52)), decipher.final()]);
  } catch {
    throw badRequest('Wrong BACKUP_PASSPHRASE: this copy cannot be decrypted', 'OFFSITE_PASSPHRASE');
  }
}

// ---- Status (a small file next to the backups; no secrets) ---------------------------------------

interface StoredStatus {
  lastUploadAt?: string | null;
  lastFile?: string | null;
  lastError?: string | null;
  lastErrorAt?: string | null;
}

const statusFile = () => {
  const dir = backupDir();
  return dir ? path.join(dir, 'offsite-status.json') : '';
};

function readStatus(): StoredStatus {
  const f = statusFile();
  try {
    return f && fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as StoredStatus) : {};
  } catch {
    return {};
  }
}

function writeStatus(patch: StoredStatus) {
  const f = statusFile();
  if (!f) return;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify({ ...readStatus(), ...patch }, null, 2));
    fs.renameSync(`${f}.tmp`, f);
  } catch {
    /* the status is a convenience: never fail an upload because of it */
  }
}

export interface OffsiteStatus {
  configured: boolean;
  host: string | null;
  bucket: string | null;
  prefix: string | null;
  encrypted: boolean;
  keep: number | null;
  lastUploadAt: string | null;
  lastFile: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export function offsiteStatus(): OffsiteStatus {
  const s = offsiteSettings();
  const st = readStatus();
  return {
    configured: Boolean(s),
    host: s ? new S3Client(s.s3).host : null,
    bucket: s?.s3.bucket ?? null,
    prefix: s?.prefix ?? null,
    encrypted: Boolean(s?.passphrase),
    keep: s?.keep ?? null,
    lastUploadAt: st.lastUploadAt ?? null,
    lastFile: st.lastFile ?? null,
    lastError: s ? st.lastError || null : null,
    lastErrorAt: s && st.lastError ? (st.lastErrorAt ?? null) : null,
  };
}

// ---- Copies in the bucket ------------------------------------------------------------------------

export interface RemoteBackup {
  /** The backup's name (the same as the local file's). */
  name: string;
  key: string;
  size: number;
  createdAt: string;
  encrypted: boolean;
}

function requireSettings(): OffsiteSettings {
  const s = offsiteSettings();
  if (!s) throw badRequest('Cloud backup is not configured on this server (eshop offsite)', 'OFFSITE_NOT_CONFIGURED');
  return s;
}

export async function listRemote(s: OffsiteSettings = requireSettings()): Promise<RemoteBackup[]> {
  const objects = await new S3Client(s.s3).listObjects(s.prefix);
  return objects
    .map((o) => {
      const rest = o.key.slice(s.prefix.length);
      const encrypted = rest.endsWith('.enc');
      const name = encrypted ? rest.slice(0, -4) : rest;
      return { name, key: o.key, size: o.size, createdAt: o.lastModified, encrypted };
    })
    .filter((r) => BACKUP_FILE_RE.test(r.name))
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

async function upload(s: OffsiteSettings, file: string, name: string) {
  const data = fs.readFileSync(file);
  const body = s.passphrase ? encryptBackup(data, s.passphrase) : data;
  const key = `${s.prefix}${name}${s.passphrase ? '.enc' : ''}`;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await new S3Client(s.s3).putObject(key, body);
      return;
    } catch (e) {
      lastErr = e;
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  throw lastErr;
}

let syncing: Promise<{ uploaded: string[] }> | null = null;

/**
 * Uploads every local backup newer than the newest copy in the bucket (only the newest one the
 * first time), then deletes the oldest copies beyond S3_KEEP. One at a time.
 */
export function syncOffsite(): Promise<{ uploaded: string[] }> {
  if (syncing) return syncing;
  syncing = (async () => {
    const s = offsiteSettings();
    const dir = backupDir();
    if (!s || !dir) return { uploaded: [] };
    const uploaded: string[] = [];
    try {
      const remote = await listRemote(s);
      const newestRemote = remote[0]?.name ?? '';
      const local = listBackups(dir);
      const pending = (newestRemote ? local.filter((f) => f.name > newestRemote) : local.slice(0, 1)).reverse();
      for (const f of pending) {
        await upload(s, path.join(dir, f.name), f.name);
        uploaded.push(f.name);
        writeStatus({ lastUploadAt: new Date().toISOString(), lastFile: f.name });
      }
      if (uploaded.length || remote.length > s.keep) {
        const client = new S3Client(s.s3);
        for (const old of (await listRemote(s)).slice(s.keep)) await client.deleteObject(old.key);
      }
      writeStatus({ lastError: null, lastErrorAt: null });
      return { uploaded };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      writeStatus({ lastError: message.slice(0, 500), lastErrorAt: new Date().toISOString() });
      throw e;
    }
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

const syncQuietly = () => {
  syncOffsite().then(
    (r) => r.uploaded.length && console.log(`[offsite] uploaded ${r.uploaded.join(', ')}`),
    (e) => console.error('[offsite] upload failed:', e?.message ?? e),
  );
};

let timer: NodeJS.Timeout | null = null;
let unhook: (() => void) | null = null;

/** Upload after every backup; retry every 30 minutes (index.ts). */
export function startOffsiteSync() {
  if (timer || !offsiteSettings()) return;
  unhook = onBackup(() => syncQuietly());
  setTimeout(syncQuietly, 90_000).unref();
  timer = setInterval(syncQuietly, 30 * 60_000);
  timer.unref();
}

export function stopOffsiteSync() {
  if (timer) clearInterval(timer);
  timer = null;
  unhook?.();
  unhook = null;
}

/**
 * Fetches a copy from the bucket into the backup folder (decrypted) and returns its path; an
 * identical local file is reused. A new server restores from it with `eshop restore`.
 */
export async function downloadRemote(name: string): Promise<string> {
  if (!BACKUP_FILE_RE.test(name)) throw badRequest('Invalid backup file name');
  const s = requireSettings();
  const dir = backupDir();
  if (!dir) throw badRequest('No backup folder is set (SHOP_BACKUP_DIR)', 'NO_BACKUP_DIR');
  const found = (await listRemote(s)).find((r) => r.name === name);
  if (!found) throw badRequest('This copy is not in the cloud storage', 'OFFSITE_NOT_FOUND');
  let data = await new S3Client(s.s3).getObject(found.key);
  if (isEncryptedBackup(data)) {
    if (!s.passphrase) throw badRequest('This copy is encrypted: set BACKUP_PASSPHRASE on the server first', 'OFFSITE_PASSPHRASE');
    data = decryptBackup(data, s.passphrase);
  }
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  if (!fs.existsSync(file) || fs.statSync(file).size !== data.length) {
    fs.writeFileSync(`${file}.part`, data);
    fs.renameSync(`${file}.part`, file);
  }
  return file;
}

/** Writes, reads back and deletes a small file: proves the keys, the bucket and the permissions. */
export async function testOffsite(): Promise<{ ms: number; host: string; bucket: string }> {
  const s = requireSettings();
  const client = new S3Client(s.s3);
  const started = Date.now();
  const key = `${s.prefix}.connection-test-${crypto.randomBytes(4).toString('hex')}`;
  const probe = Buffer.from(`E-shop connection test ${new Date().toISOString()}`);
  await client.putObject(key, probe, 'text/plain');
  const back = await client.getObject(key);
  await client.deleteObject(key);
  if (!back.equals(probe)) throw new Error('The file read back from the bucket is different');
  await client.listObjects(s.prefix);
  return { ms: Date.now() - started, host: client.host, bucket: s.s3.bucket };
}

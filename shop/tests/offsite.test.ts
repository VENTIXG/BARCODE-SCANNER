/**
 * Copies of the shop's backups in cloud storage (lib/offsite.ts). The storage tests need an
 * S3-compatible server, as in CI:
 *
 *   docker run -d -p 9000:7070 versity/versitygw --access testkey --secret testsecret123456 posix /tmp
 *   curl -X PUT --aws-sigv4 aws:amz:us-east-1:s3 --user testkey:testsecret123456 http://127.0.0.1:9000/ims-backups
 *   S3_TEST_ENDPOINT=http://127.0.0.1:9000 npm test -w shop
 *
 * Without S3_TEST_ENDPOINT only the parts that need no server run.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { getDb, initDb } from '../src/db/index.js';
import { listBackups, restoreFrom, runBackup } from '../src/lib/backup.js';
import { decryptBackup, downloadRemote, encryptBackup, isEncryptedBackup, listRemote, offsiteSettings, offsiteStatus, syncOffsite, testOffsite } from '../src/lib/offsite.js';
import { S3Client } from '../src/lib/s3.js';
import { ensureFirstAdmin } from '../src/lib/users.js';
import { login } from './helpers.js';

const endpoint = process.env.S3_TEST_ENDPOINT;
const creds = {
  endpoint,
  region: process.env.S3_TEST_REGION ?? 'us-east-1',
  bucket: process.env.S3_TEST_BUCKET ?? 'ims-backups',
  accessKeyId: process.env.S3_TEST_ACCESS_KEY ?? 'testkey',
  secretAccessKey: process.env.S3_TEST_SECRET ?? 'testsecret123456',
};
const prefix = `shop-test-${Date.now().toString(36)}/`;
const KEYS = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PREFIX', 'S3_KEEP', 'BACKUP_PASSPHRASE'];
/** Backup file names carry the second: two in the same second would share a name. */
const second = () => new Promise((r) => setTimeout(r, 1100));
const noStorage = () => {
  for (const k of KEYS) delete process.env[k];
};

/** The test bucket's settings (and nothing left from a previous call, e.g. a passphrase). */
function useStorage(extra: Record<string, string> = {}) {
  noStorage();
  Object.assign(process.env, {
    S3_ENDPOINT: creds.endpoint,
    S3_REGION: creds.region,
    S3_BUCKET: creds.bucket,
    S3_ACCESS_KEY_ID: creds.accessKeyId,
    S3_SECRET_ACCESS_KEY: creds.secretAccessKey,
    S3_PREFIX: prefix,
    S3_KEEP: '2',
    ...extra,
  });
}

const backupDirBefore = process.env.SHOP_BACKUP_DIR;
beforeAll(async () => {
  process.env.SHOP_BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-offsite-'));
  await initDb();
  await ensureFirstAdmin(getDb(), () => {});
});
afterAll(() => {
  noStorage();
  if (backupDirBefore === undefined) delete process.env.SHOP_BACKUP_DIR;
  else process.env.SHOP_BACKUP_DIR = backupDirBefore;
});

describe('encryption of the copies', () => {
  it('encrypts and decrypts; a wrong passphrase is refused; plain files pass through', () => {
    const data = zlib.gzipSync(Buffer.from('#eshop-backup {"schema":12}\n'));
    const enc = encryptBackup(data, 'correct horse');
    expect(isEncryptedBackup(enc)).toBe(true);
    expect(enc.includes(data)).toBe(false);
    expect(decryptBackup(enc, 'correct horse').equals(data)).toBe(true);
    expect(() => decryptBackup(enc, 'wrong')).toThrow(/passphrase/i);
    expect(decryptBackup(data, 'any').equals(data)).toBe(true);
    // Two encryptions of the same file differ (a new salt and IV every time).
    expect(encryptBackup(data, 'correct horse').equals(enc)).toBe(false);
  });
});

describe('settings', () => {
  it('off unless bucket and both keys are set; the folder is eshop/ and always ends with /', () => {
    expect(offsiteSettings({})).toBeNull();
    expect(offsiteSettings({ S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k' })).toBeNull();
    const s = offsiteSettings({ S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' });
    expect(s).toMatchObject({ prefix: 'eshop/', keep: 60, passphrase: null });
    expect(offsiteSettings({ S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', S3_PREFIX: '/my-shop' })?.prefix).toBe('my-shop/');
    expect(new S3Client(s!.s3).host).toBe('b.s3.us-east-1.amazonaws.com');
  });

  it('without settings: the status says so, syncing does nothing, the admin cannot push', async () => {
    noStorage();
    expect(offsiteStatus()).toMatchObject({ configured: false, bucket: null, lastError: null });
    expect(await syncOffsite()).toEqual({ uploaded: [] });
    const owner = await login(createApp(), 'owner@example.com', 'Owner-Passw0rd');
    expect((await owner.get('/api/admin/backups')).body.data.offsite).toMatchObject({ configured: false });
    const r = await owner.post('/api/admin/backups/offsite-sync');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('OFFSITE_NOT_CONFIGURED');
  });
});

describe.skipIf(!endpoint)('S3-compatible storage', () => {
  const app = createApp();
  let owner: Awaited<ReturnType<typeof login>>;
  beforeAll(async () => {
    owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
  });

  it('the connection test writes, reads back and deletes a file', async () => {
    useStorage();
    const r = await testOffsite();
    expect(r.bucket).toBe(creds.bucket);
    expect((await new S3Client(offsiteSettings()!.s3).listObjects(prefix)).filter((o) => o.key.includes('connection-test'))).toEqual([]);
  });

  it('the first time only the newest backup goes up; then every newer one; the bucket keeps S3_KEEP', async () => {
    useStorage();
    const db = getDb();
    await runBackup(db, 'manual');
    await second();
    const newest = await runBackup(db, 'manual');
    expect((await syncOffsite()).uploaded).toEqual([newest.name]);
    await second();
    const a = await runBackup(db, 'manual');
    await second();
    const b = await runBackup(db, 'before-update-v1-7-0');
    expect((await syncOffsite()).uploaded).toEqual([a.name, b.name]);
    // S3_KEEP=2: the oldest copy was deleted.
    expect((await listRemote()).map((r) => r.name)).toEqual([b.name, a.name]);
    expect((await syncOffsite()).uploaded).toEqual([]);
    expect(offsiteStatus()).toMatchObject({ configured: true, bucket: creds.bucket, lastFile: b.name, lastError: null, encrypted: false });
  });

  it('the admin sees the cloud copies and can upload now; who did it is recorded', async () => {
    useStorage();
    await second();
    const f = await runBackup(getDb(), 'manual');
    const shown = (await owner.get('/api/admin/backups')).body.data.offsite;
    expect(shown).toMatchObject({ configured: true, bucket: creds.bucket, keep: 2 });
    expect(JSON.stringify(shown)).not.toContain(creds.secretAccessKey);
    const r = await owner.post('/api/admin/backups/offsite-sync');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.uploaded).toEqual([f.name]);
    expect(await getDb().value("SELECT COUNT(*) FROM audit_logs WHERE action = 'BACKUP.OFFSITE_SYNC'")).toBeGreaterThan(0);
  });

  it('a new server restores from the bucket: the copy comes down and the data comes back', async () => {
    useStorage();
    const db = getDb();
    await db.run("INSERT INTO brands (name, slug) VALUES ('Πριν το cloud', 'prin-to-cloud')");
    await second();
    const saved = await runBackup(db, 'manual');
    await syncOffsite();
    // The local file is lost; the shop's data changes.
    fs.rmSync(path.join(process.env.SHOP_BACKUP_DIR!, saved.name));
    await db.run("DELETE FROM brands WHERE slug = 'prin-to-cloud'");
    const file = await downloadRemote(saved.name);
    expect(path.basename(file)).toBe(saved.name);
    await restoreFrom(db, file);
    expect(await db.value("SELECT name::text FROM brands WHERE slug = 'prin-to-cloud'")).toBe('Πριν το cloud');
    await expect(downloadRemote('../../etc/passwd')).rejects.toThrow(/Invalid backup file name/);
    await expect(downloadRemote('eshop_2001-01-01_000000_manual.jsonl.gz')).rejects.toThrow(/not in the cloud/);
  });

  it('with BACKUP_PASSPHRASE the bucket holds only encrypted copies, opened only with the passphrase', async () => {
    useStorage({ S3_PREFIX: `${prefix}enc/`, BACKUP_PASSPHRASE: 'Shop-backup-passphrase-1' });
    await second();
    const f = await runBackup(getDb(), 'manual');
    await syncOffsite();
    const remote = await listRemote();
    expect(remote.map((r) => [r.name, r.encrypted])).toEqual([[f.name, true]]);
    const raw = await new S3Client(offsiteSettings()!.s3).getObject(remote[0].key);
    expect(isEncryptedBackup(raw)).toBe(true);
    expect(raw.includes(Buffer.from('#eshop-backup'))).toBe(false);
    fs.rmSync(path.join(process.env.SHOP_BACKUP_DIR!, f.name));
    useStorage({ S3_PREFIX: `${prefix}enc/`, BACKUP_PASSPHRASE: 'wrong passphrase' });
    await expect(downloadRemote(f.name)).rejects.toThrow(/passphrase/i);
    useStorage({ S3_PREFIX: `${prefix}enc/` });
    await expect(downloadRemote(f.name)).rejects.toThrow(/encrypted/);
    useStorage({ S3_PREFIX: `${prefix}enc/`, BACKUP_PASSPHRASE: 'Shop-backup-passphrase-1' });
    const back = fs.readFileSync(await downloadRemote(f.name));
    expect(zlib.gunzipSync(back).toString('utf8').startsWith('#eshop-backup ')).toBe(true);
  });

  it('a failed upload is recorded for the admin and cleared by the next good one', async () => {
    useStorage({ S3_SECRET_ACCESS_KEY: 'not-the-secret' });
    await second();
    await runBackup(getDb(), 'manual');
    await expect(syncOffsite()).rejects.toThrow();
    expect(offsiteStatus().lastError).toBeTruthy();
    // The restore above signed everyone out.
    owner = await login(app, 'owner@example.com', 'Owner-Passw0rd');
    const r = await owner.post('/api/admin/backups/offsite-sync');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('OFFSITE_FAILED');
    useStorage();
    await syncOffsite();
    expect(offsiteStatus().lastError).toBeNull();
    // The local backups are untouched by all this.
    expect(listBackups(process.env.SHOP_BACKUP_DIR!).length).toBeGreaterThan(0);
  });
});

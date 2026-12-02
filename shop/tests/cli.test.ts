/** The shop's server commands (src/cli.ts), run as separate processes as an administrator would. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { connect, type Database } from '../src/db/index.js';

const shopRoot = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-cli-'));
// The commands run in other processes: the built-in database is then a folder (not memory).
const url = process.env.SHOP_DATABASE_URL === 'memory://' ? '' : (process.env.SHOP_DATABASE_URL ?? '');

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: shopRoot,
    env: { ...process.env, SHOP_DATA_DIR: dir, SHOP_DATABASE_URL: url, SHOP_ADMIN_PASSWORD: 'Cli-admin-pass-1', VITEST: '' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

async function withDb<T>(fn: (db: Database) => Promise<T>): Promise<T> {
  const db = await connect(url, path.join(dir, 'pgdata'));
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

describe('shop server commands', () => {
  it('reset-two-factor turns off two-step sign-in of a staff account and ends its sessions', async () => {
    expect(cli('create-admin', 'cli-owner@example.com')).toMatchObject({ code: 0, out: expect.stringMatching(/is ready/) });
    expect(cli('reset-two-factor', 'cli-owner@example.com')).toMatchObject({ code: 0, out: expect.stringMatching(/not on .*nothing to do/) });
    const before = await withDb(async (db) => {
      await db.run(
        `UPDATE users SET totp_secret_enc = 'v1:x', totp_enabled_at = now(), totp_last_step = 1, recovery_codes = '["a"]'::jsonb
          WHERE email = 'cli-owner@example.com'`,
      );
      return db.value<number>("SELECT token_version FROM users WHERE email = 'cli-owner@example.com'");
    });
    const r = cli('reset-two-factor', 'cli-owner@example.com');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/Two-step sign-in of cli-owner@example\.com was turned off/);
    const row = await withDb((db) =>
      db.get("SELECT totp_secret_enc, totp_enabled_at, totp_last_step, recovery_codes, token_version FROM users WHERE email = 'cli-owner@example.com'"),
    );
    expect(row).toEqual({ totp_secret_enc: null, totp_enabled_at: null, totp_last_step: null, recovery_codes: [], token_version: before! + 1 });
    expect(await withDb((db) => db.value("SELECT COUNT(*) FROM audit_logs WHERE action = 'USER.TWO_FACTOR_RESET'"))).toBe(1);
    expect(cli('reset-two-factor', 'nobody@example.com')).toMatchObject({ code: 2, err: expect.stringMatching(/No staff account/) });
    expect(cli('reset-two-factor').code).toBe(2);
  }, 120_000);
});

describe('the commands the server tool (eshop) uses', () => {
  it('backup with a label prints the file name last; schema-version of the database and of a backup', async () => {
    const r = cli('backup', 'before-update-v1-7-0');
    expect(r.code, r.err).toBe(0);
    const name = r.out.split('\n').at(-1)!;
    expect(name).toMatch(/^eshop_\d{4}-\d{2}-\d{2}_\d{6}_before-update-v1-7-0\.jsonl\.gz$/);
    expect(fs.existsSync(path.join(dir, 'backups', name))).toBe(true);
    const { latestSchemaVersion } = await import('../src/db/migrations.js');
    expect(cli('schema-version').out).toBe(String(latestSchemaVersion));
    expect(cli('schema-version', path.join(dir, 'backups', name)).out).toBe(String(latestSchemaVersion));
    expect(cli('backup', 'auto').code).toBe(2);
    expect(cli('backup', '../../x').code).toBe(2);
  }, 120_000);

  it('restore --reset rebuilds a database that a newer version had upgraded, then loads the backup', async () => {
    const made = cli('backup', 'before-rollback');
    expect(made.code, made.err).toBe(0);
    const file = path.join(dir, 'backups', made.out.split('\n').at(-1)!);
    // As if a newer version had upgraded the database: this version refuses to open it…
    await withDb(async (db) => {
      await db.run("INSERT INTO schema_migrations (version, name) VALUES (999, 'from_the_future')");
      await db.exec('CREATE TABLE future_things (id INT)');
      await db.run("INSERT INTO brands (name, slug) VALUES ('Μετά την ενημέρωση', 'meta')");
    });
    expect(cli('schema-version').out).toBe('999');
    const refused = cli('restore', file, '--yes');
    expect(refused.code).not.toBe(0);
    expect(refused.err).toMatch(/newer version of the shop/);
    // …and --reset needs --yes, then puts back the data of the backup at this version's schema.
    expect(cli('restore', file, '--reset').code).toBe(2);
    const r = cli('restore', file, '--yes', '--reset');
    expect(r.code, r.err).toBe(0);
    const { latestSchemaVersion } = await import('../src/db/migrations.js');
    expect(cli('schema-version').out).toBe(String(latestSchemaVersion));
    await withDb(async (db) => {
      expect(await db.value("SELECT COUNT(*) FROM brands WHERE slug = 'meta'")).toBe(0);
      expect(await db.value("SELECT to_regclass('future_things') IS NULL")).toBe(true);
      expect(await db.value("SELECT COUNT(*) FROM users WHERE email = 'cli-owner@example.com'")).toBe(1);
    });
    expect(cli('restore', path.join(dir, 'nope.jsonl.gz'), '--yes', '--reset').code).toBe(2);
  }, 180_000);

  it('cloud commands without cloud settings say so', () => {
    const env = { S3_BUCKET: '', S3_ACCESS_KEY_ID: '', S3_SECRET_ACCESS_KEY: '' };
    Object.assign(process.env, env);
    expect(JSON.parse(cli('offsite-status').out)).toMatchObject({ configured: false });
    const t = cli('offsite-test');
    expect(t.code).toBe(1);
    expect(t.err).toMatch(/not configured/);
  }, 60_000);
});

describe('reset-password', () => {
  it('gives a staff account a temporary password, to be changed at the next sign-in; sessions end', async () => {
    const before = await withDb((db) => db.value<number>("SELECT token_version FROM users WHERE email = 'cli-owner@example.com'"));
    await withDb((db) => db.run("UPDATE users SET failed_logins = 9, locked_until = now() + interval '1 hour' WHERE email = 'cli-owner@example.com'"));
    const r = cli('reset-password', 'cli-owner@example.com');
    expect(r.code, r.err).toBe(0);
    const temp = r.out.split('\n').at(-1)!;
    expect(temp).toMatch(/^[A-Za-z2-9]{16}$/);
    const bcrypt = (await import('bcryptjs')).default;
    const row = await withDb((db) =>
      db.get<{ password_hash: string; must_change_password: boolean; failed_logins: number; locked_until: unknown; token_version: number }>(
        "SELECT password_hash, must_change_password, failed_logins, locked_until, token_version FROM users WHERE email = 'cli-owner@example.com'",
      ),
    );
    expect(await bcrypt.compare(temp, row!.password_hash)).toBe(true);
    expect(row).toMatchObject({ must_change_password: true, failed_logins: 0, locked_until: null, token_version: before! + 1 });
    expect(cli('reset-password', 'nobody@example.com')).toMatchObject({ code: 2, err: expect.stringMatching(/No staff account/) });
  }, 120_000);
});

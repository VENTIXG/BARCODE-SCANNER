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

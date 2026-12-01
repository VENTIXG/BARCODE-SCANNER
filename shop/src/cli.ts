/**
 * Server commands (in Docker: docker compose exec shop node shop/dist/cli.js <command>):
 *
 *   create-admin <email>     an administrator (password asked, or SHOP_ADMIN_PASSWORD)
 *   create-admin key         a warehouse key id and secret for WAREHOUSE_KEYS
 *   backup                   a backup now, into SHOP_BACKUP_DIR
 *   restore <file> [--yes]   replace all data with a backup (the current data is backed up first)
 *   reset-two-factor <email> turn off two-step sign-in of a staff account (phone and recovery codes lost)
 *
 * During development: npm run create-admin -w shop -- <email>, npm run cli -w shop -- restore <file>.
 * With the built-in database (SHOP_DATA_DIR), stop the shop before a restore.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline/promises';
import bcrypt from 'bcryptjs';

const [command, arg, ...rest] = process.argv.slice(2);
const usage = () => {
  console.error('Usage: create-admin <email> | create-admin key | backup | restore <file> [--yes] | reset-two-factor <email>');
  process.exit(2);
};
const ask = async (question: string) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer;
};

if (command === 'create-admin' && arg === 'key') {
  const id = `wh-${crypto.randomBytes(4).toString('hex')}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  console.log(`Shop:      WAREHOUSE_KEYS=${id}:${secret}`);
  console.log(`Warehouse: Settings → E-shop: key id ${id}, secret ${secret}`);
  process.exit(0);
}
if (!['create-admin', 'backup', 'restore', 'reset-two-factor'].includes(command ?? '') || (command !== 'backup' && !arg)) usage();

const { initDb, closeDb } = await import('./db/index.js');
const db = await initDb();

if (command === 'create-admin') {
  let password = process.env.SHOP_ADMIN_PASSWORD ?? '';
  if (!password) password = await ask('Password (at least 10 characters, letters and digits): ');
  if (password.length < 10 || !/\d/.test(password) || !/\p{L}/u.test(password)) {
    console.error('Password too weak');
    process.exit(2);
  }
  await db.run(
    `INSERT INTO users (email, full_name, role, password_hash) VALUES (?, 'Administrator', 'SUPER_ADMIN', ?)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, is_active = true, role = 'SUPER_ADMIN', token_version = users.token_version + 1`,
    arg,
    await bcrypt.hash(password, 12),
  );
  console.log(`Administrator ${arg} is ready.`);
}

if (command === 'reset-two-factor') {
  const u = await db.get<{ id: number; email: string; two_factor: boolean }>(
    'SELECT id, email::text AS email, totp_enabled_at IS NOT NULL AS two_factor FROM users WHERE email = ?',
    arg,
  );
  if (!u) {
    console.error(`No staff account ${arg}`);
    await closeDb();
    process.exit(2);
  }
  if (!u.two_factor) console.log(`Two-step sign-in is not on for ${u.email}: nothing to do.`);
  else {
    const { audit } = await import('./lib/audit.js');
    await db.tx(async (t) => {
      await t.run(
        `UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]',
                token_version = token_version + 1, updated_at = now() WHERE id = ?`,
        u.id,
      );
      await audit(t, null, 'USER.TWO_FACTOR_RESET', 'user', u.id, { from: 'command line' });
    });
    console.log(`Two-step sign-in of ${u.email} was turned off and their sessions ended.`);
    console.log('They sign in with the password only, and set it up again under Account.');
  }
}

if (command === 'backup') {
  const { backupDir, runBackup } = await import('./lib/backup.js');
  const f = await runBackup(db, 'manual');
  console.log(`Backup ${backupDir()}/${f.name} (${Math.round(f.size / 1024)} KB)`);
}

if (command === 'restore') {
  const { inspectBackup, restoreFrom, InvalidBackupError } = await import('./lib/backup.js');
  if (!fs.existsSync(arg)) {
    console.error(`No such file: ${arg}`);
    process.exit(2);
  }
  try {
    const s = await inspectBackup(arg);
    const r = s.rows;
    console.log(`Backup of ${s.createdAt} (shop ${s.appVersion || '?'}, schema ${s.schema}):`);
    console.log(`  ${r.products ?? 0} products, ${r.orders ?? 0} orders, ${r.customers ?? 0} customers, ${r.users ?? 0} staff accounts`);
    if (!rest.includes('--yes') && (await ask('All current data of the shop will be replaced by it. Type YES to continue: ')).trim() !== 'YES') {
      console.log('Nothing was changed.');
      process.exit(1);
    }
    const done = await restoreFrom(db, arg);
    console.log(`Restored. The data as it was before: ${done.safetyBackup}`);
    console.log('Everyone was signed out. In the warehouse app, press Settings → E-shop → "Send everything again"');
    console.log('so the shop gets the current stock and prices.');
  } catch (e) {
    if (e instanceof InvalidBackupError) {
      console.error(`${e.message}. Nothing was changed.`);
      process.exit(1);
    }
    throw e;
  }
}
await closeDb();

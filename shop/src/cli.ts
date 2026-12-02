/**
 * Server commands (on an installed server: sudo eshop …; in Docker: docker compose exec shop
 * node shop/dist/cli.js <command>):
 *
 *   create-admin <email>     an administrator (password asked, or SHOP_ADMIN_PASSWORD)
 *   create-admin key         a warehouse key id and secret for WAREHOUSE_KEYS
 *   backup [label]           a backup now, into SHOP_BACKUP_DIR; the last line is its file name
 *                            (labels: manual, before-update-v1-7-0, before-rollback)
 *   restore <file> [--yes] [--reset]
 *                            replace all data with a backup (the current data is backed up first);
 *                            --reset rebuilds the database from nothing first: going back to an
 *                            older version after a newer one had upgraded the database (eshop)
 *   schema-version [file]    the database's schema version, or a backup's
 *   reset-two-factor <email> turn off two-step sign-in of a staff account (phone and recovery codes lost)
 *   reset-password <email>   a new temporary password for a staff account (changed at the next sign-in)
 *   offsite-status | offsite-test | offsite-sync | offsite-list | offsite-download <name>
 *                            copies of the backups in cloud storage (S3_* settings, lib/offsite.ts)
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
  console.error(
    'Usage: create-admin <email> | create-admin key | backup [label] | restore <file> [--yes] [--reset] | schema-version [file] | reset-two-factor <email> | reset-password <email> | offsite-status | offsite-test | offsite-sync | offsite-list | offsite-download <name>',
  );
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
const NO_ARG = ['backup', 'schema-version', 'offsite-status', 'offsite-test', 'offsite-sync', 'offsite-list'];
const KNOWN = [...NO_ARG, 'create-admin', 'restore', 'reset-two-factor', 'reset-password', 'offsite-download'];
if (!KNOWN.includes(command ?? '') || (!NO_ARG.includes(command!) && !arg)) usage();

// ---- Commands that need no database, or must not migrate it ------------------------------------

if (command === 'schema-version') {
  if (arg) {
    // A backup's schema.
    const { inspectBackup } = await import('./lib/backup.js');
    console.log((await inspectBackup(arg)).schema);
  } else {
    // The database's, as it is (a newer one is not refused here).
    const { connect } = await import('./db/index.js');
    const raw = await connect();
    const v = await raw.value<number>('SELECT MAX(version) FROM schema_migrations').catch(() => 0);
    await raw.close();
    console.log(v ?? 0);
  }
  process.exit(0);
}

if (command?.startsWith('offsite-') && command !== 'offsite-sync') {
  const off = await import('./lib/offsite.js');
  try {
    if (command === 'offsite-status') console.log(JSON.stringify(off.offsiteStatus(), null, 2));
    if (command === 'offsite-test') {
      const r = await off.testOffsite();
      console.log(`Cloud storage works: ${r.bucket} at ${r.host} (${r.ms} ms).`);
    }
    if (command === 'offsite-list') for (const r of await off.listRemote()) console.log(`${r.name}\t${r.size}\t${r.createdAt}${r.encrypted ? '\tencrypted' : ''}`);
    if (command === 'offsite-download') console.log(await off.downloadRemote(arg!));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  process.exit(0);
}

const { initDb, closeDb, connect, migrate } = await import('./db/index.js');

// restore --reset: the database may have been upgraded by a newer version, which this one
// cannot open. Everything is removed and built again at this version's schema, then the
// backup is loaded. Only the server tool (eshop) uses it, after saving the current data.
if (command === 'restore' && rest.includes('--reset')) {
  const { inspectBackup, loadBackup, InvalidBackupError } = await import('./lib/backup.js');
  if (!fs.existsSync(arg)) {
    console.error(`No such file: ${arg}`);
    process.exit(2);
  }
  try {
    await inspectBackup(arg);
  } catch (e) {
    if (e instanceof InvalidBackupError) {
      console.error(`${e.message}. Nothing was changed.`);
      process.exit(1);
    }
    throw e;
  }
  if (!rest.includes('--yes')) {
    console.error('restore --reset needs --yes (it removes all current data)');
    process.exit(2);
  }
  const raw = await connect();
  await raw.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(raw);
  await loadBackup(raw, arg);
  await raw.close();
  console.log('Restored on a database built anew. Everyone was signed out.');
  process.exit(0);
}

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

if (command === 'reset-password') {
  // Letters and digits, no look-alikes (0/O, 1/l): read out over the phone if need be.
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let temp = '';
  while (!(/\d/.test(temp) && /[a-z]/i.test(temp))) temp = Array.from(crypto.randomBytes(16), (b) => alphabet[b % alphabet.length]).join('');
  const { audit } = await import('./lib/audit.js');
  const changed = await db.tx(async (t) => {
    const u = await t.get<{ id: number; email: string }>('SELECT id, email::text AS email FROM users WHERE email = ?', arg);
    if (!u) return null;
    await t.run(
      `UPDATE users SET password_hash = ?, must_change_password = true, failed_logins = 0, locked_until = NULL, is_active = true,
              token_version = token_version + 1, updated_at = now() WHERE id = ?`,
      await bcrypt.hash(temp, 12),
      u.id,
    );
    await audit(t, null, 'USER.PASSWORD_RESET', 'user', u.id, { from: 'command line' });
    return u;
  });
  if (!changed) {
    console.error(`No staff account ${arg}`);
    await closeDb();
    process.exit(2);
  }
  console.log(`New temporary password for ${changed.email} (they choose their own at the next sign-in; their sessions ended):`);
  console.log(temp);
}

if (command === 'backup') {
  const { BACKUP_LABEL_RE, backupDir, runBackup } = await import('./lib/backup.js');
  const label = arg ?? 'manual';
  if (!BACKUP_LABEL_RE.test(label) || label === 'auto' || label === 'before-restore') {
    console.error(`Unknown label ${label}: manual, before-update-v<x-y-z> or before-rollback`);
    process.exit(2);
  }
  const f = await runBackup(db, label as 'manual');
  console.log(`Backup ${backupDir()}/${f.name} (${Math.round(f.size / 1024)} KB)`);
  // The name alone, last: the server tool (eshop) reads it.
  console.log(f.name);
}

if (command === 'offsite-sync') {
  const { syncOffsite } = await import('./lib/offsite.js');
  try {
    const r = await syncOffsite();
    console.log(r.uploaded.length ? `Uploaded: ${r.uploaded.join(', ')}` : 'Nothing new to upload.');
  } catch (e) {
    console.error((e as Error).message);
    await closeDb();
    process.exit(1);
  }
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

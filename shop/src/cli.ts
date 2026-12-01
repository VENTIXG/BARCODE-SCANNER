/**
 * npm run create-admin -w shop -- <email>   (password asked on the terminal, or SHOP_ADMIN_PASSWORD)
 * npm run create-admin -w shop -- key       (prints a new warehouse key id and secret for WAREHOUSE_KEYS)
 */
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import bcrypt from 'bcryptjs';

const [command, arg] = process.argv.slice(2);
if (command === 'create-admin' && arg === 'key') {
  const id = `wh-${crypto.randomBytes(4).toString('hex')}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  console.log(`Shop:      WAREHOUSE_KEYS=${id}:${secret}`);
  console.log(`Warehouse: SHOP_SYNC_KEY_ID=${id}  SHOP_SYNC_SECRET=${secret}`);
  process.exit(0);
}
if (command !== 'create-admin' || !arg) {
  console.error('Usage: create-admin <email> | create-admin key');
  process.exit(2);
}
const { initDb, closeDb } = await import('./db/index.js');
const db = await initDb();
let password = process.env.SHOP_ADMIN_PASSWORD ?? '';
if (!password) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question('Password (at least 10 characters, letters and digits): ');
  rl.close();
}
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
await closeDb();

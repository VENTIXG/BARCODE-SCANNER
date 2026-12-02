/**
 * Backups of the shop's database.
 *
 * - Automatic: once a day (checked every 30 minutes while the shop runs), into SHOP_BACKUP_DIR
 *   (default SHOP_DATA_DIR/backups; /data/backups in the Docker image). The newest
 *   SHOP_BACKUP_KEEP (default 14) are kept.
 * - Manual: "Back up now" in the admin (Settings → Backups), where backups are also downloaded.
 * - Restore: on the server only (node shop/dist/cli.js restore <file>). The current data is
 *   backed up first, then replaced in one transaction (all or nothing), and everyone is signed
 *   out. A stolen admin session can download a backup but can never replace the shop's data.
 *
 * A backup is a gzip-compressed text file with one JSON row per line, read from one consistent
 * snapshot while the shop keeps working, and read back line by line: its size is not limited by
 * memory. It restores on any PostgreSQL (a server or the built-in one) running the same or a
 * newer version of the shop; columns added since then get their defaults.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import type { Sql } from '../db/sql.js';
import { latestSchemaVersion } from '../db/migrations.js';
import { badRequest } from './errors.js';

export const BACKUP_FILE_RE = /^eshop_\d{4}-\d{2}-\d{2}_\d{6}_(?:auto|manual|before-restore|before-rollback|before-update-v\d{1,4}-\d{1,4}-\d{1,4})\.jsonl\.gz$/;
/** auto, manual, before-restore; before-update-v1-7-0 and before-rollback come from the server tool (eshop). */
export type BackupLabel = 'auto' | 'manual' | 'before-restore' | 'before-rollback' | `before-update-v${number}-${number}-${number}`;
export const BACKUP_LABEL_RE = /^(?:auto|manual|before-restore|before-rollback|before-update-v\d{1,4}-\d{1,4}-\d{1,4})$/;

/** Called after every backup (lib/offsite.ts uploads it). */
const listeners = new Set<(file: BackupFile, dir: string) => void>();
export function onBackup(fn: (file: BackupFile, dir: string) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const MAGIC = '#eshop-backup ';
const DAY_MS = 24 * 3600 * 1000;

export const appVersion: string = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? '';
  } catch {
    return '';
  }
})();

/** The folder backups go to; '' when none is set (no automatic backups). */
export function backupDir(): string {
  const own = (process.env.SHOP_BACKUP_DIR ?? '').trim();
  if (own) return path.resolve(own);
  const data = (process.env.SHOP_DATA_DIR ?? '').trim();
  return data ? path.resolve(data, 'backups') : '';
}

export const backupKeep = () => Math.min(365, Math.max(1, Number(process.env.SHOP_BACKUP_KEEP) || 14));

export interface BackupFile {
  name: string;
  size: number;
  createdAt: string;
}

export function listBackups(dir = backupDir()): BackupFile[] {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => BACKUP_FILE_RE.test(f))
    .map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString() };
    })
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** The full path of a listed backup, or null (never a path outside the folder). */
export function backupPath(name: string): string | null {
  const dir = backupDir();
  if (!dir || !BACKUP_FILE_RE.test(name)) return null;
  const file = path.join(dir, name);
  return fs.existsSync(file) ? file : null;
}

const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
};

// ---- The tables, in an order that respects their links -----------------------------------------

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

interface TableInfo {
  name: string;
  /** Writable columns (generated ones, such as products.search_text, are computed). */
  columns: string[];
  primaryKey: string[];
  /** Columns that point at another row of the same table (categories.parent_id). */
  selfRefs: string[];
  identity: boolean;
  binary: boolean;
}

/** Every table but schema_migrations, each after the tables it points at. */
async function tablesInOrder(t: Sql): Promise<TableInfo[]> {
  const cols = await t.all<{ table: string; column: string; generated: string; identity: string; type: string }>(
    `SELECT c.table_name AS "table", c.column_name AS "column", c.is_generated AS generated, c.is_identity AS identity, c.data_type AS type
       FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
      WHERE c.table_schema = current_schema() AND tb.table_type = 'BASE TABLE' AND c.table_name <> 'schema_migrations'
      ORDER BY c.table_name, c.ordinal_position`,
  );
  const keys = await t.all<{ table: string; columns: string }>(
    `SELECT cl.relname AS "table", string_agg(a.attname, ',' ORDER BY array_position(i.indkey::int2[], a.attnum)) AS columns
       FROM pg_index i JOIN pg_class cl ON cl.oid = i.indrelid
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey::int2[])
      WHERE i.indisprimary AND cl.relnamespace = current_schema()::regnamespace
      GROUP BY cl.relname`,
  );
  const links = await t.all<{ table: string; ref: string; columns: string }>(
    `SELECT a.relname AS "table", b.relname AS ref,
            (SELECT string_agg(attname, ',') FROM pg_attribute WHERE attrelid = c.conrelid AND attnum = ANY(c.conkey)) AS columns
       FROM pg_constraint c JOIN pg_class a ON a.oid = c.conrelid JOIN pg_class b ON b.oid = c.confrelid
      WHERE c.contype = 'f' AND c.connamespace = current_schema()::regnamespace`,
  );
  const info = new Map<string, TableInfo>();
  for (const c of cols) {
    const ti = info.get(c.table) ?? { name: c.table, columns: [], primaryKey: [], selfRefs: [], identity: false, binary: false };
    if (c.generated === 'NEVER') ti.columns.push(c.column);
    if (c.identity === 'YES') ti.identity = true;
    if (c.type === 'bytea') ti.binary = true;
    info.set(c.table, ti);
  }
  for (const k of keys) {
    const ti = info.get(k.table);
    if (ti) ti.primaryKey = k.columns.split(',');
  }
  const needs = new Map<string, Set<string>>([...info.keys()].map((n) => [n, new Set<string>()]));
  for (const l of links) {
    if (!info.has(l.table)) continue;
    if (l.table === l.ref) info.get(l.table)!.selfRefs.push(...l.columns.split(','));
    else if (info.has(l.ref)) needs.get(l.table)!.add(l.ref);
  }
  const ordered: TableInfo[] = [];
  const left = new Set([...info.keys()].sort());
  while (left.size) {
    const ready = [...left].filter((n) => [...needs.get(n)!].every((r) => !left.has(r)));
    if (!ready.length) throw new Error(`Tables that point at each other: ${[...left].join(', ')}`);
    for (const n of ready) {
      ordered.push(info.get(n)!);
      left.delete(n);
    }
  }
  return ordered;
}

// ---- Writing ----------------------------------------------------------------------------------

/** Writes a backup of the database to `file` (atomically: never a half-written file). */
export async function writeBackup(db: Sql, file: string): Promise<{ size: number; rows: number }> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  const gz = zlib.createGzip({ level: 6 });
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  gz.pipe(out);
  const write = async (line: string) => {
    if (!gz.write(`${line}\n`)) await once(gz, 'drain');
  };
  let total = 0;
  try {
    await db.snapshot(async (t) => {
      const schema = (await t.value<number>('SELECT MAX(version) FROM schema_migrations')) ?? 0;
      await write(MAGIC + JSON.stringify({ formatVersion: 1, schema, appVersion, createdAt: new Date().toISOString() }));
      const rows: Record<string, number> = {};
      for (const table of await tablesInOrder(t)) {
        await write(`#table ${JSON.stringify({ name: table.name, columns: table.columns })}`);
        const order = (table.primaryKey.length ? table.primaryKey : table.columns.slice(0, 1)).map(q).join(', ');
        await t.exec(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT to_jsonb(x)::text AS row FROM ${q(table.name)} x ORDER BY ${order}`);
        let n = 0;
        for (;;) {
          const batch = await t.column<string>(`FETCH ${table.binary ? 20 : 500} FROM backup_rows`);
          if (!batch.length) break;
          for (const r of batch) await write(r);
          n += batch.length;
        }
        await t.exec('CLOSE backup_rows');
        rows[table.name] = n;
        total += n;
      }
      const seqs = await t.all<{ name: string; value: number | null }>(
        'SELECT sequencename AS name, last_value AS value FROM pg_sequences WHERE schemaname = current_schema()',
      );
      await write(`#sequences ${JSON.stringify(Object.fromEntries(seqs.map((s) => [s.name, s.value])))}`);
      await write(`#end ${JSON.stringify({ rows })}`);
    });
    gz.end();
    await finished(out);
    fs.renameSync(tmp, file);
  } catch (e) {
    gz.destroy();
    out.destroy();
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return { size: fs.statSync(file).size, rows: total };
}

let running: Promise<BackupFile> | null = null;

/** A backup into the backup folder, then the oldest beyond SHOP_BACKUP_KEEP are removed. */
export function runBackup(db: Sql, label: BackupLabel, dir = backupDir()): Promise<BackupFile> {
  if (!dir) return Promise.reject(badRequest('No backup folder is set (SHOP_BACKUP_DIR)', 'NO_BACKUP_DIR'));
  // Never two at the same time (the daily one and "Back up now").
  if (running) return running;
  running = (async () => {
    if (!BACKUP_LABEL_RE.test(label)) throw badRequest('Unknown backup label');
    let name = `eshop_${stamp()}_${label}.jsonl.gz`;
    if (fs.existsSync(path.join(dir, name))) name = `eshop_${stamp(new Date(Date.now() + 1000))}_${label}.jsonl.gz`;
    const { size } = await writeBackup(db, path.join(dir, name));
    for (const old of listBackups(dir).slice(backupKeep())) fs.rmSync(path.join(dir, old.name), { force: true });
    const made = { name, size, createdAt: new Date().toISOString() };
    for (const fn of listeners) {
      try {
        fn(made, dir);
      } catch {
        /* a listener's problem is its own */
      }
    }
    return made;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** True when the newest backup is a day old, or there is none. */
export function backupDue(dir = backupDir()): boolean {
  if (!dir) return false;
  const newest = listBackups(dir).find((b) => !b.name.endsWith('_before-restore.jsonl.gz'));
  return !newest || Date.now() - Date.parse(newest.createdAt) >= DAY_MS;
}

// ---- Reading and restoring ----------------------------------------------------------------------

export interface BackupSummary {
  schema: number;
  appVersion: string;
  createdAt: string;
  rows: Record<string, number>;
}

export class InvalidBackupError extends Error {}

type Line = { kind: 'header'; value: Omit<BackupSummary, 'rows'> } | { kind: 'table'; name: string; columns: string[] } | { kind: 'row'; json: string } | { kind: 'sequences'; value: Record<string, number | null> } | { kind: 'end'; rows: Record<string, number> };

async function* readLines(file: string): AsyncGenerator<Line> {
  const raw = fs.createReadStream(file);
  const input = zlib.createGunzip();
  raw.on('error', (e) => input.destroy(e));
  raw.pipe(input);
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let first = true;
  try {
    for await (const line of lines) {
      if (first) {
        first = false;
        if (!line.startsWith(MAGIC)) throw new InvalidBackupError('This file is not an e-shop backup');
        const h = JSON.parse(line.slice(MAGIC.length));
        if (h.formatVersion !== 1 || typeof h.schema !== 'number') throw new InvalidBackupError('Unknown backup format');
        yield { kind: 'header', value: { schema: h.schema, appVersion: String(h.appVersion ?? ''), createdAt: String(h.createdAt ?? '') } };
      } else if (line.startsWith('{')) yield { kind: 'row', json: line };
      else if (line.startsWith('#table ')) {
        const t = JSON.parse(line.slice(7));
        yield { kind: 'table', name: String(t.name), columns: (t.columns as unknown[]).map(String) };
      } else if (line.startsWith('#sequences ')) yield { kind: 'sequences', value: JSON.parse(line.slice(11)) };
      else if (line.startsWith('#end ')) yield { kind: 'end', rows: JSON.parse(line.slice(5)).rows };
      else if (line) throw new InvalidBackupError('Damaged backup (unexpected line)');
    }
  } catch (e) {
    if (e instanceof InvalidBackupError) throw e;
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (code === 'ENOENT' || code === 'EACCES' || code === 'EISDIR') throw new InvalidBackupError(`The file cannot be read (${code})`);
    // gzip errors (cut short, or not compressed at all), JSON errors: the file is damaged.
    throw new InvalidBackupError(first ? 'This file is not an e-shop backup' : 'The backup file is damaged or incomplete');
  } finally {
    lines.close();
    input.destroy();
    raw.destroy();
  }
}

/** Reads the whole file and checks it is complete, without changing anything. */
export async function inspectBackup(file: string): Promise<BackupSummary> {
  let header: Omit<BackupSummary, 'rows'> | null = null;
  const counted: Record<string, number> = {};
  let table = '';
  let end: Record<string, number> | null = null;
  for await (const l of readLines(file)) {
    if (l.kind === 'header') header = l.value;
    else if (l.kind === 'table') counted[(table = l.name)] = 0;
    else if (l.kind === 'row') {
      if (!table) throw new InvalidBackupError('Damaged backup (a row outside a table)');
      counted[table]++;
    } else if (l.kind === 'end') end = l.rows;
  }
  if (!header) throw new InvalidBackupError('This file is not an e-shop backup');
  if (!end) throw new InvalidBackupError('The backup file is incomplete (it was cut short)');
  for (const [name, n] of Object.entries(end))
    if (counted[name] !== n) throw new InvalidBackupError(`The backup file is damaged (table ${name}: ${counted[name] ?? 0} of ${n} rows)`);
  if (header.schema > latestSchemaVersion)
    throw new InvalidBackupError(
      `This backup was made by a newer version of the shop (schema ${header.schema}; this version knows up to ${latestSchemaVersion}). Update the shop first.`,
    );
  return { ...header, rows: end };
}

/**
 * Replaces all data with the backup's, in one transaction (any error: nothing changes), and
 * signs everyone out (staff and customers).
 */
export async function loadBackup(db: Sql, file: string): Promise<BackupSummary> {
  const summary = await inspectBackup(file);
  await db.tx(async (t) => {
    const bound = {
      users: ((await t.value<number>('SELECT MAX(token_version) FROM users')) ?? 0) + 1,
      customers: ((await t.value<number>('SELECT MAX(token_version) FROM customers')) ?? 0) + 1,
    };
    const tables = await tablesInOrder(t);
    const byName = new Map(tables.map((x) => [x.name, x]));
    await t.exec(`TRUNCATE ${tables.map((x) => q(x.name)).join(', ')} RESTART IDENTITY CASCADE`);

    let current: { info: TableInfo; columns: string[] } | null = null;
    let batch: string[] = [];
    let bytes = 0;
    let links: Record<string, unknown>[] = [];
    const flush = async () => {
      if (!current || !batch.length || !current.columns.length) {
        batch = [];
        bytes = 0;
        return;
      }
      const { info, columns } = current;
      const select = columns.map((c) => (info.selfRefs.includes(c) ? 'NULL' : q(c))).join(', ');
      await t.run(
        `INSERT INTO ${q(info.name)} (${columns.map(q).join(', ')})${info.identity ? ' OVERRIDING SYSTEM VALUE' : ''}
         SELECT ${select} FROM jsonb_populate_recordset(NULL::${q(info.name)}, ?::jsonb)`,
        `[${batch.join(',')}]`,
      );
      batch = [];
      bytes = 0;
    };
    // Rows pointing at rows of their own table are linked once the whole table is in.
    const link = async () => {
      if (!current || !links.length) return;
      const { info } = current;
      const key = info.primaryKey;
      for (let i = 0; i < links.length; i += 1000)
        for (const c of info.selfRefs)
          await t.run(
            `UPDATE ${q(info.name)} SET ${q(c)} = v.${q(c)} FROM jsonb_populate_recordset(NULL::${q(info.name)}, ?::jsonb) v
              WHERE ${key.map((k) => `${q(info.name)}.${q(k)} = v.${q(k)}`).join(' AND ')} AND v.${q(c)} IS NOT NULL`,
            JSON.stringify(links.slice(i, i + 1000)),
          );
      links = [];
    };
    for await (const l of readLines(file)) {
      if (l.kind === 'table') {
        await flush();
        await link();
        const info = byName.get(l.name);
        // A table this version no longer has: its rows are skipped. Columns it no longer has: ignored.
        current = info ? { info, columns: l.columns.filter((c) => info.columns.includes(c)) } : null;
      } else if (l.kind === 'row' && current) {
        batch.push(l.json);
        bytes += l.json.length;
        if (current.info.selfRefs.length) {
          const row = JSON.parse(l.json) as Record<string, unknown>;
          if (current.info.selfRefs.some((c) => row[c] != null))
            links.push(Object.fromEntries([...current.info.primaryKey, ...current.info.selfRefs].map((c) => [c, row[c]])));
        }
        if (batch.length >= 1000 || bytes > 4_000_000) await flush();
      } else if (l.kind === 'sequences') {
        await flush();
        await link();
        current = null;
        for (const [name, value] of Object.entries(l.value)) {
          if (!(await t.value('SELECT 1 FROM pg_sequences WHERE schemaname = current_schema() AND sequencename = ?', name))) continue;
          if (value == null) await t.exec(`ALTER SEQUENCE ${q(name)} RESTART`);
          else await t.run('SELECT setval(?::regclass, ?, true)', q(name), value);
        }
      }
    }
    await flush();
    await link();
    // Identity counters never below the highest id loaded.
    for (const x of tables.filter((x) => x.identity && x.primaryKey.length === 1)) {
      const seq = await t.value<string>('SELECT pg_get_serial_sequence(?, ?)', q(x.name), x.primaryKey[0]);
      const max = await t.value<number>(`SELECT MAX(${q(x.primaryKey[0])}) FROM ${q(x.name)}`);
      if (!seq || max == null) continue;
      // seq comes quoted from PostgreSQL itself.
      const s = (await t.get<{ last_value: number; is_called: boolean }>(`SELECT last_value, is_called FROM ${seq}`))!;
      if (max >= (s.is_called ? s.last_value + 1 : s.last_value)) await t.run('SELECT setval(?::regclass, ?, true)', seq, max);
    }
    // No session from before the restore stays valid.
    await t.run('UPDATE users SET token_version = token_version + ?', bound.users);
    await t.run('UPDATE customers SET token_version = token_version + ?', bound.customers);
  });
  return summary;
}

/** Restore from a file, after backing up the current data ("before-restore"). */
export async function restoreFrom(db: Sql, file: string): Promise<{ summary: BackupSummary; safetyBackup: string }> {
  const summary = await inspectBackup(file);
  const dir = backupDir() || path.dirname(path.resolve(file));
  const safety = await runBackup(db, 'before-restore', dir);
  await loadBackup(db, file);
  return { summary, safetyBackup: path.join(dir, safety.name) };
}

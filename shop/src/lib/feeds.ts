/**
 * Automatic feeds (XML or CSV at a URL), on a schedule. Each run: download (SSRF-protected,
 * size and time limits, optional authentication header), skip if unchanged, read, preview and
 * apply like a file import (shop fields only; products unknown to the warehouse are staged).
 *
 * Safety: an empty, malformed or unreadable feed changes nothing. A "snapshot" feed (the full
 * list) unpublishes its own products that disappeared (never deletes; stock is the
 * warehouse's), and only up to snapshotMaxArchivePercent of them; more waits for a person.
 */
import crypto from 'node:crypto';
import { getDb } from '../db/index.js';
import { apply, parseFile, plan, saveIssues, summarize, type ImportOptions, type Mapping } from './contentImport.js';
import { notify } from './email.js';
import { fetchSafe } from './fetchSafe.js';
import { getSettings } from './settings.js';

export interface FeedRow {
  id: number;
  name: string;
  url: string;
  format: 'xml' | 'csv';
  item_path: string | null;
  mapping: Mapping;
  mode: 'incremental' | 'snapshot';
  interval_minutes: number;
  options: ImportOptions & { maxMegabytes?: number };
  auth_header: string | null;
  auth_value: string | null;
  last_hash: string | null;
  consecutive_failures: number;
}

export async function runFeed(feedId: number, force = false) {
  const db = getDb();
  const f = await db.get<FeedRow>('SELECT * FROM feeds WHERE id = ?', feedId);
  if (!f) throw new Error('Feed not found');
  const runId = (await db.value<number>("INSERT INTO feed_runs (feed_id, status) VALUES (?, 'running') RETURNING id", feedId))!;
  const started = new Date();
  const finish = async (status: string, fields: Record<string, number | string | null> = {}, error: string | null = null) => {
    await db.run(
      'UPDATE feed_runs SET status = ?, finished_at = now(), items = ?, updated = ?, staged = ?, unpublished = ?, message = ?, job_id = ? WHERE id = ?',
      status, fields.items ?? null, fields.updated ?? null, fields.staged ?? null, fields.unpublished ?? null, error ?? (fields.message as string) ?? null, fields.job ?? null, runId,
    );
    const failed = status === 'failed';
    await db.run(
      `UPDATE feeds SET last_run_at = now(), last_status = ?, last_error = ?, next_run_at = now() + make_interval(mins => interval_minutes),
              consecutive_failures = CASE WHEN ? THEN consecutive_failures + 1 ELSE 0 END, last_hash = COALESCE(?, last_hash) WHERE id = ?`,
      status, failed ? error : null, failed, (fields.hash as string) ?? null, feedId,
    );
    if (failed && (f.consecutive_failures === 0 || (f.consecutive_failures + 1) % 5 === 0))
      await notify(db, 'FEED_FAILED', `Feed "${f.name}" failed: ${error}`, 'feed', feedId);
    return { status, ...fields, error };
  };
  try {
    const headers = f.auth_header && f.auth_value ? { [f.auth_header]: f.auth_value } : undefined;
    const got = await fetchSafe(f.url, { maxBytes: (f.options.maxMegabytes ?? 50) * 1024 * 1024, timeoutMs: 60_000, headers });
    const hash = crypto.createHash('sha256').update(got.body).digest('hex');
    if (!force && hash === f.last_hash) return finish('unchanged', { message: 'No change since the last run' });
    const parsed = parseFile(got.body, `feed.${f.format}`, f.item_path);
    if (!parsed.rows.length) return finish('failed', {}, 'The feed has no products: nothing was changed');
    const result = await db.tx(async (t) => {
      const jobId = (await t.value<number>(
        "INSERT INTO import_jobs (kind, source, format, feed_id, status, item_path, mapping, options) VALUES ('feed', ?, ?, ?, 'done', ?, ?::jsonb, ?::jsonb) RETURNING id",
        f.name, parsed.format, feedId, parsed.itemPath ?? null, JSON.stringify(f.mapping), JSON.stringify(f.options),
      ))!;
      const planned = await plan(t, parsed, f.mapping, f.options);
      const applied = await apply(t, planned, f.options, jobId, `feed: ${f.name}`, null);
      await saveIssues(t, jobId, planned);
      for (const id of applied.touched)
        await t.run('INSERT INTO product_sources (feed_id, product_id, last_seen_at) VALUES (?, ?, now()) ON CONFLICT (feed_id, product_id) DO UPDATE SET last_seen_at = now()', feedId, id);
      let unpublished = 0;
      let held = false;
      if (f.mode === 'snapshot') {
        const missing = await t.column<number>(
          `SELECT s.product_id FROM product_sources s JOIN products p ON p.id = s.product_id
            WHERE s.feed_id = ? AND s.last_seen_at < ? AND p.status = 'PUBLISHED'`,
          feedId,
          started.toISOString(),
        );
        const known = (await t.value<number>('SELECT COUNT(*) FROM product_sources WHERE feed_id = ?', feedId)) ?? 0;
        const allowed = Math.floor((known * (await getSettings(t)).snapshotMaxArchivePercent) / 100);
        if (missing.length > allowed) {
          held = true;
          await notify(t, 'FEED_HELD', `Feed «${f.name}»: λείπουν ${missing.length} από τα προϊόντα του (όριο ${allowed}). Δεν αποσύρθηκε κανένα· ελέγξτε το feed.`, 'feed', feedId);
        } else {
          for (const id of missing) await t.run("UPDATE products SET status = 'DRAFT', updated_at = now() WHERE id = ? AND status = 'PUBLISHED'", id);
          unpublished = missing.length;
        }
      }
      const summary = { ...summarize(planned), updated: applied.updated, staged: applied.staged, unpublished, held };
      await t.run('UPDATE import_jobs SET summary = ?::jsonb, finished_at = now() WHERE id = ?', JSON.stringify(summary), jobId);
      return { jobId, summary, held };
    });
    return finish(result.held ? 'held' : 'ok', {
      items: parsed.rows.length,
      updated: result.summary.updated,
      staged: result.summary.staged,
      unpublished: result.summary.unpublished,
      job: result.jobId,
      hash,
    });
  } catch (e) {
    return finish('failed', {}, (e as Error).message.slice(0, 500));
  }
}

/** Feeds whose time has come (enabled, not paused), one after the other. */
export async function runDueFeeds() {
  const ids = await getDb().column<number>('SELECT id FROM feeds WHERE enabled AND NOT paused AND (next_run_at IS NULL OR next_run_at <= now()) ORDER BY id');
  const out = [];
  for (const id of ids) out.push(await runFeed(id));
  return out;
}

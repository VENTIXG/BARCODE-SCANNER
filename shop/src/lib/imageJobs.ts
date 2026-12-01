/** Downloads the images imports asked for (background, a few at a time, SSRF-protected). */
import { getDb } from '../db/index.js';
import { fetchSafe } from './fetchSafe.js';
import { sniffImage } from './images.js';

export async function processImageJobs(limit = 10) {
  const db = getDb();
  const jobs = await db.all<{ id: number; product_id: number; url: string; sort: number; title: string }>(
    `SELECT j.id, j.product_id, j.url, j.sort, COALESCE(p.title, p.wh_name) AS title FROM image_jobs j JOIN products p ON p.id = j.product_id
      WHERE j.status = 'pending' AND j.attempts < 3 ORDER BY j.id LIMIT ?`,
    limit,
  );
  let done = 0;
  for (const j of jobs) {
    try {
      const r = await fetchSafe(j.url, { maxBytes: 8 * 1024 * 1024, timeoutMs: 15_000 });
      const type = sniffImage(r.body);
      if (!type) throw new Error('Not a JPEG, PNG, WebP or GIF image');
      await db.tx(async (t) => {
        const first = !(await t.value('SELECT 1 FROM product_images WHERE product_id = ?', j.product_id));
        await t.run(
          `INSERT INTO product_images (product_id, sort, is_main, alt, content_type, bytes, data, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (product_id, source_url) WHERE source_url IS NOT NULL DO NOTHING`,
          j.product_id, j.sort, first, j.title, type, r.body.length, r.body, j.url,
        );
        await t.run("UPDATE image_jobs SET status = 'done', done_at = now(), attempts = attempts + 1 WHERE id = ?", j.id);
      });
      done++;
    } catch (e) {
      await db.run(
        "UPDATE image_jobs SET attempts = attempts + 1, error = ?, status = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'pending' END WHERE id = ?",
        (e as Error).message.slice(0, 300),
        j.id,
      );
    }
  }
  return { tried: jobs.length, done };
}

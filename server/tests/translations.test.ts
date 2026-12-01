/**
 * The warehouse app is used in Greek: every text of the screens (t('...')) and every message the
 * server sends back for the screens to show (HttpError, badRequest, ...) has a Greek translation
 * in client/src/lib/el.ts. Messages built at run time (with values) are not checked here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
// Loaded by path: the client is another package (outside this one's TypeScript project).
let el: Record<string, string> = {};
beforeAll(async () => {
  el = ((await import(path.join(root, 'client/src/lib/el.ts'))) as { el: Record<string, string> }).el;
});
function files(dir: string, ext: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p, ext) : ext.test(e.name) ? [p] : [];
  });
}
const unescape = (s: string) => s.replace(/\\(.)/g, '$1');

/** Literal first arguments of the given calls, with the file each was first seen in. */
function literals(paths: string[], call: string): Map<string, string> {
  const re = new RegExp(`\\b(?:${call})\\(\\s*(?:'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"|\`([^\`$\\\\]*)\`)`, 'g');
  const out = new Map<string, string>();
  for (const f of paths)
    for (const m of fs.readFileSync(f, 'utf8').matchAll(re)) {
      const key = unescape(m[1] ?? m[2] ?? m[3]);
      if (!out.has(key)) out.set(key, path.relative(root, f));
    }
  return out;
}

const missing = (used: Map<string, string>) => [...used].filter(([k]) => !(k in el)).map(([k, f]) => `${f}: ${k}`);

describe('Greek translations', () => {
  it('every text of the screens has one', () => {
    const used = literals(files(path.join(root, 'client/src'), /\.tsx?$/), 't|translate');
    expect(used.size).toBeGreaterThan(500);
    expect(missing(used)).toEqual([]);
  });

  it('every message of the server for the screens has one', () => {
    const src = ['routes', 'middleware', 'lib'].flatMap((d) => files(path.join(root, 'server/src', d), /\.ts$/));
    const used = literals(src, 'new HttpError\\(\\s*\\d+\\s*,|badRequest|conflict|notFound|forbidden|unauthorized');
    expect(used.size).toBeGreaterThan(50);
    expect(missing(used)).toEqual([]);
  });

  it('no translation is empty or keeps a placeholder the English text does not have', () => {
    const bad = Object.entries(el).filter(([en, gr]) => {
      if (!gr.trim()) return true;
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
      return names(en) !== names(gr);
    });
    expect(bad).toEqual([]);
  });
});

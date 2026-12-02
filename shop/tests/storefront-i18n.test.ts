/**
 * The storefront in English (shop-web/src/store/en.ts): every Greek text of the storefront has
 * its English, with the same placeholders ({n}, {amount}…), and nothing in the dictionary is
 * left over from texts that are gone. Greek is the key, so a changed Greek text that was not
 * translated again shows up here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const STORE = path.resolve(import.meta.dirname, '../../shop-web/src/store');
/** Shown as they are in both languages (the switch to Greek is written in Greek). */
const SAME = new Set(['ΕΛ', 'Ελληνικά']);

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) && e.name !== 'en.ts' ? [path.join(dir, e.name)] : []));
}

/** Every single-quoted text with a Greek letter in the storefront's code. */
function greekTexts() {
  const found = new Map<string, string>();
  for (const f of files(STORE)) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) {
      if (/[Ͱ-Ͽἀ-῿]/.test(m[1]) && !SAME.has(m[1])) found.set(m[1], path.relative(STORE, f));
    }
  }
  return found;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

let EN: Record<string, string> = {};
beforeAll(async () => {
  // Imported by its path: the storefront is a separate package.
  EN = (await import(pathToFileURL(path.join(STORE, 'en.ts')).href)).EN;
});

describe('the storefront in English', () => {
  it('has every Greek text of the storefront', () => {
    const missing = [...greekTexts()].filter(([g]) => !(g in EN)).map(([g, f]) => `${f}: ${g}`);
    expect(missing).toEqual([]);
  });

  it('keeps the placeholders of each text', () => {
    const wrong = Object.entries(EN).filter(([g, e]) => placeholders(g).join() !== placeholders(e).join());
    expect(wrong).toEqual([]);
  });

  it('has nothing left over from texts that are gone', () => {
    const used = greekTexts();
    expect(Object.keys(EN).filter((g) => !used.has(g))).toEqual([]);
  });

  it('is English, not Greek, and never empty', () => {
    expect(Object.entries(EN).filter(([, e]) => !e.trim() || /[Ͱ-Ͽ]/.test(e))).toEqual([]);
  });
});

/**
 * The storefront in Greek (as written in the code) or English. The Greek words are the keys:
 * t('Καλάθι') is "Καλάθι", or "Bag" in English (en.ts). Placeholders: t('Μόνο {n} διαθέσιμα', { n }).
 * The choice is kept in this browser and can be given in the address (?lang=en).
 * Product texts stay as the shop wrote them.
 */
import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { setLocale } from '../lib/format';
import { setMessageLanguage } from '../lib/errors';
import { EN } from './en';

export type Lang = 'el' | 'en';
type Vars = Record<string, string | number>;

const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')) : s);

function initial(): Lang {
  const asked = new URLSearchParams(window.location.search).get('lang');
  if (asked === 'el' || asked === 'en') {
    try {
      window.localStorage.setItem('lang', asked);
    } catch {
      /* private window: only for this visit */
    }
    return asked;
  }
  try {
    const kept = window.localStorage.getItem('lang');
    if (kept === 'el' || kept === 'en') return kept;
  } catch {
    /* no storage */
  }
  return 'el';
}

let current: Lang = 'el';
function applyLang(lang: Lang) {
  current = lang;
  setLocale(lang === 'en' ? 'en-IE' : 'el-GR');
  setMessageLanguage(lang);
  document.documentElement.lang = lang;
}
applyLang(initial());

/** Translation outside components (document titles, messages). */
export const tr = (s: string, vars?: Vars) => fill(current === 'en' ? (EN[s] ?? s) : s, vars);

interface I18n {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (s: string, vars?: Vars) => string;
}
const Ctx = createContext<I18n>({ lang: 'el', setLang: () => {}, t: fill });

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(current);
  const value = useMemo<I18n>(
    () => ({
      lang,
      setLang: (l) => {
        try {
          window.localStorage.setItem('lang', l);
        } catch {
          /* no storage */
        }
        applyLang(l);
        setLangState(l);
      },
      t: (s, vars) => fill(lang === 'en' ? (EN[s] ?? s) : s, vars),
    }),
    [lang],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useT = () => useContext(Ctx);

/** Sets the page title (in the chosen language) together with the page's content, never after it. */
export function useTitle(title: string | null | undefined) {
  useLayoutEffect(() => {
    if (title) document.title = title;
  }, [title]);
}

/**
 * The shop's colour and the light/dark choice. public/theme.js applies the choice before the
 * first paint; this keeps it in step when the settings arrive or the visitor changes it.
 */
import { useEffect, useState } from 'react';

export type Mode = 'light' | 'dark' | 'system';

declare global {
  interface Window {
    __applyTheme?: () => void;
  }
}

/** Black or white, whichever reads better on a #rrggbb colour (as the server computes it). */
export function contrastOn(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#ffffff';
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#111111';
}

/** The shop's colour, default theme and design on <html>. */
export function applyBrand(accent: string, defaultTheme: Mode, template = 'atelier') {
  const root = document.documentElement;
  root.setAttribute('data-template', template === 'boutique' ? 'boutique' : 'atelier');
  if (/^#[0-9a-f]{6}$/i.test(accent)) {
    root.style.setProperty('--brand', accent);
    root.style.setProperty('--brand-contrast', contrastOn(accent));
  }
  root.setAttribute('data-default-theme', defaultTheme);
  window.__applyTheme?.();
  const meta = document.querySelector('meta[name="theme-color"]') ?? Object.assign(document.head.appendChild(document.createElement('meta')), { name: 'theme-color' });
  meta.setAttribute('content', getComputedStyle(document.body).backgroundColor || '#f7f6f2');
}

const read = (): Mode | null => {
  try {
    const m = window.localStorage.getItem('theme');
    return m === 'light' || m === 'dark' || m === 'system' ? m : null;
  } catch {
    return null;
  }
};

/** The visitor's own choice (null: the shop's). */
export function useThemeChoice(): [Mode | null, (m: Mode) => void] {
  const [mode, setMode] = useState<Mode | null>(read);
  useEffect(() => {
    window.__applyTheme?.();
  }, [mode]);
  return [
    mode,
    (m) => {
      try {
        window.localStorage.setItem('theme', m);
      } catch {
        /* only for this visit */
      }
      setMode(m);
    },
  ];
}

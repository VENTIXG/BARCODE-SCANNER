/**
 * Favourites: the hearts on products. Kept in this browser only (a convenience for the visitor,
 * like a list on paper): no account needed, nothing sent to the shop. Shared by every tab.
 */
import { useSyncExternalStore } from 'react';
import clsx from 'clsx';
import { Heart } from 'lucide-react';
import { useT } from './i18n';

const KEY = 'wishlist';
const CHANGED = 'wishlist-change';
const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/;

function read(): string[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && SLUG.test(x)))].slice(0, 200) : [];
  } catch {
    return [];
  }
}

let current: string[] = typeof window === 'undefined' ? [] : read();

function subscribe(changed: () => void) {
  const on = () => {
    current = read();
    changed();
  };
  window.addEventListener('storage', on);
  window.addEventListener(CHANGED, on);
  return () => {
    window.removeEventListener('storage', on);
    window.removeEventListener(CHANGED, on);
  };
}

function save(next: string[]) {
  current = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private browsing: kept for this visit only */
  }
  window.dispatchEvent(new Event(CHANGED));
}

export function useWishlist() {
  const list = useSyncExternalStore(subscribe, () => current, () => current);
  return {
    list,
    has: (slug: string) => list.includes(slug),
    toggle: (slug: string) => save(list.includes(slug) ? list.filter((s) => s !== slug) : [slug, ...list]),
    remove: (slugs: string[]) => save(list.filter((s) => !slugs.includes(s))),
  };
}

/** The heart on a product: filled when it is a favourite. */
export function WishButton({ slug, title, className, size = 'md' }: { slug: string; title: string; className?: string; size?: 'md' | 'lg' }) {
  const { t } = useT();
  const w = useWishlist();
  const on = w.has(slug);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        w.toggle(slug);
      }}
      aria-pressed={on}
      aria-label={on ? t('Αφαίρεση από τα αγαπημένα: {title}', { title }) : t('Προσθήκη στα αγαπημένα: {title}', { title })}
      title={on ? t('Στα αγαπημένα') : t('Προσθήκη στα αγαπημένα')}
      className={clsx(
        'inline-flex items-center justify-center transition-[transform,color,background-color] duration-200 active:scale-90 focus-visible:outline-2 focus-visible:outline-accent',
        size === 'lg' ? 'size-12 border border-line-strong rounded-[var(--radius-btn)] hover:border-fg' : 'size-9 rounded-full bg-bg/85 backdrop-blur hover:bg-bg',
        on ? 'text-sale' : 'text-fg',
        className,
      )}
    >
      <Heart key={String(on)} className={clsx(size === 'lg' ? 'size-5' : 'size-[17px]', on && 'animate-pop')} strokeWidth={1.7} fill={on ? 'currentColor' : 'none'} aria-hidden />
    </button>
  );
}

/**
 * The storefront's building blocks: buttons, pictures that fade in, prices, drawers that slide
 * in, sections that rise into view, the running band of text, the quantity stepper.
 */
import { forwardRef, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { ImageOff, Loader2, Minus, Plus, X } from 'lucide-react';
import { money, percentOff } from '../lib/format';
import { sized, srcSet } from '../lib/images';
import { useT } from './i18n';

// ---- Buttons ------------------------------------------------------------------------------------

type Look = 'ink' | 'accent' | 'outline' | 'ghost' | 'light' | 'glass';
const looks: Record<Look, string> = {
  /** The main button: dark, or the shop's colour in the boutique design (index.css). */
  ink: 'bg-[var(--ink)] text-[var(--on-ink)] hover:bg-[var(--ink-hover)] shadow-[0_1px_0_0_rgb(255_255_255/0.08)_inset]',
  accent: 'bg-accent text-on-accent hover:bg-accent-hover',
  outline: 'border border-line-strong bg-transparent text-fg hover:border-fg',
  ghost: 'text-fg-2 hover:bg-surface-2 hover:text-fg',
  light: 'bg-white text-[#15130f] hover:bg-white/90',
  /** On a picture: white words and a thin white line. */
  glass: 'border border-white/40 bg-transparent text-white hover:border-white hover:bg-white/10',
};
const sizes = { sm: 'h-9 px-4 text-[13px]', md: 'h-11 px-5 text-sm', lg: 'h-12 px-7 text-[15px]', xl: 'h-14 px-8 text-base' };

export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  look?: Look;
  size?: keyof typeof sizes;
  loading?: boolean;
  icon?: ReactNode;
}
export const Btn = forwardRef<HTMLButtonElement, BtnProps>(function Btn({ look = 'ink', size = 'md', loading, icon, className, children, disabled, type = 'button', ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={clsx(
        'relative inline-flex shrink-0 items-center justify-center gap-2 rounded-[var(--radius-btn)] font-medium tracking-[var(--btn-track)] [text-transform:var(--btn-case)] whitespace-nowrap select-none',
        'transition-[background-color,border-color,color,transform,box-shadow] duration-200 active:scale-[0.98]',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45',
        looks[look],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

/** A link that looks like a button (classes only, for <Link>). */
export const btnClass = (look: Look = 'ink', size: keyof typeof sizes = 'md', extra = '') =>
  clsx(
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-[var(--radius-btn)] font-medium tracking-[var(--btn-track)] [text-transform:var(--btn-case)] whitespace-nowrap transition-[background-color,border-color,color,transform] duration-200 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
    looks[look],
    sizes[size],
    extra,
  );

export function IconBtn({ label, children, className, light, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; light?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={clsx(
        'relative inline-flex size-10 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-accent',
        light ? 'text-white hover:bg-white/12' : 'text-fg hover:bg-fg/6',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

// ---- Pictures -------------------------------------------------------------------------------------

/** A product picture in the right size, fading in when it arrives. */
export function Img({ src, alt, sizes: sz, className, eager, width = 640 }: { src: string | null | undefined; alt: string; sizes: string; className?: string; eager?: boolean; width?: number }) {
  const [loaded, setLoaded] = useState(false);
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    setLoaded(false);
    if (ref.current?.complete) setLoaded(true);
  }, [src]);
  if (!src) {
    return (
      <div className={clsx('flex items-center justify-center bg-surface-2 text-muted', className)}>
        <ImageOff className="size-7 opacity-60" aria-hidden />
      </div>
    );
  }
  return (
    <img
      ref={ref}
      src={sized(src, width)}
      srcSet={srcSet(src)}
      sizes={sz}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onLoad={() => setLoaded(true)}
      className={clsx('transition-opacity duration-700 ease-out', loaded ? 'opacity-100' : 'opacity-0', className)}
    />
  );
}

// ---- Prices ---------------------------------------------------------------------------------------

export function Price({ price, sale, className, big }: { price: string; sale: string | null; className?: string; big?: boolean }) {
  const { t } = useT();
  const off = percentOff(price, sale);
  if (!sale || off === null)
    return <span className={clsx('font-medium tabular', className)}>{money(price)}</span>;
  return (
    <span className={clsx('inline-flex flex-wrap items-baseline gap-x-2 tabular', className)}>
      <span className="font-semibold text-sale">{money(sale)}</span>
      <s className={clsx('text-muted', big ? 'text-base' : 'text-[0.85em]')} aria-label={t('Αρχική τιμή {price}', { price: money(price) })}>
        {money(price)}
      </s>
      {big && <span className="rounded-full bg-sale/10 px-2 py-0.5 text-xs font-semibold text-sale">−{off}%</span>}
    </span>
  );
}

// ---- Drawers --------------------------------------------------------------------------------------

/** Kept in the page a little after closing, so it can slide out. */
function usePresence(open: boolean, ms = 320) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      const f = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(f);
    }
    setShown(false);
    const t = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(t);
  }, [open, ms]);
  return { mounted, shown };
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A panel over the page (right: the cart; left: the menu; top: the search). Escape and the
 * backdrop close it; the keyboard stays inside while it is open; focus returns where it was.
 */
export function Drawer({
  open,
  onClose,
  title,
  side = 'right',
  children,
  footer,
  className,
  hideTitle,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  side?: 'right' | 'left' | 'top';
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  hideTitle?: boolean;
}) {
  const { t } = useT();
  const { mounted, shown } = usePresence(open);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // The latest onClose, without re-running the effect below (which moves the focus) when it changes.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Once the panel is in the page: focus inside it, keep the keyboard there, give focus back after.
  useEffect(() => {
    if (!open || !mounted) return;
    const before = document.activeElement as HTMLElement | null;
    const f = requestAnimationFrame(() => {
      const first = panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE);
      first?.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === 'Tab' && panel.current) {
        const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const [first, last] = [items[0], items[items.length - 1]];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(f);
      window.removeEventListener('keydown', onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [open, mounted]);
  if (!mounted) return null;
  const from = side === 'right' ? 'translate-x-full' : side === 'left' ? '-translate-x-full' : '-translate-y-full';
  return createPortal(
    <div className="fixed inset-0 z-[60]">
      <div
        className={clsx('absolute inset-0 bg-[#0b0a08]/45 backdrop-blur-[3px] transition-opacity duration-300', shown ? 'opacity-100' : 'opacity-0')}
        onMouseDown={onClose}
        aria-hidden
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={clsx(
          'absolute flex flex-col bg-bg shadow-[0_0_60px_-10px_rgb(0_0_0/0.35)] transition-transform duration-[420ms] ease-[var(--ease-out-expo)]',
          side === 'right' && 'inset-y-0 right-0 w-full max-w-[440px]',
          side === 'left' && 'inset-y-0 left-0 w-full max-w-[400px]',
          side === 'top' && 'inset-x-0 top-0 max-h-[100dvh]',
          shown ? 'translate-x-0 translate-y-0' : from,
          className,
        )}
      >
        <header className={clsx('flex items-center justify-between gap-3 px-5 pt-4 pb-3', hideTitle && 'sr-only')}>
          <h2 id={titleId} className="font-display text-2xl leading-none tracking-[-0.01em]">
            {title}
          </h2>
          <IconBtn label={t('Κλείσιμο')} onClick={onClose} className="-mr-2">
            <X className="size-5" />
          </IconBtn>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {footer && <footer className="border-t border-line bg-surface/60 px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

// ---- Motion ---------------------------------------------------------------------------------------

/** Rises into view the first time it is scrolled to. */
export function Reveal({ children, className, delay = 0, as: Tag = 'div' }: { children: ReactNode; className?: string; delay?: number; as?: 'div' | 'section' | 'li' }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setSeen(true);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <Tag
      ref={ref as never}
      style={{ transitionDelay: `${delay}ms` }}
      className={clsx('transition-[opacity,transform] duration-[900ms] ease-[var(--ease-out-expo)]', seen ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0', className)}
    >
      {children}
    </Tag>
  );
}

/** A band of words that runs sideways forever (stands still for people who asked for less motion). */
export function Marquee({ items, className, seconds = 40 }: { items: ReactNode[]; className?: string; seconds?: number }) {
  const row = (hidden: boolean) => (
    <ul className="flex shrink-0 items-center" aria-hidden={hidden || undefined}>
      {items.map((it, i) => (
        <li key={i} className="flex items-center whitespace-nowrap">
          <span className="px-6">{it}</span>
          <span className="text-[0.6em] opacity-50" aria-hidden>
            ✦
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <div className={clsx('group flex overflow-hidden', className)} style={{ ['--marquee-duration' as string]: `${seconds}s` }}>
      <div className="flex w-max animate-marquee group-hover:[animation-play-state:paused]">
        {row(false)}
        {row(true)}
        {row(true)}
        {row(true)}
      </div>
    </div>
  );
}

// ---- Small pieces ---------------------------------------------------------------------------------

export function Stepper({ value, min = 1, max, onChange, label, small }: { value: number; min?: number; max: number; onChange: (n: number) => void; label: string; small?: boolean }) {
  const { t } = useT();
  return (
    <div className={clsx('inline-flex items-center overflow-hidden rounded-[var(--radius-btn)] border border-line-strong', small ? 'h-9' : 'h-12')} role="group" aria-label={label}>
      <button type="button" className={clsx('flex h-full items-center justify-center text-fg-2 transition-colors hover:text-fg disabled:opacity-30', small ? 'w-8' : 'w-11')} disabled={value <= min} onClick={() => onChange(value - 1)} aria-label={t('Λιγότερα')}>
        <Minus className="size-3.5" />
      </button>
      <span className={clsx('text-center font-medium tabular', small ? 'w-6 text-sm' : 'w-8')} aria-live="polite">
        {value}
      </span>
      <button type="button" className={clsx('flex h-full items-center justify-center text-fg-2 transition-colors hover:text-fg disabled:opacity-30', small ? 'w-8' : 'w-11')} disabled={value >= max} onClick={() => onChange(value + 1)} aria-label={t('Περισσότερα')}>
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={clsx('text-[11px] font-semibold tracking-[0.22em] text-muted uppercase', className)}>{children}</p>;
}

/** The big serif title; the last word in italics when there are several (an editorial touch). */
export function Display({ text, className, as: Tag = 'h1', accentLast = true }: { text: string; className?: string; as?: 'h1' | 'h2'; accentLast?: boolean }) {
  const words = text.trim().split(/\s+/);
  const last = accentLast && words.length > 1 ? words.pop() : null;
  return (
    <Tag className={clsx('font-display font-light tracking-[-0.025em] text-balance', className)}>
      {words.join(' ')}
      {last && (
        <>
          {' '}
          <em className="font-normal italic">{last}</em>
        </>
      )}
    </Tag>
  );
}

export function Loading({ className }: { className?: string }) {
  const { t } = useT();
  return (
    <div className={clsx('flex items-center justify-center gap-2 py-24 text-sm text-muted', className)} role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {t('Φόρτωση…')}
    </div>
  );
}

export function Shimmer({ className }: { className?: string }) {
  return <div className={clsx('animate-shimmer rounded-[inherit] bg-[linear-gradient(90deg,var(--color-surface-2)_0%,var(--color-surface-3)_50%,var(--color-surface-2)_100%)] bg-[length:200%_100%]', className)} />;
}

export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={clsx('block', className)}>
      <span className="mb-1.5 block text-[13px] font-medium text-fg-2">{label}</span>
      {children}
      {error ? <span className="mt-1.5 block text-xs text-bad">{error}</span> : hint ? <span className="mt-1.5 block text-xs text-muted">{hint}</span> : null}
    </label>
  );
}

const inputLook = 'rounded-xl border border-line-strong bg-surface text-fg placeholder:text-muted transition-[border-color,box-shadow] focus:border-fg focus:outline-none focus:ring-4 focus:ring-fg/8 disabled:opacity-60';
/** The size defaults, each left out when `extra` gives its own (h-11 with h-12 would clash). */
const INPUT_DEFAULTS: [RegExp, string][] = [
  [/(^|\s)h-/, 'h-12'],
  [/(^|\s)w-/, 'w-full'],
  [/(^|\s)(px|pl)-/, 'pl-4'],
  [/(^|\s)(px|pr)-/, 'pr-4'],
  [/(^|\s)text-(xs|sm|base|lg|\[)/, 'text-[15px]'],
];
/** The storefront's text field: inputClass alone, or input('h-11 pl-10') for another size. */
export const input = (extra = '') => clsx(inputLook, INPUT_DEFAULTS.filter(([re]) => !re.test(extra)).map(([, cls]) => cls), extra);
export const inputClass = input();

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-xl border border-bad/25 bg-bad-soft px-4 py-3 text-sm text-bad">
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

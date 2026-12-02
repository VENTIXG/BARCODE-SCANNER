/**
 * The admin's building blocks: buttons, fields, cards, badges, tables, dialogs. Same tokens as
 * the storefront (index.css): light and dark, the shop's colour for focus and highlights.
 */
import { forwardRef, useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ghost-danger';
const variants: Record<Variant, string> = {
  primary: 'bg-fg text-bg shadow-[0_1px_2px_rgb(0_0_0/0.12)] hover:bg-fg/88',
  secondary: 'bg-surface border border-line-strong text-fg shadow-[0_1px_2px_rgb(0_0_0/0.04)] hover:border-fg/40 hover:bg-surface-2/60',
  ghost: 'text-fg-2 hover:bg-fg/[0.06] hover:text-fg',
  danger: 'bg-bad text-white hover:bg-bad/90 dark:text-bg',
  'ghost-danger': 'text-bad hover:bg-bad-soft',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: ReactNode;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98]',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45',
        variants[variant],
        size === 'sm' ? 'h-8 px-3 text-xs' : size === 'lg' ? 'h-12 px-6 text-base' : 'h-10 px-4 text-sm',
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

const fieldLook =
  'rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg shadow-[0_1px_2px_rgb(0_0_0/0.03)] placeholder:text-muted transition-[border-color,box-shadow] focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60';
/**
 * The default size classes, each left out when the page gives its own (w-40 with w-full, or
 * h-8 with h-10, would clash: which one wins depends on the stylesheet, not on the order here).
 */
const field = (className: string | undefined, defaults: Record<string, string>) =>
  clsx(
    fieldLook,
    Object.entries(defaults)
      .filter(([prefix]) => !new RegExp(`(^|\\s)${prefix}`).test(className ?? ''))
      .map(([, cls]) => cls),
    className,
  );

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={field(className, { 'w-': 'w-full', 'h-': 'h-10' })} {...rest} />;
});
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={clsx('py-2.5 leading-relaxed', field(className, { 'w-': 'w-full', 'min-h-': 'min-h-24' }))} {...rest} />;
});
export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={clsx('pr-8', field(className, { 'w-': 'w-full', 'h-': 'h-10' }))} {...rest}>
      {children}
    </select>
  );
}

/** A labelled form field (the label is a real <label> around the control). */
export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={clsx('block', className)}>
      <span className="mb-1.5 block text-[13px] font-medium text-fg">{label}</span>
      {children}
      {error ? <span className="mt-1.5 block text-xs text-bad">{error}</span> : hint ? <span className="mt-1.5 block text-xs leading-relaxed text-muted">{hint}</span> : null}
    </label>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.03),0_8px_24px_-16px_rgb(0_0_0/0.08)]', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

const tones = {
  neutral: 'bg-fg/[0.06] text-fg-2',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  accent: 'bg-accent-soft text-accent',
};
export function Badge({ tone = 'neutral', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium whitespace-nowrap', tones[tone])}>{children}</span>;
}

export function Spinner({ label = 'Φόρτωση…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('animate-shimmer rounded-xl bg-[linear-gradient(90deg,var(--color-surface-2)_0%,var(--color-surface-3)_50%,var(--color-surface-2)_100%)] bg-[length:200%_100%]', className)} />;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-14 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1.5 text-sm text-muted">{children}</div>}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-xl border border-bad/25 bg-bad-soft px-3.5 py-2.5 text-sm text-bad">
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav className="flex items-center justify-end gap-2 text-sm text-fg-2" aria-label="Σελίδες">
      <span className="tabular">
        {page} / {pages} · {total}
      </span>
      <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Προηγούμενη" icon={<ChevronLeft className="size-4" />} />
      <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Επόμενη" icon={<ChevronRight className="size-4" />} />
    </nav>
  );
}

/** Accessible dialog: Escape and the backdrop close it. */
export function Modal({ open, title, onClose, children, footer, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-[#0b0a08]/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={clsx('max-h-[90vh] w-full animate-fade-up overflow-auto rounded-t-2xl bg-surface shadow-[0_30px_80px_-20px_rgb(0_0_0/0.45)] ring-1 ring-line sm:rounded-2xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}
      >
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface/95 px-5 py-3.5 backdrop-blur">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <button className="rounded-lg p-1.5 text-muted transition-colors hover:bg-fg/[0.06] hover:text-fg" onClick={onClose} aria-label="Κλείσιμο">
            <X className="size-4" />
          </button>
        </header>
        <div className="p-5">{children}</div>
        {footer && <footer className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-surface/95 px-5 py-3.5 backdrop-blur">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

export function Table({ head, children, className }: { head: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={clsx('-mx-5 overflow-x-auto', className)}>
      <table className="w-full text-left text-sm">
        <thead className="border-y border-line bg-surface-2/50 text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">{head}</thead>
        <tbody className="divide-y divide-line [&>tr]:transition-colors [&>tr:hover]:bg-surface-2/40">{children}</tbody>
      </table>
    </div>
  );
}
export const Th = ({ children, className }: { children?: ReactNode; className?: string }) => <th className={clsx('px-3 py-2.5 font-semibold first:pl-5 last:pr-5', className)}>{children}</th>;
export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => <td className={clsx('px-3 py-3 align-middle first:pl-5 last:pr-5', className)}>{children}</td>;

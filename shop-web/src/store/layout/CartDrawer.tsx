import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Check, ShoppingBag, Truck, X } from 'lucide-react';
import { money } from '../../lib/format';
import { PROBLEM, useCart, useChangeLine, useSettings, type Line, type Quote } from '../data';
import { useT } from '../i18n';
import { Btn, Drawer, Img, Stepper, btnClass } from '../kit';
import { useUi } from '../ui-state';

/** How far the cart is from free shipping (the lowest "free from" of the shop's ways). */
export function FreeShipping({ subtotal, className }: { subtotal: string; className?: string }) {
  const { t } = useT();
  const s = useSettings().data!;
  if (!s.freeShippingOver) return null;
  const goal = Number(s.freeShippingOver);
  const have = Number(subtotal);
  const done = have >= goal;
  const pct = Math.max(4, Math.min(100, (have / goal) * 100));
  return (
    <div className={className}>
      <p className="flex items-center gap-2 text-[13px]">
        <Truck className={done ? 'size-4 text-ok' : 'size-4 text-muted'} aria-hidden />
        {done ? <span className="font-medium text-ok">{t('Έχετε δωρεάν αποστολή!')}</span> : <span>{t('Σας λείπουν {amount} για δωρεάν αποστολή', { amount: money(goal - have) })}</span>}
      </p>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={t('Πρόοδος για δωρεάν αποστολή')}>
        <div className="h-full rounded-full bg-accent transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** One line of the cart: picture, name, size, quantity, total. */
export function CartLine({ line, problem, compact }: { line: Line; problem?: Quote['problems'][number]; compact?: boolean }) {
  const { t } = useT();
  const change = useChangeLine();
  const set = (quantity: number) => change.mutate({ productId: line.productId, quantity }, { onError: (e) => toast.error((e as Error).message) });
  const max = Math.max(line.quantity, Math.min(20, Math.max(1, line.available)));
  return (
    <li className="flex gap-4 py-5">
      <Link to={`/p/${line.slug}`} className="block w-20 shrink-0 overflow-hidden rounded-xl bg-surface-2 sm:w-24" tabIndex={-1} aria-hidden>
        <Img src={line.image} alt="" sizes="96px" width={320} className="aspect-[4/5] w-full object-cover" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link to={`/p/${line.slug}`} className="line-clamp-2 text-[14.5px] leading-snug font-medium hover:underline">
              {line.title}
            </Link>
            <p className="mt-1 text-xs text-muted">
              {money(line.unitPrice)} · {line.sku}
            </p>
          </div>
          <button type="button" className="-mt-1 -mr-1 rounded-full p-1.5 text-muted transition-colors hover:bg-fg/6 hover:text-fg" onClick={() => set(0)} aria-label={t('Αφαίρεση {title}', { title: line.title })}>
            <X className="size-4" />
          </button>
        </div>
        {problem && (
          <p className="mt-1.5 text-[13px] text-bad">
            {t(PROBLEM[problem.code] ?? problem.code)}
            {problem.available != null && ` (${t('διαθέσιμα: {n}', { n: problem.available })})`}
          </p>
        )}
        <div className="mt-auto flex items-end justify-between gap-3 pt-3">
          <Stepper small value={line.quantity} max={max} onChange={set} label={t('Ποσότητα {title}', { title: line.title })} />
          <span className={compact ? 'text-[14px] font-medium tabular' : 'text-[15px] font-semibold tabular'}>{money(line.total)}</span>
        </div>
      </div>
    </li>
  );
}

export function CartDrawer() {
  const { t } = useT();
  const ui = useUi();
  const navigate = useNavigate();
  const cart = useCart();
  const open = ui.panel === 'cart';
  // "Added" shows for a few seconds after something was added.
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!ui.justAdded) return;
    setAdded(true);
    const id = setTimeout(() => setAdded(false), 4000);
    return () => clearTimeout(id);
  }, [ui.justAdded]);
  const c = cart.data;
  const problems = new Map(c?.problems.map((p) => [p.productId, p]));
  const count = c?.lines.reduce((a, l) => a + l.quantity, 0) ?? 0;
  const empty = !c?.lines.length && !c?.problems.length;
  return (
    <Drawer
      open={open}
      onClose={ui.close}
      title={count ? t('Καλάθι ({n})', { n: count }) : t('Καλάθι')}
      footer={
        !empty && c ? (
          <div className="space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-fg-2">{t('Υποσύνολο')}</span>
              <span className="text-lg font-semibold tabular">{money(c.subtotal)}</span>
            </div>
            <p className="text-xs text-muted">{t('Τα μεταφορικά και οι εκπτώσεις υπολογίζονται στο ταμείο. Οι τιμές περιλαμβάνουν ΦΠΑ.')}</p>
            <Btn look="ink" size="lg" className="w-full" disabled={c.problems.length > 0} onClick={() => navigate('/checkout')}>
              {t('Ταμείο')} · {money(c.subtotal)}
            </Btn>
            <Link to="/cart" className={btnClass('outline', 'md', 'w-full')}>
              {t('Προβολή καλαθιού')}
            </Link>
          </div>
        ) : undefined
      }
    >
      <div className="px-5">
        {added && (
          <p className="mb-3 flex animate-fade-up items-center gap-2 rounded-xl bg-ok-soft px-3 py-2.5 text-sm font-medium text-ok" role="status">
            <Check className="size-4" aria-hidden /> {t('Προστέθηκε στο καλάθι')}
          </p>
        )}
        {empty ? (
          <div className="flex flex-col items-center py-20 text-center">
            <span className="flex size-16 items-center justify-center rounded-full bg-surface-2">
              <ShoppingBag className="size-7 text-muted" strokeWidth={1.5} aria-hidden />
            </span>
            <p className="mt-5 font-display text-2xl">{t('Το καλάθι σας είναι άδειο')}</p>
            <p className="mt-2 max-w-xs text-sm text-fg-2">{t('Ρίξτε μια ματιά στα νέα μας προϊόντα — κάτι θα σας αρέσει.')}</p>
            <Link to="/shop" className={btnClass('ink', 'md', 'mt-6')}>
              {t('Συνεχίστε τις αγορές')}
            </Link>
          </div>
        ) : (
          c && (
            <>
              <FreeShipping subtotal={c.subtotal} className="rounded-xl border border-line bg-surface p-4" />
              <ul className="divide-y divide-line">
                {c.lines.map((l) => (
                  <CartLine key={l.productId} line={l} problem={problems.get(l.productId)} compact />
                ))}
              </ul>
              {c.problems
                .filter((p) => !c.lines.some((l) => l.productId === p.productId))
                .map((p) => (
                  <ProblemRow key={p.productId} productId={p.productId} code={p.code} />
                ))}
            </>
          )
        )}
      </div>
    </Drawer>
  );
}

/** A product in the cart that can no longer be bought: say so and offer to take it out. */
export function ProblemRow({ productId, code }: { productId: number; code: string }) {
  const { t } = useT();
  const change = useChangeLine();
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line py-4 text-sm text-bad">
      <span>{t('Ένα προϊόν: {problem}.', { problem: t(PROBLEM[code] ?? code).toLowerCase() })}</span>
      <button type="button" className="shrink-0 font-medium text-fg-2 underline-offset-4 hover:text-fg hover:underline" onClick={() => change.mutate({ productId, quantity: 0 })}>
        {t('Αφαίρεση')}
      </button>
    </div>
  );
}

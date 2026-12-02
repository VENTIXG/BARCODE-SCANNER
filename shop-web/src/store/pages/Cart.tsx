import { Link, useNavigate } from 'react-router-dom';
import { Lock, ShoppingBag } from 'lucide-react';
import { money } from '../../lib/format';
import { useCart } from '../data';
import { useT, useTitle } from '../i18n';
import { Btn, Loading, btnClass } from '../kit';
import { CartLine, FreeShipping, ProblemRow } from '../layout/CartDrawer';

export function CartPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const cart = useCart();
  useTitle(t('Καλάθι'));
  if (cart.isLoading) return <Loading />;
  const c = cart.data!;
  const problems = new Map(c.problems.map((p) => [p.productId, p]));
  const count = c.lines.reduce((a, l) => a + l.quantity, 0);
  return (
    <div className="mx-auto max-w-[1240px] px-4 pt-10 sm:px-6 lg:px-8 lg:pt-14">
      <h1 className="font-display text-[clamp(40px,6vw,76px)] leading-none font-light tracking-[-0.03em]">
        {t('Καλάθι')}
        {count > 0 && <sup className="ml-2 align-super font-sans text-lg font-normal text-muted tabular">{count}</sup>}
      </h1>
      {!c.lines.length && !c.problems.length ? (
        <div className="mt-10 flex flex-col items-center rounded-3xl border border-dashed border-line-strong px-6 py-20 text-center">
          <span className="flex size-16 items-center justify-center rounded-full bg-surface-2">
            <ShoppingBag className="size-7 text-muted" strokeWidth={1.5} aria-hidden />
          </span>
          <p className="mt-5 font-display text-3xl">{t('Το καλάθι σας είναι άδειο')}</p>
          <Link to="/shop" className={btnClass('ink', 'lg', 'mt-8')}>
            {t('Συνεχίστε τις αγορές')}
          </Link>
        </div>
      ) : (
        <div className="mt-10 grid gap-12 lg:grid-cols-[1fr_380px]">
          <div>
            <ul className="divide-y divide-line border-y border-line">
              {c.lines.map((l) => (
                <CartLine key={l.productId} line={l} problem={problems.get(l.productId)} />
              ))}
            </ul>
            {c.problems
              .filter((p) => !c.lines.some((l) => l.productId === p.productId))
              .map((p) => (
                <ProblemRow key={p.productId} productId={p.productId} code={p.code} />
              ))}
            <Link to="/shop" className="mt-6 inline-block text-sm font-medium underline-offset-4 hover:underline">
              ← {t('Συνεχίστε τις αγορές')}
            </Link>
          </div>
          <aside className="h-fit space-y-5 rounded-3xl border border-line bg-surface p-6 lg:sticky lg:top-24">
            <FreeShipping subtotal={c.subtotal} />
            <div className="flex items-baseline justify-between border-t border-line pt-5">
              <span className="text-fg-2">{t('Υποσύνολο')}</span>
              <span className="text-2xl font-semibold tabular">{money(c.subtotal)}</span>
            </div>
            <p className="text-xs leading-relaxed text-muted">{t('Τα μεταφορικά υπολογίζονται στο επόμενο βήμα. Οι τιμές περιλαμβάνουν ΦΠΑ.')}</p>
            <Btn look="ink" size="lg" className="w-full" disabled={c.problems.length > 0} onClick={() => navigate('/checkout')}>
              {t('Ολοκλήρωση αγοράς')}
            </Btn>
            <p className="flex items-center justify-center gap-1.5 text-xs text-muted">
              <Lock className="size-3.5" aria-hidden /> {t('Ασφαλής ολοκλήρωση αγοράς')}
            </p>
          </aside>
        </div>
      )}
    </div>
  );
}

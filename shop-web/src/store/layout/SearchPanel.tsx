import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Search } from 'lucide-react';
import { qs } from '../../lib/api';
import { shownCategories, useCategories, useProducts } from '../data';
import { useT } from '../i18n';
import { Drawer, Img, Price, Shimmer } from '../kit';
import { useUi } from '../ui-state';

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Search from anywhere: results while typing, Enter for the full list. */
export function SearchPanel() {
  const { t } = useT();
  const ui = useUi();
  const navigate = useNavigate();
  const categories = useCategories();
  const [q, setQ] = useState('');
  const open = ui.panel === 'search';
  useEffect(() => {
    if (!open) setQ('');
  }, [open]);
  const term = useDebounced(q.trim(), 180);
  const results = useProducts(qs({ q: term, pageSize: 6 }), open && term.length >= 2);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  const items = results.data?.items ?? [];
  return (
    <Drawer open={open} onClose={ui.close} title={t('Αναζήτηση')} side="top" hideTitle>
      <div className="mx-auto max-w-[1100px] px-4 pt-5 pb-10 sm:px-8 sm:pt-8">
        <form onSubmit={submit} role="search" className="flex items-center gap-3 border-b-2 border-fg pb-3">
          <Search className="size-6 shrink-0 text-muted" aria-hidden />
          <input
            data-autofocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('Τι ψάχνετε;')}
            aria-label={t('Αναζήτηση')}
            enterKeyHint="search"
            className="min-w-0 flex-1 bg-transparent font-display text-[28px] font-light tracking-[-0.02em] placeholder:text-muted/70 focus:outline-none sm:text-[40px]"
          />
          <button type="button" onClick={ui.close} className="shrink-0 text-sm font-medium text-fg-2 hover:text-fg">
            {t('Άκυρο')}
          </button>
        </form>
        {term.length < 2 ? (
          <div className="mt-8">
            <p className="mb-3 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Δημοφιλείς κατηγορίες')}</p>
            <div className="flex flex-wrap gap-2">
              {shownCategories(categories.data)
                .slice(0, 10)
                .map((c) => (
                  <Link key={c.slug} to={`/c/${c.slug}`} className="rounded-[var(--radius-btn)] border border-line-strong px-4 py-2 text-sm transition-colors hover:border-fg hover:bg-fg hover:text-bg">
                    {c.name}
                  </Link>
                ))}
              <Link to="/shop?sale=1" className="rounded-[var(--radius-btn)] border border-sale/40 px-4 py-2 text-sm text-sale transition-colors hover:bg-sale hover:text-white">
                {t('Προσφορές')}
              </Link>
            </div>
          </div>
        ) : (
          <div className="mt-8" aria-live="polite">
            {results.isLoading ? (
              <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-6">
                {Array.from({ length: 6 }, (_, i) => (
                  <li key={i}>
                    <Shimmer className="aspect-[4/5] rounded-xl" />
                    <Shimmer className="mt-3 h-3.5 w-3/4 rounded" />
                  </li>
                ))}
              </ul>
            ) : !items.length ? (
              <p className="py-6 text-fg-2">{t('Δεν βρέθηκε κάτι για «{q}». Δοκιμάστε άλλη λέξη ή τον κωδικό του προϊόντος.', { q: term })}</p>
            ) : (
              <>
                <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-6">
                  {items.map((p) => (
                    <li key={p.slug}>
                      <Link to={`/p/${p.slug}`} className="group block">
                        <div className="aspect-[4/5] overflow-hidden rounded-xl bg-surface-2">
                          <Img src={p.image} alt={p.title} sizes="(min-width: 1024px) 180px, 45vw" width={320} className="size-full object-cover transition-transform duration-500 group-hover:scale-105" />
                        </div>
                        <p className="mt-2.5 line-clamp-2 text-[13px] leading-snug group-hover:underline">{p.title}</p>
                        <Price price={p.price} sale={p.salePrice} className="mt-1 text-[13px]" />
                      </Link>
                    </li>
                  ))}
                </ul>
                <Link to={`/search?q=${encodeURIComponent(term)}`} className="mt-8 inline-flex items-center gap-2 text-sm font-medium underline-offset-4 hover:underline">
                  {t('Όλα τα αποτελέσματα ({n})', { n: results.data!.total })} <ArrowRight className="size-4" aria-hidden />
                </Link>
              </>
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
}

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from 'lucide-react';
import { api, qs } from '../../lib/api';
import { money, parseAmount } from '../../lib/format';
import { useBrands, useCategories, type Item, type Page } from '../data';
import { useT, useTitle } from '../i18n';
import { Btn, Drawer, Eyebrow, input } from '../kit';
import { GridSkeleton, ProductCard } from './ProductCard';

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5 text-[14px]">
      <span>{children}</span>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="relative h-6 w-10 shrink-0 rounded-full bg-surface-3 transition-colors peer-checked:bg-fg peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent after:absolute after:top-1 after:left-1 after:size-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4" aria-hidden />
    </label>
  );
}

/** Page numbers with the first, the last and the ones around the current. */
function Pages({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const { t } = useT();
  if (pages <= 1) return null;
  const shown = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const cell = 'flex size-11 items-center justify-center rounded-full text-sm tabular transition-colors';
  return (
    <nav className="mt-16 flex items-center justify-center gap-1" aria-label={t('Σελίδες')}>
      <button type="button" className={clsx(cell, 'hover:bg-fg/6 disabled:opacity-30')} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t('Προηγούμενη σελίδα')}>
        <ChevronLeft className="size-4" />
      </button>
      {shown.map((n, i) => (
        <span key={n} className="flex items-center">
          {i > 0 && n - shown[i - 1] > 1 && <span className="px-1 text-muted">…</span>}
          <button type="button" className={clsx(cell, n === page ? 'bg-fg text-bg' : 'hover:bg-fg/6')} aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>
            {n}
          </button>
        </span>
      ))}
      <button type="button" className={clsx(cell, 'hover:bg-fg/6 disabled:opacity-30')} disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={t('Επόμενη σελίδα')}>
        <ChevronRight className="size-4" />
      </button>
    </nav>
  );
}

export function Catalog() {
  const { t } = useT();
  const { category, brand } = useParams();
  const [params, setParams] = useSearchParams();
  const categories = useCategories();
  const brands = useBrands();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const q = params.get('q') ?? '';
  const sort = params.get('sort') ?? (q ? 'relevance' : 'newest');
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);
  const available = params.get('available') ?? '';
  const sale = params.get('sale') ?? '';
  const [min, setMin] = useState(params.get('min') ?? '');
  const [max, setMax] = useState(params.get('max') ?? '');
  useEffect(() => {
    setMin(params.get('min') ?? '');
    setMax(params.get('max') ?? '');
  }, [params]);
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [category, brand, q, page]);
  const query = { q, category, brand, sort, page, available, sale, minPrice: parseAmount(params.get('min') ?? '') ?? undefined, maxPrice: parseAmount(params.get('max') ?? '') ?? undefined, pageSize: 24 };
  const list = useQuery({ queryKey: ['store-products', query], queryFn: () => api.get<Page<Item>>(`/api/v1/store/products${qs(query)}`), placeholderData: keepPreviousData });
  const set = (changes: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    if (!('page' in changes)) p.delete('page');
    setParams(p);
  };
  const cat = categories.data?.find((c) => c.slug === category);
  const parent = cat?.parent_id ? categories.data?.find((c) => c.id === cat.parent_id) : null;
  const br = brands.data?.find((b) => b.slug === brand);
  const heading = q ? t('Αναζήτηση «{q}»', { q }) : (cat?.name ?? br?.name ?? (sale ? t('Προσφορές') : t('Όλα τα προϊόντα')));
  useTitle(heading);
  const subs = (cat ? categories.data?.filter((c) => c.parent_id === cat.id) : categories.data?.filter((c) => !c.parent_id))?.filter((c) => c.products > 0) ?? [];
  const applyPrice = (e: FormEvent) => {
    e.preventDefault();
    set({ min: parseAmount(min) ? min : '', max: parseAmount(max) ? max : '' });
    setFiltersOpen(false);
  };
  const chips: { label: string; clear: Record<string, string> }[] = [];
  if (params.get('min') || params.get('max'))
    chips.push({
      label: params.get('min') && params.get('max') ? `${money(parseAmount(params.get('min')!))} – ${money(parseAmount(params.get('max')!))}` : params.get('min') ? t('Από {amount}', { amount: money(parseAmount(params.get('min')!)) }) : t('Έως {amount}', { amount: money(parseAmount(params.get('max')!)) }),
      clear: { min: '', max: '' },
    });
  if (available) chips.push({ label: t('Μόνο διαθέσιμα'), clear: { available: '' } });
  if (sale && (cat || br || q)) chips.push({ label: t('Σε προσφορά'), clear: { sale: '' } });
  const total = list.data?.total ?? 0;
  const pages = list.data ? Math.max(1, Math.ceil(total / list.data.pageSize)) : 1;

  const filters = (
    <div className="space-y-8">
      {!brand && !!brands.data?.length && (
        <div>
          <p className="mb-3 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Μάρκες')}</p>
          <ul className="space-y-1.5 text-[14px]">
            {brands.data.map((b) => (
              <li key={b.slug}>
                <Link to={`/brand/${b.slug}${sale ? '?sale=1' : ''}`} className="text-fg-2 transition-colors hover:text-fg">
                  {b.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form onSubmit={applyPrice}>
        <p className="mb-3 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Τιμή (€)')}</p>
        <div className="flex items-center gap-2">
          <input value={min} onChange={(e) => setMin(e.target.value)} placeholder={t('από')} inputMode="decimal" aria-label={t('Ελάχιστη τιμή')} className={input('h-11')} />
          <span className="text-muted">–</span>
          <input value={max} onChange={(e) => setMax(e.target.value)} placeholder={t('έως')} inputMode="decimal" aria-label={t('Μέγιστη τιμή')} className={input('h-11')} />
        </div>
        <Btn type="submit" look="outline" size="sm" className="mt-3">
          {t('Εφαρμογή')}
        </Btn>
      </form>
      <div className="divide-y divide-line border-y border-line">
        <Toggle checked={!!available} onChange={(v) => set({ available: v ? '1' : '' })}>
          {t('Μόνο διαθέσιμα')}
        </Toggle>
        <Toggle checked={!!sale} onChange={(v) => set({ sale: v ? '1' : '' })}>
          {t('Μόνο προσφορές')}
        </Toggle>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1440px] px-4 pt-8 sm:px-6 lg:px-8 lg:pt-12">
      <nav className="mb-6 flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted" aria-label={t('Διαδρομή')}>
        <Link to="/" className="hover:text-fg">
          {t('Αρχική')}
        </Link>
        <span aria-hidden>/</span>
        {parent && (
          <>
            <Link to={`/c/${parent.slug}`} className="hover:text-fg">
              {parent.name}
            </Link>
            <span aria-hidden>/</span>
          </>
        )}
        <span className="text-fg-2">{heading}</span>
      </nav>
      <header className="flex flex-wrap items-end justify-between gap-6">
        <div>
          {(cat || br) && <Eyebrow>{br ? t('Μάρκα') : parent ? parent.name : t('Κατηγορία')}</Eyebrow>}
          <h1 className="mt-2 font-display text-[clamp(40px,6vw,84px)] leading-[0.95] font-light tracking-[-0.03em]">{heading}</h1>
        </div>
        {list.data && <p className="text-sm text-fg-2 tabular">{total === 1 ? t('1 προϊόν') : t('{n} προϊόντα', { n: total })}</p>}
      </header>

      {subs.length > 0 && (
        <div className="-mx-4 mt-8 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 [&::-webkit-scrollbar]:hidden">
          {subs.map((s) => (
            <Link key={s.slug} to={`/c/${s.slug}`} className="shrink-0 rounded-[var(--radius-btn)] border border-line-strong px-4 py-2 text-[13.5px] whitespace-nowrap transition-colors hover:border-fg hover:bg-fg hover:text-bg">
              {s.name} <span className="ml-1 text-muted tabular">{s.products}</span>
            </Link>
          ))}
        </div>
      )}

      <div className="sticky top-16 z-20 -mx-4 mt-8 flex items-center justify-between gap-3 border-y border-line bg-bg/90 px-4 py-3 backdrop-blur-xl sm:mx-0 sm:px-0 lg:static lg:border-t-0 lg:bg-transparent lg:backdrop-blur-none">
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Btn look="outline" size="sm" className="lg:hidden" icon={<SlidersHorizontal className="size-4" />} onClick={() => setFiltersOpen(true)}>
            {t('Φίλτρα')}
          </Btn>
          {chips.map((c) => (
            <button key={c.label} type="button" onClick={() => set(c.clear)} className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] bg-fg/[0.06] px-3 py-1.5 text-[13px] transition-colors hover:bg-fg/10" aria-label={t('Αφαίρεση φίλτρου: {label}', { label: c.label })}>
              {c.label} <X className="size-3.5" aria-hidden />
            </button>
          ))}
        </div>
        <label className="flex shrink-0 items-center gap-2 text-[13px] text-fg-2">
          <span className="hidden sm:inline">{t('Ταξινόμηση')}</span>
          <select value={sort} onChange={(e) => set({ sort: e.target.value })} className="h-9 rounded-[var(--radius-btn)] border border-line-strong bg-surface pr-8 pl-3 text-[13px] text-fg focus:border-fg focus:outline-none" aria-label={t('Ταξινόμηση')}>
            {q && <option value="relevance">{t('Σχετικότητα')}</option>}
            <option value="newest">{t('Νεότερα')}</option>
            <option value="price_asc">{t('Τιμή: χαμηλή → υψηλή')}</option>
            <option value="price_desc">{t('Τιμή: υψηλή → χαμηλή')}</option>
          </select>
        </label>
      </div>

      <div className="mt-8 grid gap-10 lg:grid-cols-[240px_1fr]">
        <aside className="hidden lg:block" aria-label={t('Φίλτρα')}>
          <div className="sticky top-24">{filters}</div>
        </aside>
        <section aria-live="polite" aria-busy={list.isFetching}>
          {list.isLoading ? (
            <GridSkeleton n={12} className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3" />
          ) : !list.data?.items.length ? (
            <div className="rounded-3xl border border-dashed border-line-strong px-6 py-20 text-center">
              <p className="font-display text-3xl">{t('Δεν βρέθηκαν προϊόντα')}</p>
              <p className="mt-2 text-fg-2">{t('Δοκιμάστε άλλη αναζήτηση ή λιγότερα φίλτρα.')}</p>
              {(chips.length > 0 || q) && (
                <Link to="/shop" className="mt-6 inline-block text-sm font-medium underline underline-offset-4">
                  {t('Όλα τα προϊόντα')}
                </Link>
              )}
            </div>
          ) : (
            <>
              <div className={clsx('grid grid-cols-2 gap-x-4 gap-y-10 transition-opacity md:grid-cols-3', list.isPlaceholderData && 'opacity-60')}>
                {list.data.items.map((p, i) => (
                  <ProductCard key={p.slug} p={p} priority={i < 6} />
                ))}
              </div>
              <p className="mt-12 text-center text-[13px] text-muted tabular">{t('Βλέπετε {from}–{to} από {total}', { from: (page - 1) * 24 + 1, to: Math.min(page * 24, total), total })}</p>
              <Pages page={page} pages={pages} onPage={(n) => set({ page: String(n) })} />
            </>
          )}
        </section>
      </div>

      <Drawer open={filtersOpen} onClose={() => setFiltersOpen(false)} title={t('Φίλτρα')} side="left">
        <div className="px-5 pb-10">{filters}</div>
      </Drawer>
    </div>
  );
}

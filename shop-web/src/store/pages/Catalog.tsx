import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, qs } from '../../lib/api';
import { parseAmount } from '../../lib/format';
import { Pagination } from '../../lib/ui';
import { useBrands, useCategories, type Item } from '../data';
import { GridSkeleton, ProductCard } from './ProductCard';

export function Catalog() {
  const { category, brand } = useParams();
  const [params, setParams] = useSearchParams();
  const categories = useCategories();
  const brands = useBrands();
  const q = params.get('q') ?? '';
  const sort = params.get('sort') ?? (q ? 'relevance' : 'newest');
  const page = Number(params.get('page') ?? 1);
  const available = params.get('available') ?? '';
  const [min, setMin] = useState(params.get('min') ?? '');
  const [max, setMax] = useState(params.get('max') ?? '');
  useEffect(() => window.scrollTo(0, 0), [category, brand, q, page]);
  const query = { q, category, brand, sort, page, available, minPrice: parseAmount(params.get('min') ?? '') ?? undefined, maxPrice: parseAmount(params.get('max') ?? '') ?? undefined, pageSize: 24 };
  const list = useQuery({ queryKey: ['store-products', query], queryFn: () => api.get<{ items: Item[]; total: number; page: number; pageSize: number }>(`/api/v1/store/products${qs(query)}`), placeholderData: keepPreviousData });
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    setParams(p);
  };
  const cat = categories.data?.find((c) => c.slug === category);
  const br = brands.data?.find((b) => b.slug === brand);
  const heading = q ? `Αναζήτηση «${q}»` : cat?.name ?? br?.name ?? 'Όλα τα προϊόντα';
  useEffect(() => { document.title = heading; }, [heading]);
  const subs = cat ? categories.data?.filter((c) => c.parent_id === cat.id) : [];
  return (
    <>
      <nav className="mb-2 text-xs text-muted" aria-label="Διαδρομή"><Link to="/" className="hover:text-fg">Αρχική</Link> / {heading}</nav>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-display text-3xl">{heading}</h1>
        <select value={sort} onChange={(e) => set('sort', e.target.value)} className="h-9 rounded-md border border-line-strong bg-surface px-2 text-sm" aria-label="Ταξινόμηση">
          {q && <option value="relevance">Σχετικότητα</option>}
          <option value="newest">Νεότερα</option>
          <option value="price_asc">Τιμή: χαμηλή → υψηλή</option>
          <option value="price_desc">Τιμή: υψηλή → χαμηλή</option>
        </select>
      </div>
      <div className="grid gap-8 lg:grid-cols-[220px_1fr]">
        <aside className="space-y-6 text-sm">
          {!!subs?.length && (
            <div>
              <h2 className="mb-2 font-medium">Υποκατηγορίες</h2>
              <ul className="space-y-1">{subs.map((s) => <li key={s.slug}><Link to={`/c/${s.slug}`} className="text-fg-2 hover:text-fg">{s.name}</Link></li>)}</ul>
            </div>
          )}
          {!brand && !!brands.data?.length && (
            <div>
              <h2 className="mb-2 font-medium">Μάρκες</h2>
              <ul className="space-y-1">{brands.data.map((b) => <li key={b.slug}><Link to={`/brand/${b.slug}`} className="text-fg-2 hover:text-fg">{b.name}</Link></li>)}</ul>
            </div>
          )}
          <form onSubmit={(e) => { e.preventDefault(); const p = new URLSearchParams(params); for (const [k, v] of [['min', min], ['max', max]]) { if (parseAmount(v)) p.set(k, v); else p.delete(k); } p.delete('page'); setParams(p); }}>
            <h2 className="mb-2 font-medium">Τιμή (€)</h2>
            <div className="flex gap-2">
              <input value={min} onChange={(e) => setMin(e.target.value)} placeholder="από" inputMode="decimal" aria-label="Ελάχιστη τιμή" className="h-9 w-full rounded-md border border-line-strong bg-surface px-2" />
              <input value={max} onChange={(e) => setMax(e.target.value)} placeholder="έως" inputMode="decimal" aria-label="Μέγιστη τιμή" className="h-9 w-full rounded-md border border-line-strong bg-surface px-2" />
            </div>
            <button className="mt-2 text-accent hover:underline">Εφαρμογή</button>
          </form>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!available} onChange={(e) => set('available', e.target.checked ? '1' : '')} /> Μόνο διαθέσιμα</label>
        </aside>
        <section aria-live="polite">
          {list.isLoading ? <GridSkeleton n={12} /> : !list.data?.items.length ? (
            <div className="py-16 text-center"><p className="font-medium">Δεν βρέθηκαν προϊόντα</p><p className="mt-1 text-sm text-fg-2">Δοκιμάστε άλλη αναζήτηση ή λιγότερα φίλτρα.</p></div>
          ) : (
            <>
              <p className="mb-4 text-sm text-muted">{list.data.total} προϊόντα</p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3">{list.data.items.map((p) => <ProductCard key={p.slug} p={p} />)}</div>
              <div className="mt-8"><Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => set('page', String(n))} /></div>
            </>
          )}
        </section>
      </div>
    </>
  );
}

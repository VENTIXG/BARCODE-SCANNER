import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useCategories, useSettings, type Item } from '../data';
import { GridSkeleton, ProductCard } from './ProductCard';

export function Home() {
  const settings = useSettings().data!;
  const categories = useCategories();
  const latest = useQuery({ queryKey: ['store-products', 'home'], queryFn: () => api.get<{ items: Item[] }>('/api/v1/store/products?sort=newest&pageSize=8&available=1') });
  return (
    <>
      <section className="-mt-8 mb-14 border-b border-line py-16 text-center sm:py-24">
        <p className="text-xs tracking-[0.3em] text-muted uppercase">{settings.storeName}</p>
        <h1 className="mx-auto mt-4 max-w-3xl font-display text-4xl leading-tight sm:text-6xl">Νέες αφίξεις, κάθε εβδομάδα</h1>
        <Link to="/shop" className="mt-8 inline-flex h-12 items-center rounded-full bg-accent px-8 font-medium text-white hover:bg-accent-hover dark:text-bg">Δείτε τα προϊόντα</Link>
      </section>
      {!!categories.data?.length && (
        <section className="mb-14">
          <h2 className="mb-5 font-display text-2xl">Κατηγορίες</h2>
          <div className="flex flex-wrap gap-2">
            {categories.data.filter((c) => !c.parent_id).map((c) => (
              <Link key={c.slug} to={`/c/${c.slug}`} className="rounded-full border border-line-strong px-4 py-2 text-sm hover:border-fg">{c.name}</Link>
            ))}
          </div>
        </section>
      )}
      <section>
        <div className="mb-5 flex items-baseline justify-between">
          <h2 className="font-display text-2xl">Νέα προϊόντα</h2>
          <Link to="/shop?sort=newest" className="text-sm text-fg-2 hover:text-fg">Όλα →</Link>
        </div>
        {latest.isLoading ? <GridSkeleton /> : !latest.data?.items.length ? (
          <p className="py-10 text-center text-fg-2">Σύντομα θα βρείτε εδώ τα προϊόντα μας.</p>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3 lg:grid-cols-4">{latest.data.items.map((p) => <ProductCard key={p.slug} p={p} />)}</div>
        )}
      </section>
    </>
  );
}

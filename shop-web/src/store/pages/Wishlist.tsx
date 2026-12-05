import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { Heart } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { Detail } from '../data';
import { useT, useTitle } from '../i18n';
import { btnClass } from '../kit';
import { useWishlist } from '../wishlist';
import { GridSkeleton, ProductCard } from './ProductCard';

/** The visitor's favourites, as they are on the site now (price, stock). */
export function WishlistPage() {
  const { t } = useT();
  useTitle(t('Αγαπημένα'));
  const w = useWishlist();
  const found = useQueries({
    queries: w.list.map((slug) => ({
      queryKey: ['store-product', slug],
      queryFn: () => api.get<Detail>(`/api/v1/store/products/${encodeURIComponent(slug)}`),
      retry: (n: number, e: Error) => !(e instanceof ApiError && e.status === 404) && n < 1,
      staleTime: 30_000,
    })),
  });
  // Products taken off the site leave the list by themselves.
  const gone = w.list.filter((_, i) => found[i]?.error instanceof ApiError && (found[i].error as ApiError).status === 404);
  useEffect(() => {
    if (gone.length) w.remove(gone);
  }, [gone.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  // A product page lists its pictures; a card shows the first, and the second on hover.
  const items = found
    .map((q) => q.data)
    .filter((d): d is Detail => !!d)
    .map((d) => ({ ...d, image: d.image ?? d.images[0]?.url ?? null, hoverImage: d.hoverImage ?? d.images[1]?.url ?? null }));
  const loading = found.some((q) => q.isLoading);
  return (
    <div className="mx-auto max-w-[1440px] px-4 pt-10 pb-8 sm:px-6 lg:px-8 lg:pt-14">
      <h1 className="font-display text-[clamp(34px,4.6vw,56px)] leading-none font-light tracking-[-0.025em]">{t('Αγαπημένα')}</h1>
      <p className="mt-3 text-fg-2">
        {w.list.length ? (w.list.length === 1 ? t('1 προϊόν') : t('{n} προϊόντα', { n: w.list.length })) : t('Πατήστε την καρδιά σε ένα προϊόν για να το βρείτε εδώ.')}
      </p>
      <p className="mt-1 text-[13px] text-muted">{t('Φυλάσσονται σε αυτόν τον browser.')}</p>
      {!w.list.length ? (
        <div className="mt-12 flex flex-col items-center rounded-3xl border border-dashed border-line-strong px-6 py-20 text-center">
          <Heart className="size-10 text-muted" strokeWidth={1.3} aria-hidden />
          <p className="mt-5 font-display text-2xl">{t('Δεν έχετε αγαπημένα ακόμα')}</p>
          <Link to="/shop" className={btnClass('ink', 'lg', 'mt-8')}>
            {t('Δείτε τα προϊόντα')}
          </Link>
        </div>
      ) : loading && !items.length ? (
        <GridSkeleton n={Math.min(w.list.length, 8)} className="mt-10 grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 lg:grid-cols-4" />
      ) : (
        <div className="mt-10 grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 lg:grid-cols-4">
          {items.map((p, i) => (
            <ProductCard key={p.slug} p={p} priority={i < 4} />
          ))}
        </div>
      )}
    </div>
  );
}

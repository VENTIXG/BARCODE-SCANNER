import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { toast } from 'sonner';
import { Check, Plus } from 'lucide-react';
import { percentOff } from '../../lib/format';
import { sized, srcSet } from '../../lib/images';
import { useAddToCart, type Item } from '../data';
import { useT } from '../i18n';
import { Img, Price, Shimmer } from '../kit';
import { WishButton } from '../wishlist';

const SIZES = '(min-width: 1280px) 22vw, (min-width: 1024px) 30vw, (min-width: 640px) 45vw, 50vw';

export function ProductCard({ p, priority }: { p: Item; priority?: boolean }) {
  const { t } = useT();
  const add = useAddToCart();
  const [done, setDone] = useState(false);
  const off = percentOff(p.price, p.salePrice);
  const low = p.inStock && p.available > 0 && p.available <= 3;
  const quick = p.inStock && !p.hasVariants;
  return (
    <article className="group relative @container">
      <Link to={`/p/${p.slug}`} className="block focus-visible:outline-none" aria-label={p.title}>
        <div className="relative aspect-[1/var(--card-ratio)] overflow-hidden rounded-2xl bg-surface-2 ring-accent/0 transition-shadow group-focus-within:ring-2 group-focus-within:ring-accent">
          <Img src={p.image} alt={p.title} sizes={SIZES} eager={priority} className={clsx('absolute inset-0 size-full object-cover transition-[transform,opacity] duration-[900ms] ease-[var(--ease-out-expo)] group-hover:scale-[1.04]', p.hoverImage && 'group-hover:opacity-0')} />
          {p.hoverImage && (
            <img
              src={sized(p.hoverImage, 640)}
              srcSet={srcSet(p.hoverImage)}
              sizes={SIZES}
              alt=""
              loading="lazy"
              decoding="async"
              className="absolute inset-0 size-full scale-[1.04] object-cover opacity-0 transition-[transform,opacity] duration-[900ms] ease-[var(--ease-out-expo)] group-hover:scale-100 group-hover:opacity-100"
            />
          )}
          <div className="absolute top-3 left-3 flex flex-col items-start gap-1.5">
            {off !== null && <span className="rounded-[var(--radius-btn)] px-2.5 py-1 text-[11px] tracking-[var(--btn-track)] [text-transform:var(--btn-case)] bg-sale font-semibold text-white tabular">−{off}%</span>}
            {!p.inStock && <span className="rounded-[var(--radius-btn)] px-2.5 py-1 text-[11px] tracking-[var(--btn-track)] [text-transform:var(--btn-case)] bg-bg/90 font-medium text-fg-2 backdrop-blur">{t('Εξαντλήθηκε')}</span>}
            {low && <span className="rounded-[var(--radius-btn)] px-2.5 py-1 text-[11px] tracking-[var(--btn-track)] [text-transform:var(--btn-case)] bg-bg/90 font-medium text-warn backdrop-blur">{t('Τελευταία τεμάχια')}</span>}
          </div>
        </div>
        <div className="mt-3.5 space-y-1 px-0.5 pr-1">
          {p.brand && <p className="text-[11px] font-semibold tracking-[0.16em] text-muted uppercase">{p.brand.name}</p>}
          <h3 className="line-clamp-2 text-[14.5px] leading-snug text-fg decoration-1 underline-offset-[3px] group-hover:underline">{p.title}</h3>
          <Price price={p.price} sale={p.salePrice} className="text-[14.5px]" />
        </div>
      </Link>
      <WishButton slug={p.slug} title={p.title} className="absolute top-2.5 right-2.5" />
      {quick && (
        <button
          type="button"
          onClick={() =>
            add.mutate(
              { productId: p.productId, quantity: 1 },
              {
                onSuccess: () => {
                  setDone(true);
                  setTimeout(() => setDone(false), 1800);
                },
                onError: (e) => toast.error((e as Error).message),
              },
            )
          }
          disabled={add.isPending}
          aria-label={t('Γρήγορη προσθήκη: {title}', { title: p.title })}
          title={t('Γρήγορη προσθήκη')}
          className={clsx(
            'absolute top-[calc(var(--card-ratio)*100cqw-3.25rem)] right-3 flex size-10 items-center justify-center rounded-[var(--radius-btn)] bg-bg/95 text-fg shadow-[0_8px_24px_-8px_rgb(0_0_0/0.35)] backdrop-blur transition-all duration-300',
            'hover:scale-105 hover:bg-fg hover:text-bg focus-visible:opacity-100 sm:translate-y-2 sm:opacity-0 sm:group-hover:translate-y-0 sm:group-hover:opacity-100',
            done && '!bg-ok !text-white !opacity-100',
          )}
        >
          {done ? <Check className="size-4" /> : <Plus className="size-4" />}
        </button>
      )}
    </article>
  );
}

export function GridSkeleton({ n = 8, className }: { n?: number; className?: string }) {
  return (
    <div className={className ?? 'grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 lg:grid-cols-4'}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i}>
          <Shimmer className="aspect-[1/var(--card-ratio)] rounded-2xl" />
          <Shimmer className="mt-4 h-3.5 w-3/4 rounded" />
          <Shimmer className="mt-2 h-3.5 w-1/4 rounded" />
        </div>
      ))}
    </div>
  );
}

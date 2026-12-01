import { sized, srcSet } from '../../lib/images';
import { Link } from 'react-router-dom';
import { ImageOff } from 'lucide-react';
import { money } from '../../lib/format';
import type { Item } from '../data';

export function Price({ price, sale, className = '' }: { price: string; sale: string | null; className?: string }) {
  return sale ? (
    <span className={className}>
      <span className="font-semibold text-bad">{money(sale)}</span> <s className="text-sm text-muted">{money(price)}</s>
    </span>
  ) : (
    <span className={`font-semibold ${className}`}>{money(price)}</span>
  );
}

export function ProductCard({ p }: { p: Item }) {
  return (
    <Link to={`/p/${p.slug}`} className="group block">
      <div className="relative aspect-[4/5] overflow-hidden rounded-lg bg-surface-2">
        {p.image ? (
          <img
            src={sized(p.image, 640)}
            srcSet={srcSet(p.image)}
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            alt={p.title}
            loading="lazy"
            decoding="async"
            className="size-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex size-full items-center justify-center text-muted"><ImageOff className="size-8" /></div>
        )}
        {!p.inStock && <span className="absolute top-2 left-2 rounded bg-surface/90 px-2 py-0.5 text-xs font-medium">Μη διαθέσιμο</span>}
        {p.salePrice && <span className="absolute top-2 right-2 rounded bg-bad px-2 py-0.5 text-xs font-medium text-white">Προσφορά</span>}
      </div>
      <div className="mt-3 space-y-0.5">
        {p.brand && <div className="text-xs tracking-wide text-muted uppercase">{p.brand.name}</div>}
        <div className="line-clamp-2 text-sm group-hover:underline">{p.title}</div>
        <Price price={p.price} sale={p.salePrice} className="text-sm" />
      </div>
    </Link>
  );
}

export function GridSkeleton({ n = 8 }: { n?: number }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: n }, (_, i) => (
        <div key={i}>
          <div className="aspect-[4/5] animate-pulse rounded-lg bg-surface-2" />
          <div className="mt-3 h-4 w-3/4 animate-pulse rounded bg-surface-2" />
          <div className="mt-2 h-4 w-1/4 animate-pulse rounded bg-surface-2" />
        </div>
      ))}
    </div>
  );
}

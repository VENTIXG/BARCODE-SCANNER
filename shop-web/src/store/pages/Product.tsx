import { sized, srcSet } from '../../lib/images';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImageOff, Minus, Plus } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { Button, Spinner } from '../../lib/ui';
import type { Detail } from '../data';
import { Price } from './ProductCard';

export function ProductPage() {
  const { slug } = useParams();
  const qc = useQueryClient();
  const p = useQuery({ queryKey: ['store-product', slug], queryFn: () => api.get<Detail>(`/api/v1/store/products/${slug}`), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 1 });
  const [image, setImage] = useState(0);
  const [variant, setVariant] = useState<number | null>(null);
  const [quantity, setQuantity] = useState(1);
  useEffect(() => {
    if (p.data) document.title = p.data.title;
    setImage(0);
    setVariant(null);
    setQuantity(1);
  }, [p.data]);
  const add = useMutation({
    mutationFn: (productId: number) => api.post('/api/v1/store/cart/items', { productId, quantity }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['cart'] });
      toast.success('Προστέθηκε στο καλάθι', { action: { label: 'Καλάθι', onClick: () => location.assign('/cart') } });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (p.isLoading) return <Spinner />;
  if (!p.data) return <div className="py-20 text-center"><h1 className="font-display text-3xl">Το προϊόν δεν βρέθηκε</h1><Link to="/shop" className="mt-4 inline-block text-accent hover:underline">Στα προϊόντα</Link></div>;
  const d = p.data;
  const v = d.variants.find((x) => x.productId === variant);
  const target = d.hasVariants ? v : { productId: d.productId, available: d.available, inStock: d.inStock };
  const max = Math.max(1, Math.min(target?.available ?? 1, 20));
  return (
    <>
      <nav className="mb-4 text-xs text-muted" aria-label="Διαδρομή">
        <Link to="/" className="hover:text-fg">Αρχική</Link>
        {d.category && <> / <Link to={`/c/${d.category.slug}`} className="hover:text-fg">{d.category.name}</Link></>}
        {' / '}{d.title}
      </nav>
      <div className="grid gap-10 lg:grid-cols-2">
        <div>
          <div className="aspect-[4/5] overflow-hidden rounded-lg bg-surface-2">
            {d.images[image] ? (
              <img
                src={sized(d.images[image].url, 1024)}
                srcSet={srcSet(d.images[image].url)}
                sizes="(min-width: 1024px) 50vw, 100vw"
                alt={d.images[image].alt}
                decoding="async"
                className="size-full object-cover"
              />
            ) : (
              <div className="flex size-full items-center justify-center text-muted"><ImageOff className="size-10" /></div>
            )}
          </div>
          {d.images.length > 1 && (
            <div className="mt-3 grid grid-cols-5 gap-2">
              {d.images.map((im, i) => (
                <button key={im.url} onClick={() => setImage(i)} className={`aspect-square overflow-hidden rounded border-2 ${i === image ? 'border-accent' : 'border-transparent'}`} aria-label={`Φωτογραφία ${i + 1}`}>
                  <img src={sized(im.url, 320)} alt="" className="size-full object-cover" loading="lazy" decoding="async" />
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          {d.brand && <Link to={`/brand/${d.brand.slug}`} className="text-xs tracking-wide text-muted uppercase hover:text-fg">{d.brand.name}</Link>}
          <h1 className="mt-1 font-display text-3xl leading-tight sm:text-4xl">{d.title}</h1>
          <div className="mt-4 text-2xl"><Price price={v?.price ?? d.price} sale={v ? null : d.salePrice} /></div>
          <p className="mt-1 text-xs text-muted">Η τιμή περιλαμβάνει ΦΠΑ · Κωδ. {v?.sku ?? d.sku}</p>
          {d.shortDescription && <p className="mt-5 text-fg-2">{d.shortDescription}</p>}

          {d.hasVariants && (
            <fieldset className="mt-6">
              <legend className="mb-2 text-sm font-medium">Μέγεθος</legend>
              <div className="flex flex-wrap gap-2">
                {d.variants.map((x) => (
                  <button
                    key={x.productId}
                    disabled={!x.inStock}
                    onClick={() => { setVariant(x.productId); setQuantity(1); }}
                    aria-pressed={variant === x.productId}
                    className={`min-w-12 rounded-md border px-3 py-2 text-sm ${variant === x.productId ? 'border-fg bg-fg text-bg' : 'border-line-strong hover:border-fg'} disabled:cursor-not-allowed disabled:line-through disabled:opacity-40`}
                  >
                    {x.size ?? x.sku}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-md border border-line-strong">
              <button className="p-3 disabled:opacity-40" disabled={quantity <= 1} onClick={() => setQuantity(quantity - 1)} aria-label="Λιγότερα"><Minus className="size-4" /></button>
              <span className="w-8 text-center tabular" aria-live="polite">{quantity}</span>
              <button className="p-3 disabled:opacity-40" disabled={quantity >= max} onClick={() => setQuantity(quantity + 1)} aria-label="Περισσότερα"><Plus className="size-4" /></button>
            </div>
            <Button variant="primary" size="lg" className="flex-1" disabled={!target?.inStock} loading={add.isPending} onClick={() => target && add.mutate(target.productId)}>
              {d.hasVariants && !v ? 'Επιλέξτε μέγεθος' : target?.inStock ? 'Προσθήκη στο καλάθι' : 'Μη διαθέσιμο'}
            </Button>
          </div>
          {target?.inStock && target.available <= 3 && <p className="mt-2 text-sm text-warn">Μόνο {target.available} διαθέσιμα</p>}
          {d.description && <div className="mt-8 border-t border-line pt-6 text-sm leading-relaxed whitespace-pre-line text-fg-2">{d.description}</div>}
        </div>
      </div>
    </>
  );
}

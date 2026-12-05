import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Banknote, Check, ChevronDown, ChevronLeft, ChevronRight, Expand, ShieldCheck, Truck, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { api, ApiError, qs } from '../../lib/api';
import { money } from '../../lib/format';
import { sized, srcSet } from '../../lib/images';
import { useAddToCart, useProducts, useSettings, type Detail } from '../data';
import { useT, useTitle } from '../i18n';
import { Btn, Eyebrow, Img, Loading, Price, Stepper, btnClass } from '../kit';
import { ProductCard } from './ProductCard';
import { WishButton } from '../wishlist';

/** Full-screen pictures: arrows, swipe, Escape. */
function Lightbox({ images, start, onClose }: { images: Detail['images']; start: number; onClose: () => void }) {
  const { t } = useT();
  const [i, setI] = useState(start);
  const go = (d: number) => setI((n) => (n + d + images.length) % images.length);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', on);
    const before = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', on);
      document.documentElement.style.overflow = before;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const touch = useRef<number | null>(null);
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex animate-fade-in items-center justify-center bg-[#0b0a08]/95"
      role="dialog"
      aria-modal="true"
      aria-label={t('Φωτογραφίες')}
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        touch.current = null;
      }}
    >
      <img key={i} src={images[i].url} alt={images[i].alt} className="max-h-[92dvh] max-w-[94vw] animate-fade-in object-contain" />
      <button type="button" onClick={onClose} className="absolute top-4 right-4 flex size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label={t('Κλείσιμο')} autoFocus>
        <X className="size-5" />
      </button>
      {images.length > 1 && (
        <>
          <button type="button" onClick={() => go(-1)} className="absolute left-4 flex size-12 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label={t('Προηγούμενη φωτογραφία')}>
            <ChevronLeft className="size-6" />
          </button>
          <button type="button" onClick={() => go(1)} className="absolute right-4 flex size-12 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label={t('Επόμενη φωτογραφία')}>
            <ChevronRight className="size-6" />
          </button>
          <p className="absolute bottom-5 text-sm text-white/70 tabular">
            {i + 1} / {images.length}
          </p>
        </>
      )}
    </div>,
    document.body,
  );
}

/** Phones: one picture at a time, swiped. Large screens: all pictures, one above the other in pairs. */
function Gallery({ d }: { d: Detail }) {
  const { t } = useT();
  const [zoom, setZoom] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);
  const strip = useRef<HTMLDivElement>(null);
  const images = d.images;
  if (!images.length)
    return (
      <div className="aspect-[4/5] overflow-hidden rounded-3xl">
        <Img src={null} alt="" sizes="50vw" className="size-full" />
      </div>
    );
  return (
    <>
      {/* Phones */}
      <div className="relative -mx-4 sm:mx-0 lg:hidden">
        <div
          ref={strip}
          className="flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] sm:rounded-3xl [&::-webkit-scrollbar]:hidden"
          onScroll={(e) => setCurrent(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
        >
          {images.map((im, i) => (
            <button key={im.url} type="button" className="w-full shrink-0 snap-center" onClick={() => setZoom(i)} aria-label={t('Μεγέθυνση φωτογραφίας {n}', { n: i + 1 })}>
              <Img src={im.url} alt={im.alt} sizes="100vw" width={1024} eager={i === 0} className="aspect-[4/5] w-full bg-surface-2 object-cover" />
            </button>
          ))}
        </div>
        {images.length > 1 && (
          <div className="absolute inset-x-0 bottom-4 flex justify-center gap-1.5" aria-hidden>
            {images.map((im, i) => (
              <span key={im.url} className={clsx('h-1.5 rounded-full bg-white shadow transition-all duration-300', i === current ? 'w-5' : 'w-1.5 opacity-60')} />
            ))}
          </div>
        )}
      </div>
      {/* Large screens */}
      <div className="hidden grid-cols-2 gap-3 lg:grid">
        {images.map((im, i) => (
          <button
            key={im.url}
            type="button"
            onClick={() => setZoom(i)}
            className={clsx('group relative cursor-zoom-in overflow-hidden rounded-3xl bg-surface-2', i === 0 && 'col-span-2', images.length === 2 && 'col-span-2')}
            aria-label={t('Μεγέθυνση φωτογραφίας {n}', { n: i + 1 })}
          >
            <img
              src={sized(im.url, i === 0 ? 1600 : 1024)}
              srcSet={srcSet(im.url)}
              sizes={i === 0 || images.length === 2 ? '(min-width: 1440px) 820px, 58vw' : '(min-width: 1440px) 410px, 29vw'}
              alt={im.alt}
              decoding="async"
              loading={i < 2 ? 'eager' : 'lazy'}
              className={clsx('w-full object-cover transition-transform duration-[1200ms] ease-[var(--ease-out-expo)] group-hover:scale-[1.03]', i === 0 ? 'aspect-[4/5] xl:aspect-[5/6]' : 'aspect-[4/5]')}
            />
            <span className="absolute right-4 bottom-4 flex size-10 items-center justify-center rounded-full bg-bg/85 opacity-0 backdrop-blur transition-opacity group-hover:opacity-100" aria-hidden>
              <Expand className="size-4" />
            </span>
          </button>
        ))}
      </div>
      {zoom !== null && <Lightbox images={images} start={zoom} onClose={() => setZoom(null)} />}
    </>
  );
}

function Fold({ title, children, open: initial = false }: { title: string; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="border-b border-line">
      <button type="button" className="flex w-full items-center justify-between py-5 text-left text-[15px] font-medium" aria-expanded={open} onClick={() => setOpen(!open)}>
        {title}
        <ChevronDown className={clsx('size-4 text-muted transition-transform duration-300', open && 'rotate-180')} aria-hidden />
      </button>
      <div className={clsx('grid transition-[grid-template-rows] duration-300 ease-out', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
        <div className="overflow-hidden">
          <div className="pb-6 text-[14.5px] leading-relaxed whitespace-pre-line text-fg-2">{children}</div>
        </div>
      </div>
    </div>
  );
}

export function ProductPage() {
  const { t } = useT();
  const { slug } = useParams();
  const s = useSettings().data!;
  const add = useAddToCart();
  const p = useQuery({
    queryKey: ['store-product', slug],
    queryFn: () => api.get<Detail>(`/api/v1/store/products/${encodeURIComponent(slug ?? '')}`),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 1,
  });
  const [variant, setVariant] = useState<number | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const [sizeHint, setSizeHint] = useState(false);
  const buy = useRef<HTMLDivElement>(null);
  const [buyHidden, setBuyHidden] = useState(false);
  useTitle(p.data?.title);
  useEffect(() => {
    setVariant(null);
    setQuantity(1);
    setAdded(false);
  }, [p.data?.productId]);
  // The bar at the bottom of phones shows whenever the main button is off the screen (below it
  // when the page opens, above it after scrolling), measured on every scroll: never stale.
  useEffect(() => {
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = buy.current?.getBoundingClientRect();
        setBuyHidden(!!r && (r.bottom < 0 || r.top > window.innerHeight));
      });
    };
    check();
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, [p.data?.productId]);
  const related = useProducts(qs({ category: p.data?.category?.slug, sort: 'newest', pageSize: 9, available: 1 }), !!p.data);
  if (p.isLoading) return <Loading />;
  if (!p.data)
    return (
      <div className="mx-auto max-w-xl px-4 py-28 text-center">
        <h1 className="font-display text-4xl tracking-[-0.02em]">{t('Το προϊόν δεν βρέθηκε')}</h1>
        <p className="mt-3 text-fg-2">{t('Ίσως δεν διατίθεται πια.')}</p>
        <Link to="/shop" className={btnClass('ink', 'lg', 'mt-8')}>
          {t('Στα προϊόντα')}
        </Link>
      </div>
    );
  const d = p.data;
  const v = d.variants.find((x) => x.productId === variant);
  const target = d.hasVariants ? v : { productId: d.productId, available: d.available, inStock: d.inStock };
  const max = Math.max(1, Math.min(target?.available ?? 1, 20));
  const needsSize = d.hasVariants && !v;
  const doAdd = () => {
    if (needsSize) {
      setSizeHint(true);
      document.getElementById('sizes')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!target) return;
    add.mutate(
      { productId: target.productId, quantity },
      {
        onSuccess: () => {
          setAdded(true);
          setTimeout(() => setAdded(false), 2200);
        },
        onError: (e) => toast.error((e as Error).message),
      },
    );
  };
  const label = needsSize ? t('Επιλέξτε μέγεθος') : target?.inStock ? t('Προσθήκη στο καλάθι') : t('Μη διαθέσιμο');
  const others = (related.data?.items ?? []).filter((x) => x.slug !== d.slug).slice(0, 8);
  const price = v?.price ?? d.price;
  const sale = v ? null : d.salePrice;
  return (
    <>
      <div className="mx-auto max-w-[1440px] px-4 pt-6 sm:px-6 lg:px-8 lg:pt-8">
        <nav className="mb-6 flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted" aria-label={t('Διαδρομή')}>
          <Link to="/" className="hover:text-fg">
            {t('Αρχική')}
          </Link>
          <span aria-hidden>/</span>
          {d.category && (
            <>
              <Link to={`/c/${d.category.slug}`} className="hover:text-fg">
                {d.category.name}
              </Link>
              <span aria-hidden>/</span>
            </>
          )}
          <span className="line-clamp-1 text-fg-2">{d.title}</span>
        </nav>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] lg:gap-14">
          <Gallery d={d} />
          <div className="lg:sticky lg:top-24 lg:self-start">
            {d.brand && (
              <Link to={`/brand/${d.brand.slug}`} className="text-[11px] font-semibold tracking-[0.22em] text-muted uppercase transition-colors hover:text-fg">
                {d.brand.name}
              </Link>
            )}
            <h1 className="mt-2 font-display text-[clamp(32px,3.4vw,50px)] leading-[1.02] font-light tracking-[-0.025em] text-balance">{d.title}</h1>
            <div className="mt-5 text-[22px]">
              <Price price={price} sale={sale} big />
            </div>
            <p className="mt-1.5 text-xs text-muted">
              {t('Η τιμή περιλαμβάνει ΦΠΑ')} · {t('Κωδ.')} {v?.sku ?? d.sku}
            </p>
            {d.shortDescription && <p className="mt-6 text-[15.5px] leading-relaxed text-fg-2">{d.shortDescription}</p>}

            {d.hasVariants && (
              <fieldset id="sizes" className="mt-8">
                <legend className={clsx('mb-3 flex w-full items-center justify-between text-[13px] font-medium', sizeHint && !v && 'text-bad')}>
                  <span>
                    {t('Μέγεθος')}
                    {v?.size && <span className="ml-2 font-normal text-fg-2">{v.size}</span>}
                  </span>
                  {sizeHint && !v && <span className="animate-fade-in font-normal">{t('Επιλέξτε ένα μέγεθος')}</span>}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {d.variants.map((x) => (
                    <button
                      key={x.productId}
                      type="button"
                      disabled={!x.inStock}
                      onClick={() => {
                        setVariant(x.productId);
                        setQuantity(1);
                        setSizeHint(false);
                      }}
                      aria-pressed={variant === x.productId}
                      className={clsx(
                        'relative h-12 min-w-14 rounded-xl border px-4 text-sm font-medium transition-all duration-200',
                        variant === x.productId ? 'border-fg bg-fg text-bg' : 'border-line-strong hover:border-fg',
                        'disabled:cursor-not-allowed disabled:text-muted disabled:opacity-50 disabled:[background:linear-gradient(to_top_left,transparent_calc(50%-0.5px),var(--color-line-strong)_50%,transparent_calc(50%+0.5px))]',
                      )}
                    >
                      {x.size ?? x.sku}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="mt-8 flex flex-wrap items-center gap-3" ref={buy}>
              <Stepper value={quantity} max={max} onChange={setQuantity} label={t('Ποσότητα')} />
              <Btn look="ink" size="lg" className={clsx('min-w-[200px] flex-1', added && '!bg-ok !text-white')} disabled={!needsSize && !target?.inStock} loading={add.isPending} onClick={doAdd} icon={added ? <Check className="size-4" /> : undefined}>
                {added ? t('Προστέθηκε') : label}
              </Btn>
              <WishButton slug={d.slug} title={d.title} size="lg" />
            </div>
            <p className="mt-3 flex items-center gap-2 text-[13px]">
              {target?.inStock ? (
                <>
                  <span className="relative flex size-2">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-50" />
                    <span className="relative inline-flex size-2 rounded-full bg-ok" />
                  </span>
                  {target.available <= 3 ? <span className="font-medium text-warn">{t('Μόνο {n} διαθέσιμα', { n: target.available })}</span> : <span className="text-fg-2">{t('Σε απόθεμα, έτοιμο για αποστολή')}</span>}
                </>
              ) : !needsSize ? (
                <span className="text-fg-2">{t('Δεν υπάρχει απόθεμα αυτή τη στιγμή')}</span>
              ) : null}
            </p>

            <ul className="mt-8 space-y-3 rounded-2xl bg-surface-2/70 p-5 text-[13.5px]">
              <li className="flex items-start gap-3">
                <Truck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                <span>{s.freeShippingOver ? t('Δωρεάν αποστολή για αγορές άνω των {amount}', { amount: money(s.freeShippingOver) }) : t('Αποστολή σε όλη την Ελλάδα')}</span>
              </li>
              {s.paymentMethods.includes('cod') && (
                <li className="flex items-start gap-3">
                  <Banknote className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                  <span>{t('Πληρωμή και με αντικαταβολή')}</span>
                </li>
              )}
              <li className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                <span>{t('Ασφαλείς αγορές, με κρυπτογράφηση')}</span>
              </li>
            </ul>

            <div className="mt-6 border-t border-line">
              {d.description && (
                <Fold title={t('Περιγραφή')} open>
                  {d.description}
                </Fold>
              )}
              {s.pages?.shipping && (
                <Fold title={t('Αποστολές & επιστροφές')}>
                  {s.pages.shipping.length > 700 ? `${s.pages.shipping.slice(0, 700)}…` : s.pages.shipping}
                  <Link to="/info/shipping" className="mt-3 block font-medium text-fg underline underline-offset-4">
                    {t('Όλοι οι όροι αποστολής')}
                  </Link>
                </Fold>
              )}
              <Fold title={t('Λεπτομέρειες')}>
                {t('Κωδικός προϊόντος')}: {v?.sku ?? d.sku}
                {d.barcode && (
                  <>
                    {'\n'}
                    {t('Barcode')}: {d.barcode}
                  </>
                )}
                {d.category && (
                  <>
                    {'\n'}
                    {t('Κατηγορία')}: {d.category.name}
                  </>
                )}
              </Fold>
            </div>
          </div>
        </div>
      </div>

      {others.length > 0 && (
        <section className="mx-auto max-w-[1440px] px-4 pt-28 sm:px-6 lg:px-8" aria-labelledby="related">
          <Eyebrow>{t('Μπορεί να σας αρέσει')}</Eyebrow>
          <h2 id="related" className="mt-3 mb-8 font-display text-[clamp(30px,3.6vw,48px)] leading-none font-light tracking-[-0.025em]">
            {t('Σας προτείνουμε')}
          </h2>
          <div className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-4">
            {others.slice(0, 4).map((x) => (
              <ProductCard key={x.slug} p={x} />
            ))}
          </div>
        </section>
      )}

      {/* Phones: the price and the button stay at hand while the main button is off the screen. */}
      <div
        className={clsx(
          'fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/92 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-xl transition-transform duration-500 ease-[var(--ease-out-expo)] lg:hidden',
          buyHidden ? 'translate-y-0' : 'translate-y-full',
        )}
        aria-hidden={!buyHidden}
        inert={!buyHidden}
      >
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] text-fg-2">{d.title}</p>
            <Price price={price} sale={sale} className="text-[15px]" />
          </div>
          <Btn look="ink" size="md" disabled={!needsSize && !target?.inStock} loading={add.isPending} onClick={doAdd} className="shrink-0">
            {needsSize ? t('Μέγεθος') : t('Στο καλάθι')}
          </Btn>
        </div>
      </div>
    </>
  );
}

import { useRef } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowRight, ArrowUpRight, Banknote, ChevronLeft, ChevronRight, Lock, RotateCcw, Truck } from 'lucide-react';
import { qs } from '../../lib/api';
import { money } from '../../lib/format';
import { sized } from '../../lib/images';
import { shownCategories, useBrands, useCategories, useProducts, useSettings, type Item } from '../data';
import { useT, useTitle } from '../i18n';
import { Display, Eyebrow, Img, Marquee, Reveal, btnClass } from '../kit';
import { GridSkeleton, ProductCard } from './ProductCard';

/** Smaller on phones, so both buttons fit on one line. */
const HERO_BTN = 'max-sm:h-12 max-sm:px-5 max-sm:text-[14.5px]';

/** The big opening: the shop's picture full width, or (without one) its newest products, floating. */
function Hero({ newest }: { newest: Item[] }) {
  const { t } = useT();
  const s = useSettings().data!;
  const look = s.appearance;
  const headline = look.headline || t('Νέα σεζόν, νέες αφίξεις');
  const sub = look.subheadline || t('Επιλεγμένα κομμάτια, καλές τιμές και γρήγορη αποστολή σε όλη την Ελλάδα.');
  const cta = look.cta || t('Δείτε τα προϊόντα');
  const hero = s.images.hero;
  if (hero) {
    return (
      <section className="relative isolate flex min-h-[min(92svh,900px)] items-end overflow-hidden bg-[#141210] text-white">
        <img
          src={`${hero.url}&w=1600`}
          srcSet={hero.widths.map((w) => `${hero.url}&w=${w} ${w}w`).join(', ')}
          sizes="100vw"
          alt=""
          fetchPriority="high"
          className="absolute inset-0 -z-10 size-full animate-ken-burns object-cover"
        />
        <div className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgb(0_0_0/0.35)_0%,rgb(0_0_0/0)_30%,rgb(0_0_0/0.15)_55%,rgb(0_0_0/0.65)_100%)]" aria-hidden />
        <div className="mx-auto w-full max-w-[1440px] px-4 pt-32 pb-14 sm:px-6 sm:pb-20 lg:px-8">
          <div className="max-w-3xl animate-fade-up">
            <p className="mb-5 text-[11px] font-semibold tracking-[0.28em] text-white/75 uppercase">{s.storeName}</p>
            <Display text={headline} className="text-[clamp(46px,8.4vw,128px)] leading-[0.92]" />
            <p className="mt-6 max-w-xl text-[17px] leading-relaxed text-white/85">{sub}</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Link to="/shop?sort=newest" className={btnClass('light', 'xl', HERO_BTN)}>
                {cta} <ArrowRight className="size-4" aria-hidden />
              </Link>
              <Link to="/shop?sale=1" className={btnClass('glass', 'xl', HERO_BTN)}>
                {t('Προσφορές')}
              </Link>
            </div>
          </div>
        </div>
      </section>
    );
  }
  const pics = newest.filter((p) => p.image).slice(0, 3);
  return (
    <section className="relative isolate overflow-hidden">
      <div className="pointer-events-none absolute -top-40 -right-40 -z-10 size-[720px] rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--accent)_20%,transparent),transparent)] blur-2xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-60 -left-40 -z-10 size-[640px] rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--accent)_12%,transparent),transparent)] blur-2xl" aria-hidden />
      <div className="mx-auto grid max-w-[1440px] items-center gap-12 px-4 pt-12 pb-16 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:gap-8 lg:px-8 lg:pt-16 lg:pb-24">
        <div className="animate-fade-up">
          <Eyebrow>{s.storeName}</Eyebrow>
          <Display text={headline} className="mt-5 text-[clamp(46px,7.6vw,118px)] leading-[0.92]" />
          <p className="mt-7 max-w-lg text-[17px] leading-relaxed text-fg-2">{sub}</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link to="/shop?sort=newest" className={btnClass('ink', 'xl', HERO_BTN)}>
              {cta} <ArrowRight className="size-4" aria-hidden />
            </Link>
            <Link to="/shop?sale=1" className={btnClass('outline', 'xl', HERO_BTN)}>
              {t('Προσφορές')}
            </Link>
          </div>
        </div>
        {pics.length > 0 && (
          <div className="relative mx-auto h-[min(62vw,560px)] w-full max-w-[620px]" aria-hidden>
            {pics.map((p, i) => (
              <Link
                key={p.slug}
                to={`/p/${p.slug}`}
                tabIndex={-1}
                className={clsx(
                  'absolute block animate-float overflow-hidden rounded-[28px] bg-surface-2 shadow-[0_40px_80px_-30px_rgb(0_0_0/0.45)] ring-1 ring-black/5',
                  i === 0 && 'top-[4%] left-[22%] z-20 w-[50%] [--tilt:-2deg]',
                  i === 1 && 'top-[30%] left-0 z-10 w-[36%] [--tilt:4deg] [animation-delay:-2s]',
                  i === 2 && 'top-[22%] right-0 z-0 w-[38%] [--tilt:-5deg] [animation-delay:-4s]',
                )}
              >
                <img src={sized(p.image!, i === 0 ? 1024 : 640)} alt="" className="aspect-[4/5] w-full object-cover" />
              </Link>
            ))}
            {pics[0] && (
              <Link
                to={`/p/${pics[0].slug}`}
                tabIndex={-1}
                className="absolute bottom-[6%] left-[16%] z-30 flex max-w-[260px] items-center gap-3 rounded-2xl bg-bg/90 p-3 pr-5 shadow-[0_20px_40px_-20px_rgb(0_0_0/0.4)] ring-1 ring-line backdrop-blur-xl"
              >
                <img src={sized(pics[0].image!, 320)} alt="" className="size-12 rounded-xl object-cover" />
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{pics[0].title}</span>
                  <span className="block text-[13px] text-fg-2 tabular">{money(pics[0].salePrice ?? pics[0].price)}</span>
                </span>
              </Link>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** What the shop promises, running sideways. */
function Promises() {
  const { t } = useT();
  const s = useSettings().data!;
  const items = [
    s.freeShippingOver ? t('Δωρεάν αποστολή από {amount}', { amount: money(s.freeShippingOver) }) : t('Γρήγορη αποστολή'),
    s.paymentMethods.includes('cod') ? t('Αντικαταβολή') : null,
    s.paymentMethods.includes('card') ? t('Ασφαλής πληρωμή με κάρτα') : null,
    t('Πραγματικό απόθεμα, κάθε στιγμή'),
    s.pages?.shipping ? t('Εύκολες επιστροφές') : null,
    s.appearance.announcement || null,
  ].filter(Boolean) as string[];
  return (
    <div className="border-y border-line bg-surface py-4 font-display text-[22px] tracking-[-0.01em] sm:text-[26px]">
      <Marquee items={items} seconds={Math.max(30, items.length * 9)} />
    </div>
  );
}

function CategoryTiles() {
  const { t } = useT();
  const categories = useCategories();
  const tiles = shownCategories(categories.data)
    .filter((c) => c.image)
    .slice(0, 5);
  if (tiles.length < 2) return null;
  return (
    <section className="mx-auto max-w-[1440px] px-4 pt-24 sm:px-6 lg:px-8" aria-labelledby="home-categories">
      <Reveal className="mb-8 flex items-end justify-between gap-4">
        <div>
          <Eyebrow>{t('Κατηγορίες')}</Eyebrow>
          <h2 id="home-categories" className="mt-3 font-display text-[clamp(32px,4.4vw,56px)] leading-none font-light tracking-[-0.025em]">
            {t('Βρείτε το στυλ σας')}
          </h2>
        </div>
      </Reveal>
      <div className={clsx('grid gap-3 sm:gap-4', tiles.length >= 3 ? 'grid-cols-2 lg:grid-cols-4 lg:grid-rows-2' : 'grid-cols-2')}>
        {tiles.map((c, i) => (
          <Reveal key={c.slug} delay={i * 70} className={clsx(tiles.length >= 3 && i === 0 && 'col-span-2 row-span-2 lg:col-span-2', tiles.length === 4 && i === 3 && 'col-span-2 lg:col-span-1')}>
            <Link to={`/c/${c.slug}`} className="group relative block h-full min-h-[220px] overflow-hidden rounded-3xl bg-surface-2 sm:min-h-[280px]">
              <Img src={c.image} alt="" sizes={i === 0 ? '(min-width: 1024px) 50vw, 100vw' : '(min-width: 1024px) 25vw, 50vw'} width={i === 0 ? 1024 : 640} className="absolute inset-0 size-full object-cover transition-transform duration-[1200ms] ease-[var(--ease-out-expo)] group-hover:scale-[1.06]" />
              <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_45%,rgb(0_0_0/0.62))]" aria-hidden />
              <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-5 text-white sm:p-6">
                <div>
                  <p className={clsx('font-display leading-none font-light tracking-[-0.02em] [overflow-wrap:anywhere]', i === 0 ? 'text-[clamp(30px,3.6vw,52px)]' : 'text-[clamp(21px,2.2vw,30px)]')}>{c.name}</p>
                  <p className="mt-2 text-[12.5px] text-white/75">{c.products === 1 ? t('1 προϊόν') : t('{n} προϊόντα', { n: c.products })}</p>
                </div>
                <span className={clsx('size-11 shrink-0 items-center justify-center rounded-full bg-white/15 backdrop-blur-md transition-all duration-500 group-hover:rotate-45 group-hover:bg-white group-hover:text-[#15130f]', i === 0 ? 'flex' : 'hidden sm:flex')}>
                  <ArrowUpRight className="size-5" aria-hidden />
                </span>
              </div>
            </Link>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

/** A row of products that scrolls sideways (arrows on large screens, a swipe on phones). */
function Rail({ title, eyebrow, items, to, id }: { title: string; eyebrow: string; items: Item[]; to: string; id: string }) {
  const { t } = useT();
  const track = useRef<HTMLUListElement>(null);
  const move = (dir: number) => track.current?.scrollBy({ left: dir * track.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <section className="pt-24" aria-labelledby={id}>
      <Reveal className="mx-auto mb-8 flex max-w-[1440px] items-end justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div>
          <Eyebrow className="!text-sale">{eyebrow}</Eyebrow>
          <h2 id={id} className="mt-3 font-display text-[clamp(32px,4.4vw,56px)] leading-none font-light tracking-[-0.025em]">
            {title}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Link to={to} className="mr-2 hidden text-sm font-medium underline-offset-4 hover:underline sm:inline">
            {t('Δείτε όλα')}
          </Link>
          <button type="button" onClick={() => move(-1)} className="hidden size-11 items-center justify-center rounded-full border border-line-strong transition-colors hover:border-fg md:flex" aria-label={t('Προηγούμενα')}>
            <ChevronLeft className="size-5" />
          </button>
          <button type="button" onClick={() => move(1)} className="hidden size-11 items-center justify-center rounded-full border border-line-strong transition-colors hover:border-fg md:flex" aria-label={t('Επόμενα')}>
            <ChevronRight className="size-5" />
          </button>
        </div>
      </Reveal>
      <ul ref={track} className="flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-4 [scrollbar-width:none] sm:scroll-px-6 sm:px-6 lg:scroll-px-[max(2rem,calc((100vw-1440px)/2+2rem))] lg:px-[max(2rem,calc((100vw-1440px)/2+2rem))] [&::-webkit-scrollbar]:hidden">
        {items.map((p) => (
          <li key={p.slug} className="w-[68vw] shrink-0 snap-start sm:w-[42vw] md:w-[30vw] lg:w-[22vw] xl:w-[300px]">
            <ProductCard p={p} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Story() {
  const { t } = useT();
  const s = useSettings().data!;
  const about = s.pages?.about?.trim();
  if (!about) return null;
  const excerpt = about.length > 320 ? `${about.slice(0, 320).replace(/\s+\S*$/, '')}…` : about;
  return (
    <section className="mx-auto max-w-[1440px] px-4 pt-28 sm:px-6 lg:px-8">
      <Reveal className="mx-auto max-w-4xl text-center">
        <Eyebrow>{t('Η ιστορία μας')}</Eyebrow>
        <p className="mt-6 font-display text-[clamp(26px,3.4vw,44px)] leading-[1.18] font-light tracking-[-0.02em] text-balance whitespace-pre-line">“{excerpt}”</p>
        <Link to="/info/about" className="mt-8 inline-flex items-center gap-2 text-sm font-medium underline-offset-4 hover:underline">
          {t('Διαβάστε περισσότερα')} <ArrowRight className="size-4" aria-hidden />
        </Link>
      </Reveal>
    </section>
  );
}

function Trust() {
  const { t } = useT();
  const s = useSettings().data!;
  const items = [
    { icon: Truck, title: s.freeShippingOver ? t('Δωρεάν αποστολή από {amount}', { amount: money(s.freeShippingOver) }) : t('Γρήγορη αποστολή'), text: t('Σε όλη την Ελλάδα, με αριθμό παρακολούθησης.') },
    s.paymentMethods.includes('cod') && { icon: Banknote, title: t('Αντικαταβολή'), text: t('Πληρώνετε όταν παραλάβετε.') },
    { icon: Lock, title: t('Ασφαλείς αγορές'), text: t('Κρυπτογραφημένη σύνδεση· τα στοιχεία κάρτας δεν περνούν από εμάς.') },
    s.pages?.shipping && { icon: RotateCcw, title: t('Εύκολες επιστροφές'), text: t('Δείτε πώς στη σελίδα αποστολών.'), to: '/info/shipping' },
  ].filter(Boolean) as { icon: typeof Truck; title: string; text: string; to?: string }[];
  return (
    <section className="mx-auto max-w-[1440px] px-4 pt-28 sm:px-6 lg:px-8" aria-label={t('Γιατί να ψωνίσετε από εμάς')}>
      <div className={clsx('grid gap-px overflow-hidden rounded-3xl border border-line bg-line', items.length >= 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3')}>
        {items.map((it, i) => (
          <Reveal key={it.title} delay={i * 80} className="bg-surface p-7">
            <it.icon className="size-6 text-accent" strokeWidth={1.6} aria-hidden />
            <p className="mt-5 font-medium">{it.title}</p>
            <p className="mt-1.5 text-sm leading-relaxed text-fg-2">
              {it.text}
              {it.to && (
                <>
                  {' '}
                  <Link to={it.to} className="underline underline-offset-4">
                    {t('Μάθετε περισσότερα')}
                  </Link>
                </>
              )}
            </p>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

function Brands() {
  const { t } = useT();
  const brands = useBrands();
  if ((brands.data?.length ?? 0) < 3) return null;
  return (
    <section className="pt-28" aria-label={t('Μάρκες')}>
      <div className="font-display text-[clamp(28px,3.6vw,48px)] font-light tracking-[-0.02em] text-fg-2">
        <Marquee
          seconds={60}
          items={brands.data!.map((b) => (
            <Link key={b.slug} to={`/brand/${b.slug}`} className="transition-colors hover:text-fg">
              {b.name}
            </Link>
          ))}
        />
      </div>
    </section>
  );
}

export function Home() {
  const { t } = useT();
  const s = useSettings().data!;
  useTitle(s.storeName);
  const latest = useProducts(qs({ sort: 'newest', pageSize: 8, available: 1 }));
  const sale = useProducts(qs({ sale: 1, sort: 'newest', pageSize: 12, available: 1 }));
  const items = latest.data?.items ?? [];
  return (
    <>
      <Hero newest={items} />
      <Promises />
      <CategoryTiles />
      <section className="mx-auto max-w-[1440px] px-4 pt-24 sm:px-6 lg:px-8" aria-labelledby="home-new">
        <Reveal className="mb-8 flex items-end justify-between gap-4">
          <div>
            <Eyebrow>{t('Μόλις ήρθαν')}</Eyebrow>
            <h2 id="home-new" className="mt-3 font-display text-[clamp(32px,4.4vw,56px)] leading-none font-light tracking-[-0.025em]">
              {t('Νέα προϊόντα')}
            </h2>
          </div>
          <Link to="/shop?sort=newest" className="shrink-0 text-sm font-medium underline-offset-4 hover:underline">
            {t('Δείτε όλα')} →
          </Link>
        </Reveal>
        {latest.isLoading ? (
          <GridSkeleton />
        ) : !items.length ? (
          <p className="rounded-3xl border border-dashed border-line-strong py-16 text-center text-fg-2">{t('Σύντομα θα βρείτε εδώ τα προϊόντα μας.')}</p>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 lg:grid-cols-4">
            {items.map((p, i) => (
              <Reveal key={p.slug} delay={(i % 4) * 70}>
                <ProductCard p={p} priority={i < 4} />
              </Reveal>
            ))}
          </div>
        )}
      </section>
      {(sale.data?.items.length ?? 0) > 0 && <Rail id="home-sale" eyebrow={t('Τελευταίες ευκαιρίες')} title={t('Προσφορές')} items={sale.data!.items} to="/shop?sale=1" />}
      <Story />
      <Trust />
      <Brands />
    </>
  );
}

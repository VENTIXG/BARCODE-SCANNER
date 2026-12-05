/**
 * The home page of the "boutique" design: one picture across the whole screen with the title in
 * serif capitals, a band in the shop's colour, two tall pictures (new in, offers), the categories
 * as pictures edge to edge, then the products in tabs.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { Sparkles } from 'lucide-react';
import { qs } from '../../lib/api';
import { money } from '../../lib/format';
import { sized } from '../../lib/images';
import { shownCategories, useCategories, useProducts, useSettings, type Item } from '../data';
import { useT, useTitle } from '../i18n';
import { Img, Reveal } from '../kit';
import { GridSkeleton, ProductCard } from './ProductCard';

/** Buttons on photographs: cream, or a cream outline. */
const onPhoto = (filled: boolean) =>
  clsx(
    'inline-flex h-12 items-center justify-center px-8 text-[13px] font-medium tracking-[0.16em] uppercase transition-colors duration-200 max-sm:h-11 max-sm:px-5 max-sm:text-[12px] max-sm:tracking-[0.12em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cream)]',
    filled ? 'bg-[var(--cream)] text-[#1f1715] hover:bg-white' : 'border border-[var(--cream)]/70 text-[var(--cream)] hover:bg-[var(--cream)]/12',
  );

/** A label in serif capitals spread wide, as on a shop window. */
const Spread = ({ text, className }: { text: string; className?: string }) => (
  <span className={clsx('own-type font-display tracking-[0.32em] uppercase [text-shadow:0_1px_18px_rgb(0_0_0/0.35)]', className)}>{text}</span>
);

function Hero({ newest }: { newest: Item[] }) {
  const { t } = useT();
  const s = useSettings().data!;
  const look = s.appearance;
  const headline = look.headline || t('Νέα σεζόν, νέες αφίξεις');
  const sub = look.subheadline || t('Επιλεγμένα κομμάτια, καλές τιμές και γρήγορη αποστολή σε όλη την Ελλάδα.');
  const cta = look.cta || t('Δείτε τα προϊόντα');
  const hero = s.images.hero;
  const pics = newest.filter((p) => p.image).slice(0, 3);
  return (
    <section className="relative isolate flex min-h-[min(86svh,880px)] items-end overflow-hidden bg-[#1f1715] text-[var(--cream)] max-sm:min-h-[80svh]">
      {hero ? (
        <img
          src={`${hero.url}&w=1600`}
          srcSet={hero.widths.map((w) => `${hero.url}&w=${w} ${w}w`).join(', ')}
          sizes="100vw"
          alt=""
          fetchPriority="high"
          className="absolute inset-0 -z-10 size-full animate-ken-burns object-cover"
        />
      ) : (
        // No home picture yet: the newest products side by side, edge to edge.
        <div className="absolute inset-0 -z-10 grid grid-cols-1 sm:grid-cols-3" aria-hidden>
          {pics.map((p, i) => (
            <img key={p.slug} src={sized(p.image!, 1024)} alt="" className={clsx('size-full animate-ken-burns object-cover', i > 0 && 'max-sm:hidden')} />
          ))}
        </div>
      )}
      <div className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgb(0_0_0/0.1)_0%,rgb(0_0_0/0)_35%,rgb(0_0_0/0.25)_60%,rgb(0_0_0/0.62)_100%)]" aria-hidden />
      <div className="mx-auto w-full max-w-[1100px] px-5 pt-40 pb-9 text-center sm:pb-14">
        <div className="animate-fade-up">
          <p className="text-[11.5px] font-medium tracking-[0.34em] text-[var(--cream)]/85 uppercase max-sm:hidden">{s.storeName}</p>
          <h1 className="own-type mt-4 font-display text-[clamp(32px,5.4vw,80px)] leading-[1.02] tracking-[0.05em] text-balance uppercase [text-shadow:0_2px_30px_rgb(0_0_0/0.3)]">{headline}</h1>
          <p className="mx-auto mt-4 max-w-xl text-[15px] leading-relaxed text-[var(--cream)]/90 max-sm:hidden sm:mt-5">{sub}</p>
          <div className="mt-7 flex justify-center gap-2.5 sm:mt-9 sm:gap-3">
            <Link to="/shop?sort=newest" className={onPhoto(true)}>
              {cta}
            </Link>
            <Link to="/shop?sale=1" className={onPhoto(false)}>
              {t('Προσφορές')}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A band in the shop's colour: the shop's message, or what it promises. */
function Ribbon() {
  const { t } = useT();
  const s = useSettings().data!;
  const title = s.appearance.announcement || (s.freeShippingOver ? t('Δωρεάν αποστολή από {amount}', { amount: money(s.freeShippingOver) }) : t('Γρήγορη αποστολή σε όλη την Ελλάδα'));
  const lines = [s.paymentMethods.includes('cod') ? t('Αντικαταβολή') : null, s.paymentMethods.includes('card') ? t('Ασφαλής πληρωμή με κάρτα') : null, s.pages?.shipping ? t('Εύκολες επιστροφές') : null].filter(Boolean) as string[];
  return (
    <section className="bg-[var(--ink)] px-5 py-12 text-center text-[var(--on-ink)] sm:py-14">
      <Sparkles className="mx-auto size-7 opacity-90" strokeWidth={1.3} aria-hidden />
      <p className="own-type mx-auto mt-5 max-w-3xl font-display text-[clamp(22px,3vw,34px)] leading-tight tracking-[0.06em] text-balance uppercase">{title}</p>
      {lines.length > 0 && <p className="mt-4 text-[12px] font-medium tracking-[0.2em] uppercase opacity-80">{lines.join('  ·  ')}</p>}
    </section>
  );
}

/** Two tall pictures side by side: what is new, and what is on offer. */
function Campaigns({ newest, sale }: { newest: Item[]; sale: Item[] }) {
  const { t } = useT();
  // Two different pictures: a new product not on offer, and an offer.
  const fresh = newest.filter((p) => p.image && !p.salePrice);
  const first = fresh[1] ?? fresh[0] ?? newest.find((p) => p.image);
  const tiles = [
    { label: t('Νέες αφίξεις'), to: '/shop?sort=newest', image: first?.image },
    { label: t('Προσφορές'), to: '/shop?sale=1', image: sale.find((p) => p.image && p.slug !== first?.slug)?.image },
  ].filter((x) => x.image);
  if (!tiles.length) return null;
  return (
    <section className={clsx('grid gap-0.5', tiles.length > 1 && 'sm:grid-cols-2')} aria-label={t('Συλλογές')}>
      {tiles.map((x) => (
        <Link key={x.to} to={x.to} className="group relative block aspect-[4/5] overflow-hidden bg-surface-2 sm:aspect-[3/4] lg:aspect-[4/5]">
          <Img src={x.image} alt="" sizes="(min-width: 640px) 50vw, 100vw" width={1024} className="absolute inset-0 size-full object-cover transition-transform duration-[1400ms] ease-[var(--ease-out-expo)] group-hover:scale-[1.04]" />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_40%,rgb(0_0_0/0.45))]" aria-hidden />
          <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-4 p-8 text-[var(--cream)] sm:p-12">
            <Spread text={x.label} className="text-center text-[clamp(22px,2.6vw,34px)]" />
            <span className="border-b border-[var(--cream)]/70 pb-1 text-[12px] font-medium tracking-[0.2em] uppercase transition-colors group-hover:border-[var(--cream)]">{t('Αγοράστε τώρα')}</span>
          </div>
        </Link>
      ))}
    </section>
  );
}

/** The categories as pictures, edge to edge, each name in the middle. */
function CategoryWall() {
  const { t } = useT();
  const categories = useCategories();
  const tiles = shownCategories(categories.data)
    .filter((c) => c.image)
    .slice(0, 8);
  if (tiles.length < 2) return null;
  // Rows of 2 on phones and 4 on large screens; an odd last one spans the row.
  const n = tiles.length;
  const cols = n % 4 === 0 ? 'lg:grid-cols-4' : n % 3 === 0 ? 'lg:grid-cols-3' : n === 5 ? 'lg:grid-cols-5' : n === 2 ? 'lg:grid-cols-2' : 'lg:grid-cols-4';
  return (
    <section className="mt-0.5" aria-labelledby="boutique-categories">
      <h2 id="boutique-categories" className="sr-only">
        {t('Κατηγορίες')}
      </h2>
      <div className={clsx('grid grid-cols-2 gap-0.5', cols)}>
        {tiles.map((c, i) => (
          <Link key={c.slug} to={`/c/${c.slug}`} className={clsx('group relative block aspect-[3/4] overflow-hidden bg-surface-2', tiles.length % 2 === 1 && i === tiles.length - 1 && 'col-span-2 aspect-[3/2] lg:col-span-1 lg:aspect-[3/4]')}>
            <Img src={c.image} alt="" sizes="(min-width: 1024px) 25vw, 50vw" width={1024} className="absolute inset-0 size-full object-cover transition-transform duration-[1400ms] ease-[var(--ease-out-expo)] group-hover:scale-[1.05]" />
            <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_45%,rgb(0_0_0/0.55))] transition-opacity duration-500 group-hover:opacity-90" aria-hidden />
            <div className="absolute inset-x-0 bottom-0 flex justify-center p-4 pb-6 text-center text-[var(--cream)] sm:pb-9">
              <Spread text={c.name} className="text-[clamp(14px,1.6vw,21px)] max-sm:tracking-[0.18em] [overflow-wrap:anywhere]" />
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** The products in tabs: new in, offers, and under a price. */
function Edit({ newest, sale, loading }: { newest: Item[]; sale: Item[]; loading: boolean }) {
  const { t } = useT();
  const under = 50;
  const cheap = useProducts(qs({ maxPrice: under, sort: 'newest', pageSize: 8, available: 1 }));
  const tabs = [
    { key: 'new', label: t('Νέες αφίξεις'), items: newest, to: '/shop?sort=newest' },
    { key: 'sale', label: t('Προσφορές'), items: sale.slice(0, 8), to: '/shop?sale=1' },
    { key: 'under', label: t('Έως {amount}', { amount: money(under) }), items: cheap.data?.items ?? [], to: `/shop?max=${under}` },
  ].filter((x) => x.key === 'new' || x.items.length > 0);
  const [active, setActive] = useState('new');
  const tab = tabs.find((x) => x.key === active) ?? tabs[0];
  return (
    <section className="mx-auto max-w-[1440px] px-4 pt-20 sm:px-6 lg:px-8 lg:pt-28" aria-labelledby="boutique-edit">
      <Reveal className="text-center">
        <h2 id="boutique-edit" className="font-display text-[clamp(28px,3.6vw,46px)] leading-none">
          {t('Η νέα σεζόν')}
        </h2>
        <p className="mx-auto mt-4 max-w-md text-[15px] text-fg-2">{t('Κομμάτια για κάθε στιγμή, που θα φοράτε ξανά και ξανά.')}</p>
        <div className="mt-8 flex flex-wrap justify-center gap-2" role="tablist" aria-label={t('Προϊόντα')}>
          {tabs.map((x) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              aria-selected={x.key === tab.key}
              onClick={() => setActive(x.key)}
              className={clsx(
                'h-11 border px-5 text-[12.5px] font-medium tracking-[0.12em] uppercase transition-colors',
                x.key === tab.key ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--on-ink)]' : 'border-line-strong text-fg-2 hover:border-fg hover:text-fg',
              )}
            >
              {x.label}
            </button>
          ))}
        </div>
      </Reveal>
      <div className="mt-10" role="tabpanel" aria-label={tab.label}>
        {loading ? (
          <GridSkeleton />
        ) : !tab.items.length ? (
          <p className="border border-dashed border-line-strong py-16 text-center text-fg-2">{t('Σύντομα θα βρείτε εδώ τα προϊόντα μας.')}</p>
        ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-10 sm:gap-x-4 md:grid-cols-3 lg:grid-cols-4">
            {tab.items.map((p, i) => (
              <ProductCard key={p.slug} p={p} priority={i < 4} />
            ))}
          </div>
        )}
      </div>
      <div className="mt-12 text-center">
        <Link to={tab.to} className="inline-flex h-12 items-center justify-center border border-fg px-10 text-[12.5px] font-medium tracking-[0.16em] uppercase transition-colors hover:bg-fg hover:text-bg">
          {t('Δείτε όλα')}
        </Link>
      </div>
    </section>
  );
}

function About() {
  const { t } = useT();
  const s = useSettings().data!;
  const about = s.pages?.about?.trim();
  if (!about) return null;
  const excerpt = about.length > 520 ? `${about.slice(0, 520).replace(/\s+\S*$/, '')}…` : about;
  return (
    <section className="mx-auto max-w-3xl px-5 pt-24 text-center lg:pt-32">
      <Reveal>
        <h2 className="text-[13px] font-semibold tracking-[0.24em] uppercase">{t('Ποιοι είμαστε')}</h2>
        <p className="mt-6 text-[15.5px] leading-[1.9] whitespace-pre-line text-fg-2">{excerpt}</p>
        <Link to="/info/about" className="mt-6 inline-block border-b border-fg/40 pb-0.5 text-[12px] font-medium tracking-[0.16em] uppercase hover:border-fg">
          {t('Διαβάστε περισσότερα')}
        </Link>
      </Reveal>
    </section>
  );
}

/** The shop's Instagram, when there is one. */
function Follow() {
  const { t } = useT();
  const s = useSettings().data!;
  const url = s.appearance.instagram;
  if (!url) return null;
  const handle = new URL(url).pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
  return (
    <section className="mx-auto mt-20 max-w-[1440px] px-4 text-center sm:px-6 lg:px-8">
      <a href={url} target="_blank" rel="noopener noreferrer" className="group inline-block">
        <span className="block text-[12px] font-medium tracking-[0.24em] text-muted uppercase">{t('Ακολουθήστε μας')}</span>
        <span className="own-type mt-3 block font-display text-[clamp(26px,3.4vw,44px)] tracking-[0.06em] transition-colors group-hover:text-accent">@{handle || s.storeName}</span>
      </a>
    </section>
  );
}

export function BoutiqueHome() {
  const s = useSettings().data!;
  useTitle(s.storeName);
  const latest = useProducts(qs({ sort: 'newest', pageSize: 8, available: 1 }));
  const sale = useProducts(qs({ sale: 1, sort: 'newest', pageSize: 12, available: 1 }));
  const newest = latest.data?.items ?? [];
  const offers = sale.data?.items ?? [];
  return (
    <>
      <Hero newest={newest} />
      <Ribbon />
      <Campaigns newest={newest} sale={offers} />
      <CategoryWall />
      <Edit newest={newest} sale={offers} loading={latest.isLoading} />
      <About />
      <Follow />
    </>
  );
}

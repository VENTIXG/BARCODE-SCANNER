import { useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowUpRight, ChevronDown, Heart, Menu, Moon, Search, ShoppingBag, Sun, User } from 'lucide-react';
import { money } from '../../lib/format';
import { sized } from '../../lib/images';
import { shownCategories, useCart, useCategories, useMe, useSettings, type Category } from '../data';
import { useT, type Lang } from '../i18n';
import { Drawer, IconBtn } from '../kit';
import { useThemeChoice } from '../theme';
import { useUi } from '../ui-state';
import { useWishlist } from '../wishlist';
import { INFO } from './Footer';

/** The shop's logo, or its name in the display face. */
export function Logo({ className, light }: { className?: string; light?: boolean }) {
  const s = useSettings().data!;
  const logo = s.images.logo;
  if (logo)
    return (
      <img
        src={logo.url}
        alt={s.storeName}
        width={logo.width}
        height={logo.height}
        className={clsx('h-8 w-auto max-w-[180px] object-contain sm:h-9', light ? 'brightness-0 invert' : 'dark:brightness-0 dark:invert', className)}
      />
    );
  return <span className={clsx('font-display text-[26px] leading-none font-normal tracking-[-0.03em] whitespace-nowrap', className)}>{s.storeName}</span>;
}

/** A line above the header: the shop's message, free shipping, cash on delivery; one at a time. */
export function Announcement() {
  const s = useSettings().data!;
  const { t } = useT();
  const messages = [
    s.appearance.announcement,
    s.freeShippingOver ? t('Δωρεάν αποστολή για αγορές άνω των {amount}', { amount: money(s.freeShippingOver) }) : '',
    s.paymentMethods.includes('cod') ? t('Πληρωμή και με αντικαταβολή') : '',
  ].filter(Boolean);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (messages.length < 2) return;
    const id = setInterval(() => setI((n) => (n + 1) % messages.length), 4500);
    return () => clearInterval(id);
  }, [messages.length]);
  if (!messages.length) return null;
  return (
    <div className="relative z-40 bg-brand text-[12.5px] font-medium tracking-[0.01em] text-[var(--brand-contrast)]">
      <div className="mx-auto flex h-9 max-w-[1440px] items-center justify-center overflow-hidden px-4">
        <p key={i} className="animate-fade-up truncate text-center" aria-live="polite">
          {messages[i % messages.length]}
        </p>
      </div>
    </div>
  );
}

function useScrolled(px = 12) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > px);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [px]);
  return scrolled;
}

/** `display` decides how it shows (e.g. 'hidden sm:inline-flex'): two display classes would clash. */
export function LangSwitch({ className, display = 'inline-flex', light }: { className?: string; display?: string; light?: boolean }) {
  const { lang, setLang, t } = useT();
  const other: Lang = lang === 'el' ? 'en' : 'el';
  return (
    <button
      type="button"
      onClick={() => setLang(other)}
      className={clsx('h-10 items-center rounded-[var(--radius-btn)] px-3 text-[12px] font-semibold tracking-[0.12em] transition-colors', light ? 'text-white hover:bg-white/12' : 'hover:bg-fg/6', display, className)}
      aria-label={t('Γλώσσα: {lang}', { lang: other === 'en' ? 'English' : 'Ελληνικά' })}
      lang={other}
    >
      {other === 'en' ? 'EN' : 'ΕΛ'}
    </button>
  );
}

export function ThemeSwitch({ className }: { className?: string }) {
  const { t } = useT();
  const [, setMode] = useThemeChoice();
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
  const [isDark, setIsDark] = useState(dark);
  return (
    <button
      type="button"
      className={clsx('inline-flex h-10 items-center gap-2 rounded-[var(--radius-btn)] px-3 text-sm transition-colors hover:bg-fg/6', className)}
      onClick={() => {
        setMode(isDark ? 'light' : 'dark');
        setIsDark(!isDark);
      }}
    >
      {isDark ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
      {isDark ? t('Φωτεινό θέμα') : t('Σκοτεινό θέμα')}
    </button>
  );
}

/** The favourites, with how many there are. */
export function WishlistLink({ light, className }: { light?: boolean; className?: string }) {
  const { t } = useT();
  const { list } = useWishlist();
  return (
    <Link
      to="/wishlist"
      aria-label={t('Αγαπημένα, {n}', { n: list.length })}
      title={t('Αγαπημένα')}
      className={clsx('relative inline-flex size-10 items-center justify-center rounded-full transition-colors', light ? 'text-white hover:bg-white/12' : 'hover:bg-fg/6', className)}
    >
      <Heart className="size-[20px]" strokeWidth={1.6} />
      {list.length > 0 && (
        <span key={list.length} className="absolute -top-0.5 -right-0.5 flex h-[18px] min-w-[18px] animate-pop items-center justify-center rounded-full bg-accent px-1 text-[10.5px] font-semibold text-on-accent tabular">
          {list.length}
        </span>
      )}
    </Link>
  );
}

export function CartButton({ light }: { light?: boolean }) {
  const { t } = useT();
  const ui = useUi();
  const cart = useCart();
  const count = cart.data?.lines.reduce((a, l) => a + l.quantity, 0) ?? 0;
  return (
    <IconBtn label={t('Καλάθι, {n} τεμάχια', { n: count })} onClick={() => ui.open('cart')} light={light}>
      <ShoppingBag className="size-[21px]" strokeWidth={1.6} />
      {count > 0 && (
        <span key={count} className="absolute -top-0.5 -right-0.5 flex h-[18px] min-w-[18px] animate-pop items-center justify-center rounded-full bg-accent px-1 text-[10.5px] font-semibold text-on-accent tabular">
          {count}
        </span>
      )}
    </IconBtn>
  );
}

/** Subcategories under a top category, opened by pointer or keyboard. */
export function MegaItem({ c, children: kids, light, boutique }: { c: Category; children: Category[]; light?: boolean; boutique?: boolean }) {
  const { t } = useT();
  const link = ({ isActive }: { isActive: boolean }) =>
    clsx(
      'relative inline-flex items-center gap-1 transition-colors',
      boutique ? 'h-12 text-[12.5px] font-medium tracking-[0.14em] uppercase' : 'h-16 text-[13.5px] font-medium',
      light ? (isActive ? 'text-white' : 'text-white/85 hover:text-white') : isActive ? 'text-fg' : 'text-fg-2 hover:text-fg',
    );
  if (!kids.length)
    return (
      <NavLink to={`/c/${c.slug}`} className={link}>
        {c.name}
      </NavLink>
    );
  return (
    <div className="group/mega">
      <NavLink to={`/c/${c.slug}`} className={link} aria-haspopup="true">
        {c.name}
        <ChevronDown className="size-3.5 opacity-60 transition-transform group-hover/mega:rotate-180" aria-hidden />
      </NavLink>
      <div className="invisible absolute inset-x-0 top-full -translate-y-1 border-y border-line bg-bg opacity-0 shadow-[0_30px_60px_-30px_rgb(0_0_0/0.25)] transition-all duration-300 group-focus-within/mega:visible group-focus-within/mega:translate-y-0 group-focus-within/mega:opacity-100 group-hover/mega:visible group-hover/mega:translate-y-0 group-hover/mega:opacity-100">
        <div className="mx-auto grid max-w-[1440px] grid-cols-[1fr_320px] gap-10 px-8 py-10 text-fg">
          <div>
            <p className="mb-5 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{c.name}</p>
            <ul className="grid grid-cols-3 gap-x-8 gap-y-3">
              {kids.map((k) => (
                <li key={k.slug}>
                  <Link to={`/c/${k.slug}`} className="font-display text-xl tracking-[-0.01em] transition-colors hover:text-accent">
                    {k.name}
                  </Link>
                </li>
              ))}
              <li>
                <Link to={`/c/${c.slug}`} className="inline-flex items-center gap-1 text-sm font-medium text-fg-2 underline-offset-4 hover:text-fg hover:underline">
                  {t('Όλα: {name}', { name: c.name })} <ArrowUpRight className="size-3.5" />
                </Link>
              </li>
            </ul>
          </div>
          {c.image && (
            <Link to={`/c/${c.slug}`} className="group/img relative block aspect-[4/3] overflow-hidden rounded-2xl bg-surface-2">
              <img src={sized(c.image, 640)} alt="" loading="lazy" className="size-full object-cover transition-transform duration-700 group-hover/img:scale-105" />
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent p-4 text-sm font-medium text-white">{t('Δείτε όλα')} →</span>
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

export function Header({ overlay, minimal }: { overlay?: boolean; minimal?: boolean }) {
  const { t } = useT();
  const ui = useUi();
  const categories = useCategories();
  const scrolled = useScrolled();
  const light = overlay && !scrolled;
  const top = shownCategories(categories.data).slice(0, 6);
  const kidsOf = (c: Category) => (categories.data ?? []).filter((k) => k.parent_id === c.id && k.products > 0);
  // "/" opens the search, as on many sites.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(el.tagName) && !el.isContentEditable) {
        e.preventDefault();
        ui.open('search');
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [ui]);
  return (
    <header
      className={clsx(
        'sticky top-0 z-30 transition-[background-color,box-shadow,color,backdrop-filter] duration-300',
        light ? 'bg-transparent text-white' : 'bg-bg/86 text-fg backdrop-blur-xl backdrop-saturate-150',
        !light && scrolled && 'shadow-[0_1px_0_0_var(--color-line)]',
        overlay && '-mb-16',
      )}
    >
      <div className="relative mx-auto grid h-16 max-w-[1440px] grid-cols-[1fr_auto_1fr] items-center gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-1">
          {!minimal && (
            <IconBtn label={t('Μενού')} onClick={() => ui.open('menu')} className="-ml-2 lg:hidden" light={light}>
              <Menu className="size-[22px]" strokeWidth={1.6} />
            </IconBtn>
          )}
          {!minimal && (
            <nav className="hidden items-center gap-7 lg:flex" aria-label={t('Κατηγορίες')}>
              <NavLink to="/shop" end className={({ isActive }) => clsx('inline-flex h-16 items-center text-[13.5px] font-medium transition-colors', isActive ? (light ? 'text-white' : 'text-fg') : light ? 'text-white/85 hover:text-white' : 'text-fg-2 hover:text-fg')}>
                {t('Όλα')}
              </NavLink>
              {top.map((c) => (
                <MegaItem key={c.slug} c={c} light={light}>
                  {kidsOf(c)}
                </MegaItem>
              ))}
            </nav>
          )}
        </div>
        <Link to="/" className="flex items-center justify-self-center" aria-label={t('Αρχική σελίδα')}>
          <Logo light={light} />
        </Link>
        <div className="flex items-center justify-end gap-0.5">
          {minimal ? (
            <Link to="/cart" className={clsx('text-sm font-medium underline-offset-4 hover:underline', light ? 'text-white' : 'text-fg-2')}>
              {t('Πίσω στο καλάθι')}
            </Link>
          ) : (
            <>
              <LangSwitch display="hidden sm:inline-flex" light={light} />
              <IconBtn label={t('Αναζήτηση')} onClick={() => ui.open('search')} light={light}>
                <Search className="size-[20px]" strokeWidth={1.6} />
              </IconBtn>
              <Link
                to="/account"
                aria-label={t('Ο λογαριασμός μου')}
                title={t('Ο λογαριασμός μου')}
                className={clsx('hidden size-10 items-center justify-center rounded-full transition-colors sm:inline-flex', light ? 'text-white hover:bg-white/12' : 'hover:bg-fg/6')}
              >
                <User className="size-[20px]" strokeWidth={1.6} />
              </Link>
              <WishlistLink light={light} className="max-sm:hidden" />
              <CartButton light={light} />
            </>
          )}
        </div>
      </div>
    </header>
  );
}

/** The menu on phones: categories (with their subcategories), account, help pages, language, theme. */
export function MenuSheet() {
  const { t } = useT();
  const ui = useUi();
  const s = useSettings().data!;
  const me = useMe(ui.panel === 'menu');
  const categories = useCategories();
  const [openCat, setOpenCat] = useState<string | null>(null);
  const top = shownCategories(categories.data);
  const kidsOf = (c: Category) => (categories.data ?? []).filter((k) => k.parent_id === c.id && k.products > 0);
  return (
    <Drawer open={ui.panel === 'menu'} onClose={ui.close} title={t('Μενού')} side="left">
      <nav className="px-5 pb-8" aria-label={t('Κατηγορίες')}>
        <ul className="divide-y divide-line border-y border-line">
          <li>
            <Link to="/shop" className="flex items-center justify-between py-4 font-display text-[22px] tracking-[-0.01em]">
              {t('Όλα τα προϊόντα')}
            </Link>
          </li>
          {top.map((c) => {
            const kids = kidsOf(c);
            const isOpen = openCat === c.slug;
            return (
              <li key={c.slug}>
                {kids.length ? (
                  <>
                    <button type="button" className="flex w-full items-center justify-between py-4 text-left font-display text-[22px] tracking-[-0.01em]" aria-expanded={isOpen} onClick={() => setOpenCat(isOpen ? null : c.slug)}>
                      {c.name}
                      <ChevronDown className={clsx('size-5 text-muted transition-transform duration-300', isOpen && 'rotate-180')} aria-hidden />
                    </button>
                    <div className={clsx('grid transition-[grid-template-rows] duration-300', isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
                      <ul className="overflow-hidden">
                        {[...kids, { ...c, name: t('Όλα: {name}', { name: c.name }) }].map((k) => (
                          <li key={k.slug + k.name}>
                            <Link to={`/c/${k.slug}`} className="block py-2 pl-3 text-[15px] text-fg-2 hover:text-fg" tabIndex={isOpen ? 0 : -1}>
                              {k.name}
                            </Link>
                          </li>
                        ))}
                        <li className="h-3" />
                      </ul>
                    </div>
                  </>
                ) : (
                  <Link to={`/c/${c.slug}`} className="block py-4 font-display text-[22px] tracking-[-0.01em]">
                    {c.name}
                  </Link>
                )}
              </li>
            );
          })}
          <li>
            <Link to="/shop?sale=1" className="block py-4 font-display text-[22px] tracking-[-0.01em] text-sale">
              {t('Προσφορές')}
            </Link>
          </li>
        </ul>
        <ul className="mt-6 space-y-1 text-[15px]">
          <li>
            <Link to="/account" className="flex items-center gap-3 py-2">
              <User className="size-4 text-muted" aria-hidden /> {me.data ? t('Ο λογαριασμός μου') : t('Σύνδεση / Εγγραφή')}
            </Link>
          </li>
          <li>
            <Link to="/wishlist" className="flex items-center gap-3 py-2">
              <Heart className="size-4 text-muted" aria-hidden /> {t('Αγαπημένα')}
            </Link>
          </li>
          {INFO.filter(([k]) => s.pages?.[k]).map(([k, label]) => (
            <li key={k}>
              <Link to={`/info/${k}`} className="block py-2 text-fg-2">
                {t(label)}
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-5">
          <LangSwitch className="border border-line" />
          <ThemeSwitch className="border border-line" />
        </div>
      </nav>
    </Drawer>
  );
}

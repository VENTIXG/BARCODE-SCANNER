/**
 * The "boutique" design's frame (Appearance → Design): a fashion house's header with the name in
 * spaced serif capitals and the categories underneath, peach offer bands, and a footer with
 * folding link groups on phones. Everything else (drawers, pages) follows the design's tokens.
 */
import { useEffect, useId, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { Banknote, ChevronDown, CreditCard, Landmark, Mail, Menu, RotateCcw, Search, ShieldCheck, Truck, User } from 'lucide-react';
import { money } from '../../lib/format';
import { shownCategories, useCategories, useSettings, type Category } from '../data';
import { useT } from '../i18n';
import { IconBtn } from '../kit';
import { useUi } from '../ui-state';
import { INFO } from './Footer';
import { CartButton, LangSwitch, MegaItem, ThemeSwitch, WishlistLink } from './Header';
import { FacebookIcon, InstagramIcon, TikTokIcon } from './SocialIcons';

/** The shop's logo, or its name in widely spaced serif capitals. */
export function Wordmark({ className, light }: { className?: string; light?: boolean }) {
  const s = useSettings().data!;
  const logo = s.images.logo;
  if (logo)
    return (
      <img
        src={logo.url}
        alt={s.storeName}
        width={logo.width}
        height={logo.height}
        className={clsx('h-8 w-auto max-w-[200px] object-contain sm:h-10', light ? 'brightness-0 invert' : 'dark:brightness-0 dark:invert', className)}
      />
    );
  return <span className={clsx('font-display text-[19px] leading-none tracking-[0.3em] whitespace-nowrap uppercase sm:text-[26px]', className)}>{s.storeName}</span>;
}

/**
 * Offer bands under the header: the shop's own message, then free shipping and cash on delivery
 * in turn. The home page shows the shop's message large, in its own band, so not here too.
 */
export function PromoBars({ home }: { home?: boolean }) {
  const s = useSettings().data!;
  const { t } = useT();
  const rest = [
    s.freeShippingOver ? t('Δωρεάν αποστολή για αγορές άνω των {amount}', { amount: money(s.freeShippingOver) }) : '',
    s.paymentMethods.includes('cod') ? t('Πληρωμή και με αντικαταβολή') : '',
  ].filter(Boolean);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (rest.length < 2) return;
    const id = setInterval(() => setI((n) => (n + 1) % rest.length), 4500);
    return () => clearInterval(id);
  }, [rest.length]);
  const own = home ? '' : s.appearance.announcement;
  if (!own && !rest.length) return null;
  const band = 'flex min-h-9 items-center justify-center px-4 py-2 text-center text-[12.5px] leading-snug font-medium tracking-[0.12em] text-fg uppercase';
  return (
    <div>
      {own && <p className={clsx(band, 'bg-[var(--promo-1)]')}>{own}</p>}
      {rest.length > 0 && (
        <p key={i} className={clsx(band, 'bg-[var(--promo-2)]')} aria-live="polite">
          <span className="animate-fade-up">{rest[i % rest.length]}</span>
        </p>
      )}
    </div>
  );
}

export function BoutiqueHeader({ minimal }: { minimal?: boolean }) {
  const { t } = useT();
  const ui = useUi();
  const categories = useCategories();
  const top = shownCategories(categories.data).slice(0, 7);
  const kidsOf = (c: Category) => (categories.data ?? []).filter((k) => k.parent_id === c.id && k.products > 0);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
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
  const navLink = ({ isActive }: { isActive: boolean }) => clsx('inline-flex h-12 items-center text-[12.5px] font-medium tracking-[0.14em] uppercase transition-colors', isActive ? 'text-fg' : 'text-fg-2 hover:text-fg');
  return (
    <header className={clsx('sticky top-0 z-30 bg-bg/95 backdrop-blur-xl transition-shadow duration-300', scrolled ? 'shadow-[0_1px_0_0_var(--color-line)]' : 'border-b border-line')}>
      <div className="relative mx-auto grid h-16 max-w-[1440px] grid-cols-[auto_1fr_auto] items-center gap-2 px-3 sm:px-6 lg:h-20 lg:grid-cols-[1fr_auto_1fr] lg:px-8">
        <div className="flex items-center gap-1">
          {!minimal && (
            <IconBtn label={t('Μενού')} onClick={() => ui.open('menu')} className="lg:hidden">
              <Menu className="size-[22px]" strokeWidth={1.5} />
            </IconBtn>
          )}
          {!minimal && (
            <button
              type="button"
              onClick={() => ui.open('search')}
              className="hidden h-10 w-60 items-center gap-2.5 border-b border-line-strong px-1 text-[13px] tracking-[0.06em] text-muted transition-colors hover:border-fg hover:text-fg lg:flex"
            >
              <Search className="size-4" strokeWidth={1.6} aria-hidden /> {t('Αναζήτηση')}
            </button>
          )}
        </div>
        <Link to="/" className="flex min-w-0 items-center max-lg:pl-1 lg:justify-self-center" aria-label={t('Αρχική σελίδα')}>
          <Wordmark />
        </Link>
        <div className="flex items-center justify-end">
          {minimal ? (
            <Link to="/cart" className="text-[12.5px] font-medium tracking-[0.12em] text-fg-2 uppercase underline-offset-4 hover:underline">
              {t('Πίσω στο καλάθι')}
            </Link>
          ) : (
            <>
              <LangSwitch display="hidden lg:inline-flex" />
              <IconBtn label={t('Αναζήτηση')} onClick={() => ui.open('search')} className="lg:hidden">
                <Search className="size-[20px]" strokeWidth={1.6} />
              </IconBtn>
              <Link to="/account" aria-label={t('Ο λογαριασμός μου')} title={t('Ο λογαριασμός μου')} className="hidden size-10 items-center justify-center rounded-full transition-colors hover:bg-fg/6 sm:inline-flex">
                <User className="size-[20px]" strokeWidth={1.6} />
              </Link>
              <WishlistLink />
              <CartButton />
            </>
          )}
        </div>
      </div>
      {!minimal && (
        <nav className="mx-auto hidden max-w-[1440px] items-center justify-center gap-8 px-8 lg:flex" aria-label={t('Κατηγορίες')}>
          <NavLink to="/shop?sort=newest" className={navLink}>
            {t('Νέα')}
          </NavLink>
          {top.map((c) => (
            <MegaItem key={c.slug} c={c} boutique>
              {kidsOf(c)}
            </MegaItem>
          ))}
          <NavLink to="/shop?sale=1" className="inline-flex h-12 items-center text-[12.5px] font-semibold tracking-[0.14em] text-sale uppercase">
            {t('Προσφορές')}
          </NavLink>
        </nav>
      )}
    </header>
  );
}

/** A group of footer links: a column on large screens, a fold on phones. */
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="border-b border-line lg:border-0">
      <h2>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={id}
          className="flex w-full items-center justify-between py-4 text-left text-[12.5px] font-semibold tracking-[0.16em] uppercase lg:pointer-events-none lg:pb-5"
        >
          {title}
          <ChevronDown className={clsx('size-4 transition-transform duration-300 lg:hidden', open && 'rotate-180')} strokeWidth={1.6} aria-hidden />
        </button>
      </h2>
      <ul id={id} className={clsx('space-y-3 pb-5 text-[14px] text-fg-2 lg:block', open ? 'block' : 'hidden')}>
        {children}
      </ul>
    </div>
  );
}

export function BoutiqueFooter() {
  const { t } = useT();
  const s = useSettings().data!;
  const categories = useCategories();
  const top = shownCategories(categories.data).slice(0, 6);
  const look = s.appearance;
  const pay = { card: [CreditCard, 'Κάρτα'], bank_transfer: [Landmark, 'Τραπεζική κατάθεση'], cod: [Banknote, 'Αντικαταβολή'] } as const;
  const promises = [
    { icon: Truck, text: s.freeShippingOver ? t('Δωρεάν αποστολή από {amount}', { amount: money(s.freeShippingOver) }) : t('Γρήγορη αποστολή') },
    s.paymentMethods.includes('cod') && { icon: Banknote, text: t('Αντικαταβολή') },
    s.pages?.shipping && { icon: RotateCcw, text: t('Εύκολες επιστροφές') },
    { icon: ShieldCheck, text: t('Ασφαλείς αγορές') },
  ].filter(Boolean) as { icon: typeof Truck; text: string }[];
  const social = [
    look.instagram && { href: look.instagram, label: 'Instagram', icon: <InstagramIcon /> },
    look.facebook && { href: look.facebook, label: 'Facebook', icon: <FacebookIcon /> },
    look.tiktok && { href: look.tiktok, label: 'TikTok', icon: <TikTokIcon /> },
  ].filter(Boolean) as { href: string; label: string; icon: React.ReactNode }[];
  // Gaps between groups on large screens only; the folds sit edge to edge on phones.
  const link = 'transition-colors hover:text-fg';
  return (
    <footer className="mt-20 bg-surface">
      <div className="border-y border-line bg-surface-2">
        <ul className="mx-auto grid max-w-[1440px] grid-cols-2 gap-px px-4 sm:px-6 lg:grid-cols-4 lg:px-8">
          {promises.map((p) => (
            <li key={p.text} className="flex items-center justify-center gap-3 px-2 py-5 text-center text-[12px] font-medium tracking-[0.12em] uppercase">
              <p.icon className="size-[18px] shrink-0 text-accent" strokeWidth={1.5} aria-hidden />
              {p.text}
            </li>
          ))}
        </ul>
      </div>
      <div className="mx-auto max-w-[1440px] px-4 pt-12 sm:px-6 lg:px-8">
        <div className="text-center">
          <Wordmark />
          {(s.storeEmail || social.length > 0) && (
            <div className="mt-7 flex flex-col items-center gap-5">
              {s.storeEmail && (
                <a href={`mailto:${s.storeEmail}`} className="inline-flex items-center gap-2 text-sm text-fg-2 underline-offset-4 hover:text-fg hover:underline">
                  <Mail className="size-4" aria-hidden /> {s.storeEmail}
                </a>
              )}
              {social.length > 0 && (
                <div className="flex items-center gap-2">
                  {social.map((x) => (
                    <a key={x.label} href={x.href} target="_blank" rel="noopener noreferrer" aria-label={x.label} title={x.label} className="inline-flex size-11 items-center justify-center text-fg transition-colors hover:text-accent">
                      {x.icon}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="mt-10 grid border-t border-line lg:mt-14 lg:grid-cols-4 lg:gap-10 lg:border-0 lg:pt-2">
          <Group title={t('Κατάστημα')}>
            <li>
              <Link to="/shop?sort=newest" className={link}>
                {t('Νέες αφίξεις')}
              </Link>
            </li>
            {top.map((c) => (
              <li key={c.slug}>
                <Link to={`/c/${c.slug}`} className={link}>
                  {c.name}
                </Link>
              </li>
            ))}
            <li>
              <Link to="/shop?sale=1" className={link}>
                {t('Προσφορές')}
              </Link>
            </li>
          </Group>
          <Group title={t('Εξυπηρέτηση')}>
            {INFO.filter(([k]) => s.pages?.[k]).map(([k, label]) => (
              <li key={k}>
                <Link to={`/info/${k}`} className={link}>
                  {t(label)}
                </Link>
              </li>
            ))}
          </Group>
          <Group title={t('Ο λογαριασμός μου')}>
            <li>
              <Link to="/account" className={link}>
                {t('Σύνδεση / Εγγραφή')}
              </Link>
            </li>
            <li>
              <Link to="/account" className={link}>
                {t('Οι παραγγελίες μου')}
              </Link>
            </li>
            <li>
              <Link to="/wishlist" className={link}>
                {t('Αγαπημένα')}
              </Link>
            </li>
            <li>
              <Link to="/cart" className={link}>
                {t('Καλάθι')}
              </Link>
            </li>
          </Group>
          <Group title={t('Πληρωμή')}>
            {s.paymentMethods.map((m) => {
              const [Icon, label] = pay[m];
              return (
                <li key={m} className="flex items-center gap-2">
                  <Icon className="size-4 text-muted" strokeWidth={1.6} aria-hidden /> {t(label)}
                </li>
              );
            })}
          </Group>
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-2 lg:mt-4">
          <LangSwitch className="border border-line" />
          <ThemeSwitch className="border border-line" />
        </div>
        <p className="mt-8 border-t border-line py-7 text-center text-[11.5px] tracking-[0.14em] text-muted uppercase">
          © {new Date().getFullYear()} {s.storeName} · {t('Οι τιμές περιλαμβάνουν ΦΠΑ.')}
        </p>
      </div>
    </footer>
  );
}

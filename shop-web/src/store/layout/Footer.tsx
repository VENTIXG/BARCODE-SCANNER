import { Link } from 'react-router-dom';
import { ArrowUpRight, Banknote, CreditCard, Landmark, Mail } from 'lucide-react';
import { shownCategories, useCategories, useSettings } from '../data';
import { useT } from '../i18n';
import { LangSwitch, Logo, ThemeSwitch } from './Header';
import { FacebookIcon, InstagramIcon, TikTokIcon } from './SocialIcons';

export const INFO: [string, string][] = [
  ['about', 'Ποιοι είμαστε'],
  ['contact', 'Επικοινωνία'],
  ['shipping', 'Αποστολές & επιστροφές'],
  ['faq', 'Συχνές ερωτήσεις'],
  ['terms', 'Όροι χρήσης'],
  ['privacy', 'Προσωπικά δεδομένα'],
];
export const INFO_PAGES: Record<string, string> = Object.fromEntries(INFO);

function Social({ href, label, children }: { href: string; label: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label} className="inline-flex size-10 items-center justify-center rounded-full border border-line-strong text-fg-2 transition-colors hover:border-fg hover:text-fg">
      {children}
    </a>
  );
}

export function Footer() {
  const { t } = useT();
  const s = useSettings().data!;
  const categories = useCategories();
  const top = shownCategories(categories.data).slice(0, 6);
  const look = s.appearance;
  const pay = { card: [CreditCard, 'Κάρτα'], bank_transfer: [Landmark, 'Τραπεζική κατάθεση'], cod: [Banknote, 'Αντικαταβολή'] } as const;
  return (
    <footer className="relative mt-24 overflow-hidden border-t border-line bg-surface">
      <div className="mx-auto max-w-[1440px] px-4 pt-16 pb-10 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-[1.3fr_1fr_1fr_1fr]">
          <div className="max-w-sm">
            <div>
              <Logo />
            </div>
            {s.pages?.about && <p className="mt-5 line-clamp-4 text-sm leading-relaxed text-fg-2">{s.pages.about}</p>}
            {s.storeEmail && (
              <a href={`mailto:${s.storeEmail}`} className="mt-5 flex w-fit items-center gap-2 text-sm font-medium underline-offset-4 hover:underline">
                <Mail className="size-4" aria-hidden /> {s.storeEmail}
              </a>
            )}
            {(look.instagram || look.facebook || look.tiktok) && (
              <div className="mt-6 flex gap-2">
                {look.instagram && (
                  <Social href={look.instagram} label="Instagram">
                    <InstagramIcon />
                  </Social>
                )}
                {look.facebook && (
                  <Social href={look.facebook} label="Facebook">
                    <FacebookIcon />
                  </Social>
                )}
                {look.tiktok && (
                  <Social href={look.tiktok} label="TikTok">
                    <TikTokIcon />
                  </Social>
                )}
              </div>
            )}
          </div>
          <nav aria-label={t('Κατάστημα')}>
            <h2 className="mb-4 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Κατάστημα')}</h2>
            <ul className="space-y-2.5 text-sm">
              <li>
                <Link to="/shop" className="text-fg-2 transition-colors hover:text-fg">
                  {t('Όλα τα προϊόντα')}
                </Link>
              </li>
              <li>
                <Link to="/shop?sort=newest" className="text-fg-2 transition-colors hover:text-fg">
                  {t('Νέες αφίξεις')}
                </Link>
              </li>
              <li>
                <Link to="/shop?sale=1" className="text-fg-2 transition-colors hover:text-fg">
                  {t('Προσφορές')}
                </Link>
              </li>
              {top.map((c) => (
                <li key={c.slug}>
                  <Link to={`/c/${c.slug}`} className="text-fg-2 transition-colors hover:text-fg">
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-label={t('Εξυπηρέτηση')}>
            <h2 className="mb-4 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Εξυπηρέτηση')}</h2>
            <ul className="space-y-2.5 text-sm">
              {INFO.filter(([k]) => s.pages?.[k]).map(([k, label]) => (
                <li key={k}>
                  <Link to={`/info/${k}`} className="text-fg-2 transition-colors hover:text-fg">
                    {t(label)}
                  </Link>
                </li>
              ))}
              <li>
                <Link to="/account" className="text-fg-2 transition-colors hover:text-fg">
                  {t('Ο λογαριασμός μου')}
                </Link>
              </li>
            </ul>
          </nav>
          <div>
            <h2 className="mb-4 text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Πληρωμή')}</h2>
            <ul className="flex flex-wrap gap-2">
              {s.paymentMethods.map((m) => {
                const [Icon, label] = pay[m];
                return (
                  <li key={m} className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-line px-3 py-1.5 text-xs text-fg-2">
                    <Icon className="size-3.5" aria-hidden /> {t(label)}
                  </li>
                );
              })}
            </ul>
            <div className="mt-8 flex flex-wrap items-center gap-1">
              <LangSwitch className="border border-line" />
              <ThemeSwitch />
            </div>
          </div>
        </div>
        <div className="mt-14 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-6 text-xs text-muted">
          <p>
            © {new Date().getFullYear()} {s.storeName}. {t('Οι τιμές περιλαμβάνουν ΦΠΑ.')}
          </p>
          <a href="#top" className="inline-flex items-center gap-1 hover:text-fg">
            {t('Επιστροφή στην κορυφή')} <ArrowUpRight className="size-3.5 -rotate-45" aria-hidden />
          </a>
        </div>
      </div>
      {/* The shop's name, very large, cut by the edge of the page. */}
      <div className="pointer-events-none -mb-[0.22em] overflow-hidden px-2 select-none" aria-hidden>
        <p className="text-center font-display text-[clamp(64px,17vw,300px)] leading-[0.8] font-light tracking-[-0.05em] whitespace-nowrap text-fg/[0.06]">{s.storeName}</p>
      </div>
    </footer>
  );
}

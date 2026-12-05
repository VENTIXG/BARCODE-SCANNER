import { Link, NavLink, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { useSettings } from '../data';
import { useT, useTitle } from '../i18n';
import { INFO, INFO_PAGES } from '../layout/Footer';

export function InfoPage() {
  const { t } = useT();
  const { page = '' } = useParams();
  const s = useSettings().data!;
  const title = INFO_PAGES[page] ? t(INFO_PAGES[page]) : '';
  const text = s.pages?.[page];
  useTitle(title || s.storeName);
  if (!title || !text)
    return (
      <div className="mx-auto max-w-xl px-4 py-28 text-center">
        <h1 className="font-display text-4xl tracking-[-0.02em]">{t('Η σελίδα δεν είναι διαθέσιμη')}</h1>
        <Link to="/" className="mt-6 inline-block font-medium underline underline-offset-4">
          {t('Στην αρχική')}
        </Link>
      </div>
    );
  const others = INFO.filter(([k]) => s.pages?.[k]);
  return (
    <div className="mx-auto grid max-w-[1240px] gap-12 px-4 pt-12 sm:px-6 lg:grid-cols-[220px_1fr] lg:px-8 lg:pt-20">
      <nav className="lg:sticky lg:top-24 lg:self-start" aria-label={t('Εξυπηρέτηση')}>
        <ul className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] lg:mx-0 lg:flex-col lg:px-0 [&::-webkit-scrollbar]:hidden">
          {others.map(([k, label]) => (
            <li key={k} className="shrink-0">
              <NavLink to={`/info/${k}`} className={({ isActive }) => clsx('block rounded-[var(--radius-btn)] px-4 py-2 text-sm whitespace-nowrap transition-colors lg:rounded-xl', isActive ? 'bg-fg text-bg' : 'text-fg-2 hover:bg-fg/6 hover:text-fg')}>
                {t(label)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <article className="max-w-[68ch]">
        <h1 className="font-display text-[clamp(40px,5.4vw,72px)] leading-[0.95] font-light tracking-[-0.03em]">{title}</h1>
        <div className="mt-10 text-[16.5px] leading-[1.75] whitespace-pre-line text-fg-2">{text}</div>
      </article>
    </div>
  );
}

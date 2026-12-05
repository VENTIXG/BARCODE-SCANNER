import { useEffect } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import { useSettings } from './data';
import { useT, useTitle } from './i18n';
import { Display, Loading, btnClass } from './kit';
import { applyBrand } from './theme';
import { UiProvider } from './ui-state';
import { Announcement, Header, Logo, MenuSheet } from './layout/Header';
import { Footer } from './layout/Footer';
import { CartDrawer } from './layout/CartDrawer';
import { SearchPanel } from './layout/SearchPanel';
import { Home } from './pages/Home';
import { Catalog } from './pages/Catalog';
import { ProductPage } from './pages/Product';
import { CartPage } from './pages/Cart';
import { Checkout } from './pages/Checkout';
import { OrderPage } from './pages/Order';
import { Account } from './pages/Account';
import { InfoPage } from './pages/Info';
import { WishlistPage } from './pages/Wishlist';
import { BoutiqueHome } from './pages/BoutiqueHome';
import { BoutiqueFooter, BoutiqueHeader, PromoBars } from './layout/Boutique';

export function Store() {
  const settings = useSettings();
  const s = settings.data;
  useEffect(() => {
    if (s) applyBrand(s.appearance.accent, s.appearance.theme, s.appearance.template);
  }, [s]);
  if (settings.isLoading) return <Loading className="min-h-screen" />;
  if (!s) return <Offline />;
  const preview = new URLSearchParams(location.search).has('preview') || sessionStorage.getItem('preview') === '1';
  if (preview) sessionStorage.setItem('preview', '1');
  if (s.storeMode !== 'open' && !preview && !location.pathname.startsWith('/order/')) return <ComingSoon />;
  return (
    <UiProvider>
      <Shell />
    </UiProvider>
  );
}

function Offline() {
  const { t } = useT();
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-6 text-center">
      <p className="font-display text-3xl">{t('Το κατάστημα δεν απαντά αυτή τη στιγμή')}</p>
      <p className="mt-3 text-fg-2">{t('Δοκιμάστε ξανά σε λίγο.')}</p>
    </main>
  );
}

function ComingSoon() {
  const { t } = useT();
  const s = useSettings().data!;
  useTitle(s.storeName);
  return (
    <main className="relative flex min-h-[100dvh] flex-col items-center justify-center overflow-hidden p-6 text-center">
      <div className="pointer-events-none absolute -top-1/3 left-1/2 size-[70vmax] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--accent)_22%,transparent),transparent)] blur-2xl" aria-hidden />
      <div className="relative animate-fade-up">
        <Logo className="mx-auto" />
        <Display text={t('Σύντομα κοντά σας')} className="mt-10 text-[clamp(44px,9vw,120px)] leading-[0.95]" />
        <p className="mx-auto mt-6 max-w-md text-lg text-fg-2">{t('Ετοιμάζουμε το ηλεκτρονικό μας κατάστημα.')}</p>
        {s.storeEmail && (
          <a href={`mailto:${s.storeEmail}`} className={btnClass('outline', 'md', 'mt-10')}>
            {s.storeEmail}
          </a>
        )}
      </div>
    </main>
  );
}

function NotFound() {
  const { t } = useT();
  useTitle(t('Η σελίδα δεν βρέθηκε'));
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-28 text-center">
      <p className="font-display text-[120px] leading-none font-light tracking-[-0.05em] text-fg/15">404</p>
      <h1 className="mt-4 font-display text-4xl tracking-[-0.02em]">{t('Η σελίδα δεν βρέθηκε')}</h1>
      <p className="mt-3 text-fg-2">{t('Ίσως άλλαξε διεύθυνση ή δεν υπάρχει πια.')}</p>
      <Link to="/" className={btnClass('ink', 'lg', 'mt-8')}>
        {t('Στην αρχική')}
      </Link>
    </div>
  );
}

function Shell() {
  const { t } = useT();
  const s = useSettings().data!;
  const { pathname } = useLocation();
  const home = pathname === '/';
  const checkout = pathname === '/checkout';
  const boutique = s.appearance.template === 'boutique';
  // Every new page starts at its top.
  // A block body: scrollTo returns a Promise in newer browsers, which an effect must not return.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <div id="top" className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only z-[70] rounded-full bg-fg px-4 py-2 text-bg focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        {t('Μετάβαση στο περιεχόμενο')}
      </a>
      {boutique ? (
        <>
          <BoutiqueHeader minimal={checkout} />
          {!checkout && <PromoBars home={home} />}
        </>
      ) : (
        <>
          {!checkout && <Announcement />}
          <Header overlay={home && !!s.images.hero} minimal={checkout} />
        </>
      )}
      <main id="main" className="flex-1">
        <Routes>
          <Route path="/" element={boutique ? <BoutiqueHome /> : <Home />} />
          <Route path="/shop" element={<Catalog />} />
          <Route path="/search" element={<Catalog />} />
          <Route path="/c/:category" element={<Catalog />} />
          <Route path="/brand/:brand" element={<Catalog />} />
          <Route path="/p/:slug" element={<ProductPage />} />
          <Route path="/cart" element={<CartPage />} />
          <Route path="/checkout" element={<Checkout />} />
          <Route path="/order/:number" element={<OrderPage />} />
          <Route path="/account/*" element={<Account />} />
          <Route path="/info/:page" element={<InfoPage />} />
          <Route path="/wishlist" element={<WishlistPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      {!checkout && (boutique ? <BoutiqueFooter /> : <Footer />)}
      <CartDrawer />
      <SearchPanel />
      <MenuSheet />
    </div>
  );
}

import { useState, type FormEvent } from 'react';
import { Link, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { Search, ShoppingBag, User } from 'lucide-react';
import { useCart, useCategories, useSettings } from './data';
import { Home } from './pages/Home';
import { Catalog } from './pages/Catalog';
import { ProductPage } from './pages/Product';
import { CartPage } from './pages/Cart';
import { Checkout } from './pages/Checkout';
import { OrderPage } from './pages/Order';
import { Account } from './pages/Account';
import { InfoPage } from './pages/Info';
import { Spinner } from '../lib/ui';

const INFO: [string, string][] = [['about', 'Ποιοι είμαστε'], ['contact', 'Επικοινωνία'], ['shipping', 'Αποστολές & επιστροφές'], ['faq', 'Συχνές ερωτήσεις'], ['terms', 'Όροι χρήσης'], ['privacy', 'Προσωπικά δεδομένα']];

export function Store() {
  const settings = useSettings();
  if (settings.isLoading) return <Spinner />;
  const preview = new URLSearchParams(location.search).has('preview') || sessionStorage.getItem('preview') === '1';
  if (preview) sessionStorage.setItem('preview', '1');
  if (settings.data?.storeMode !== 'open' && !preview && !location.pathname.startsWith('/order/')) return <ComingSoon name={settings.data?.storeName ?? ''} />;
  return <Shell />;
}

function ComingSoon({ name }: { name: string }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-6 text-center">
      <p className="text-sm tracking-[0.3em] text-muted uppercase">{name}</p>
      <h1 className="mt-4 font-display text-4xl sm:text-6xl">Σύντομα κοντά σας</h1>
      <p className="mt-4 max-w-md text-fg-2">Ετοιμάζουμε το ηλεκτρονικό μας κατάστημα.</p>
    </main>
  );
}

function Shell() {
  const settings = useSettings().data!;
  const cart = useCart();
  const categories = useCategories();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const count = cart.data?.lines.reduce((a, l) => a + l.quantity, 0) ?? 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  const top = categories.data?.filter((c) => !c.parent_id).slice(0, 7) ?? [];
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4">
          <Link to="/" className="font-display text-xl tracking-tight whitespace-nowrap">{settings.storeName}</Link>
          <form onSubmit={submit} className="relative ml-auto hidden max-w-md flex-1 sm:block" role="search">
            <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Αναζήτηση προϊόντων" aria-label="Αναζήτηση" className="h-9 w-full rounded-full border border-line bg-surface pr-3 pl-9 text-sm focus:border-accent focus:outline-none" />
          </form>
          <Link to="/account" className="ml-auto rounded-full p-2 hover:bg-surface-2 sm:ml-0" aria-label="Ο λογαριασμός μου"><User className="size-5" /></Link>
          <Link to="/cart" className="relative rounded-full p-2 hover:bg-surface-2" aria-label={`Καλάθι, ${count} τεμάχια`}>
            <ShoppingBag className="size-5" />
            {count > 0 && <span className="absolute -top-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-white dark:text-bg">{count}</span>}
          </Link>
        </div>
        <nav className="mx-auto flex max-w-7xl gap-5 overflow-x-auto px-4 pb-3 text-sm whitespace-nowrap text-fg-2" aria-label="Κατηγορίες">
          <NavLink to="/shop" className={({ isActive }) => (isActive ? 'text-fg' : 'hover:text-fg')}>Όλα</NavLink>
          {top.map((c) => <NavLink key={c.slug} to={`/c/${c.slug}`} className={({ isActive }) => (isActive ? 'text-fg' : 'hover:text-fg')}>{c.name}</NavLink>)}
        </nav>
        <form onSubmit={submit} className="px-4 pb-3 sm:hidden" role="search">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Αναζήτηση προϊόντων" aria-label="Αναζήτηση" className="h-9 w-full rounded-full border border-line bg-surface px-4 text-sm" />
        </form>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8">
        <Routes>
          <Route path="/" element={<Home />} />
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
          <Route path="*" element={<div className="py-20 text-center"><h1 className="font-display text-3xl">Η σελίδα δεν βρέθηκε</h1><Link to="/" className="mt-4 inline-block text-accent hover:underline">Στην αρχική</Link></div>} />
        </Routes>
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto grid max-w-7xl gap-6 px-4 py-10 text-sm text-fg-2 sm:grid-cols-3">
          <div>
            <div className="font-display text-lg text-fg">{settings.storeName}</div>
            {settings.storeEmail && <a href={`mailto:${settings.storeEmail}`} className="mt-2 block hover:text-fg">{settings.storeEmail}</a>}
          </div>
          <ul className="space-y-1.5 sm:col-span-2 sm:columns-2">
            {INFO.filter(([k]) => settings.pages?.[k]).map(([k, label]) => <li key={k}><Link to={`/info/${k}`} className="hover:text-fg">{label}</Link></li>)}
          </ul>
        </div>
      </footer>
    </div>
  );
}

export const INFO_PAGES = Object.fromEntries(INFO);

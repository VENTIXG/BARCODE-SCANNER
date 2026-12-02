import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  ArrowUpRight,
  Bell,
  Boxes,
  ClipboardList,
  Cog,
  FileUp,
  FolderTree,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Moon,
  Palette,
  RefreshCw,
  Rss,
  ShieldCheck,
  Sun,
  Truck,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { ChangePassword, SessionGate, useCan, useMe } from './session';
import { TwoFactorPanel } from './TwoFactor';
import { Modal } from '../lib/ui';
import { applyBrand, useThemeChoice } from '../store/theme';
import { Dashboard } from './pages/Dashboard';
import { Products } from './pages/Products';
import { ProductEdit } from './pages/ProductEdit';
import { Orders } from './pages/Orders';
import { OrderDetail } from './pages/OrderDetail';
import { Catalog } from './pages/Catalog';
import { Commerce } from './pages/Commerce';
import { Customers } from './pages/Customers';
import { Integration } from './pages/Integration';
import { UsersPage } from './pages/Users';
import { SettingsPage } from './pages/Settings';
import { Messages } from './pages/Messages';
import { Imports } from './pages/Imports';
import { MerchantFeeds } from './pages/MerchantFeeds';
import { AppearancePage } from './pages/Appearance';

type Item = { to: string; label: string; icon: typeof Boxes; perm: string; end?: boolean };
const NAV: { group: string; items: Item[] }[] = [
  {
    group: 'Κατάστημα',
    items: [
      { to: '/', label: 'Πίνακας', icon: LayoutDashboard, perm: 'dashboard.view', end: true },
      { to: '/orders', label: 'Παραγγελίες', icon: ClipboardList, perm: 'orders.view' },
      { to: '/products', label: 'Προϊόντα', icon: Boxes, perm: 'products.view' },
      { to: '/customers', label: 'Πελάτες', icon: Users, perm: 'customers.view' },
      { to: '/catalog', label: 'Κατηγορίες & μάρκες', icon: FolderTree, perm: 'products.view' },
    ],
  },
  {
    group: 'Πωλήσεις & προβολή',
    items: [
      { to: '/appearance', label: 'Εμφάνιση', icon: Palette, perm: 'dashboard.view' },
      { to: '/commerce', label: 'Αποστολή, ΦΠΑ, κουπόνια', icon: Truck, perm: 'orders.view' },
      { to: '/merchant-feeds', label: 'Skroutz & Google', icon: Rss, perm: 'feeds.manage' },
      { to: '/imports', label: 'Εισαγωγές & feeds', icon: FileUp, perm: 'import.run' },
    ],
  },
  {
    group: 'Σύστημα',
    items: [
      { to: '/integration', label: 'Συγχρονισμός αποθήκης', icon: RefreshCw, perm: 'integration.view' },
      { to: '/messages', label: 'Ειδοποιήσεις & e-mail', icon: Mail, perm: 'dashboard.view' },
      { to: '/users', label: 'Χρήστες & ιστορικό', icon: ShieldCheck, perm: 'users.manage' },
      { to: '/settings', label: 'Ρυθμίσεις', icon: Cog, perm: 'settings.manage' },
    ],
  },
];

/** The shop's name, colour and pictures (the public settings the storefront reads too). */
export interface StoreLook {
  storeName: string;
  appearance: { accent: string; theme: 'light' | 'dark' | 'system' };
  images: { logo: { url: string } | null };
}
export const useStoreLook = () => useQuery({ queryKey: ['store-look'], queryFn: () => api.get<StoreLook>('/api/v1/store/settings'), staleTime: 60_000 });

export function App() {
  return (
    <SessionGate>
      <Shell />
    </SessionGate>
  );
}

function ThemeToggle() {
  const [, setMode] = useThemeChoice();
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  return (
    <button
      type="button"
      className="inline-flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-fg/[0.06] hover:text-fg"
      onClick={() => {
        setMode(dark ? 'light' : 'dark');
        setDark(!dark);
      }}
      aria-label={dark ? 'Φωτεινό θέμα' : 'Σκοτεινό θέμα'}
      title={dark ? 'Φωτεινό θέμα' : 'Σκοτεινό θέμα'}
    >
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );
}

function Shell() {
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const look = useStoreLook();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState(false);
  const unread = useQuery({ queryKey: ['notifications', 'unread'], queryFn: () => api.get<unknown[]>('/api/admin/notifications?unread=1'), refetchInterval: 60_000 });
  // The admin wears the shop's colour; light or dark as the person chose (or the device).
  useEffect(() => {
    if (look.data) applyBrand(look.data.appearance.accent, 'system');
  }, [look.data]);
  const logout = async () => {
    await api.post('/api/admin/auth/logout');
    qc.clear();
    window.location.assign('/admin/');
  };
  const name = look.data?.storeName ?? 'E-shop';
  const nav = (
    <nav className="space-y-6 px-3 py-4" aria-label="Κύριο μενού">
      {NAV.map((g) => {
        const items = g.items.filter((n) => can(n.perm));
        if (!items.length) return null;
        return (
          <div key={g.group}>
            <p className="mb-1.5 px-3 text-[10.5px] font-semibold tracking-[0.16em] text-muted uppercase">{g.group}</p>
            <div className="space-y-0.5">
              {items.map((n) => (
                <NavLink
                  key={n.to}
                  to={n.to}
                  end={n.end}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) =>
                    clsx(
                      'group relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] transition-colors',
                      isActive ? 'bg-fg/[0.07] font-medium text-fg' : 'text-fg-2 hover:bg-fg/[0.04] hover:text-fg',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && <span className="absolute top-1.5 bottom-1.5 -left-3 w-[3px] rounded-r-full bg-accent" aria-hidden />}
                      <n.icon className={clsx('size-[17px] shrink-0', isActive ? 'text-accent' : 'text-muted group-hover:text-fg-2')} strokeWidth={1.8} />
                      {n.label}
                      {n.to === '/messages' && (unread.data?.length ?? 0) > 0 && (
                        <span className="ml-auto rounded-full bg-bad px-1.5 text-[11px] leading-[18px] font-semibold text-white tabular">{unread.data!.length}</span>
                      )}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        );
      })}
    </nav>
  );
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[260px_1fr]">
      <aside
        className={clsx(
          'fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-line bg-surface transition-transform duration-300 lg:sticky lg:top-0 lg:h-screen lg:w-auto lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-line px-5">
          <a href="/admin/" className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent font-display text-lg leading-none text-on-accent">{name.slice(0, 1)}</span>
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-semibold tracking-[-0.01em]">{name}</span>
              <span className="block text-[11px] text-muted">Διαχείριση</span>
            </span>
          </a>
          <button className="rounded-lg p-1.5 text-muted hover:bg-fg/[0.06] lg:hidden" onClick={() => setOpen(false)} aria-label="Κλείσιμο μενού">
            <X className="size-5" />
          </button>
        </div>
        <a
          href="/"
          target="_blank"
          rel="noreferrer"
          className="mx-3 mt-3 flex items-center justify-between rounded-lg border border-line px-3 py-2 text-[13px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
        >
          Προβολή καταστήματος <ArrowUpRight className="size-3.5" aria-hidden />
        </a>
        <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
        <div className="shrink-0 border-t border-line p-3">
          <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-fg/[0.07] text-fg-2">
              <UserRound className="size-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-medium" title={me.email}>
                {me.email}
              </span>
              <span className="block text-[11px] text-muted">{me.role.replace('_', ' ').toLowerCase()}</span>
            </span>
            <ThemeToggle />
          </div>
          <div className="mt-1 flex gap-1 px-1 text-[12.5px]">
            <button className="flex-1 rounded-lg px-2 py-1.5 text-fg-2 transition-colors hover:bg-fg/[0.06] hover:text-fg" onClick={() => setPw(true)}>
              Λογαριασμός
            </button>
            <button className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-fg-2 transition-colors hover:bg-fg/[0.06] hover:text-fg" onClick={logout}>
              <LogOut className="size-3.5" /> Αποσύνδεση
            </button>
          </div>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 animate-fade-in bg-[#0b0a08]/40 backdrop-blur-[2px] lg:hidden" onClick={() => setOpen(false)} />}
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-bg/90 px-4 backdrop-blur-xl lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Μενού" className="-ml-1 rounded-lg p-1.5 hover:bg-fg/[0.06]">
            <Menu className="size-5" />
          </button>
          <span className="truncate font-semibold">{name}</span>
          <a href="/admin/messages" className="ml-auto rounded-lg p-1.5 hover:bg-fg/[0.06]" aria-label="Ειδοποιήσεις">
            <Bell className="size-5" />
          </a>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/products" element={<Products />} />
            <Route path="/products/:id" element={<ProductEdit />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/orders/:id" element={<OrderDetail />} />
            <Route path="/customers" element={<Customers />} />
            <Route path="/catalog" element={<Catalog />} />
            <Route path="/appearance" element={<AppearancePage />} />
            <Route path="/imports" element={<Imports />} />
            <Route path="/merchant-feeds" element={<MerchantFeeds />} />
            <Route path="/commerce" element={<Commerce />} />
            <Route path="/integration" element={<Integration />} />
            <Route path="/messages" element={<Messages />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      <Modal open={pw} title="Ο λογαριασμός μου" onClose={() => setPw(false)}>
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Διπλός έλεγχος σύνδεσης</h3>
          <TwoFactorPanel />
        </section>
        <section className="mt-6 space-y-3 border-t border-line pt-5">
          <h3 className="text-sm font-semibold">Αλλαγή κωδικού</h3>
          <ChangePassword onDone={() => setPw(false)} />
        </section>
      </Modal>
    </div>
  );
}

export function PageTitle({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-display text-[34px] leading-[1.05] font-light tracking-[-0.025em] sm:text-[40px]">{title}</h1>
        {subtitle && <p className="mt-2 max-w-2xl text-sm leading-relaxed text-fg-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

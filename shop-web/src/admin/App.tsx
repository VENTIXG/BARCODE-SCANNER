import { useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bell, Boxes, FileUp, ClipboardList, Cog, FolderTree, LayoutDashboard, LogOut, Mail, Menu, RefreshCw, Rss, ShieldCheck, Tags, Truck, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import { ChangePassword, SessionGate, useCan, useMe } from './session';
import { TwoFactorPanel } from './TwoFactor';
import { Modal } from '../lib/ui';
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

const NAV = [
  { to: '/', label: 'Πίνακας', icon: LayoutDashboard, perm: 'dashboard.view', end: true },
  { to: '/products', label: 'Προϊόντα', icon: Boxes, perm: 'products.view' },
  { to: '/orders', label: 'Παραγγελίες', icon: ClipboardList, perm: 'orders.view' },
  { to: '/customers', label: 'Πελάτες', icon: Users, perm: 'customers.view' },
  { to: '/catalog', label: 'Κατηγορίες & μάρκες', icon: FolderTree, perm: 'products.view' },
  { to: '/imports', label: 'Εισαγωγές & feeds', icon: FileUp, perm: 'import.run' },
  { to: '/merchant-feeds', label: 'Skroutz & Google', icon: Rss, perm: 'feeds.manage' },
  { to: '/commerce', label: 'Αποστολή, ΦΠΑ, κουπόνια', icon: Truck, perm: 'orders.view' },
  { to: '/integration', label: 'Συγχρονισμός αποθήκης', icon: RefreshCw, perm: 'integration.view' },
  { to: '/messages', label: 'Ειδοποιήσεις & e-mail', icon: Mail, perm: 'dashboard.view' },
  { to: '/users', label: 'Χρήστες & ιστορικό', icon: ShieldCheck, perm: 'users.manage' },
  { to: '/settings', label: 'Ρυθμίσεις', icon: Cog, perm: 'settings.manage' },
];

export function App() {
  return (
    <SessionGate>
      <Shell />
    </SessionGate>
  );
}

function Shell() {
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState(false);
  const unread = useQuery({ queryKey: ['notifications', 'unread'], queryFn: () => api.get<unknown[]>('/api/admin/notifications?unread=1'), refetchInterval: 60_000 });
  const logout = async () => {
    await api.post('/api/admin/auth/logout');
    qc.clear();
    window.location.assign('/admin/');
  };
  const nav = (
    <nav className="space-y-0.5 p-3" aria-label="Κύριο μενού">
      {NAV.filter((n) => can(n.perm)).map((n) => (
        <NavLink
          key={n.to}
          to={n.to}
          end={n.end}
          onClick={() => setOpen(false)}
          className={({ isActive }) =>
            clsx('flex items-center gap-2.5 rounded-md px-3 py-2 text-sm', isActive ? 'bg-accent-soft font-medium text-accent' : 'text-fg-2 hover:bg-surface-2 hover:text-fg')
          }
        >
          <n.icon className="size-4" />
          {n.label}
          {n.to === '/messages' && (unread.data?.length ?? 0) > 0 && <span className="ml-auto rounded-full bg-bad px-1.5 text-xs text-white">{unread.data!.length}</span>}
        </NavLink>
      ))}
    </nav>
  );
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[240px_1fr]">
      <aside className={clsx('fixed inset-y-0 left-0 z-40 w-64 border-r border-line bg-surface transition-transform lg:static lg:w-auto lg:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex h-14 items-center justify-between border-b border-line px-4">
          <a href="/admin/" className="flex items-center gap-2 font-semibold">
            <Tags className="size-5 text-accent" /> Διαχείριση
          </a>
          <button className="lg:hidden" onClick={() => setOpen(false)} aria-label="Κλείσιμο μενού">
            <X className="size-5" />
          </button>
        </div>
        {nav}
        <div className="absolute inset-x-0 bottom-0 border-t border-line p-3 text-xs text-muted">
          <div className="truncate" title={me.email}>{me.email}</div>
          <div className="mt-2 flex gap-3">
            <button className="hover:text-fg" onClick={() => setPw(true)}>Λογαριασμός</button>
            <button className="inline-flex items-center gap-1 hover:text-fg" onClick={logout}>
              <LogOut className="size-3" /> Αποσύνδεση
            </button>
          </div>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-surface/95 px-4 backdrop-blur lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Μενού">
            <Menu className="size-5" />
          </button>
          <span className="font-semibold">Διαχείριση</span>
          <a href="/admin/messages" className="ml-auto" aria-label="Ειδοποιήσεις">
            <Bell className="size-5" />
          </a>
        </header>
        <main className="mx-auto max-w-7xl p-4 lg:p-8">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/products" element={<Products />} />
            <Route path="/products/:id" element={<ProductEdit />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/orders/:id" element={<OrderDetail />} />
            <Route path="/customers" element={<Customers />} />
            <Route path="/catalog" element={<Catalog />} />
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
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-fg-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

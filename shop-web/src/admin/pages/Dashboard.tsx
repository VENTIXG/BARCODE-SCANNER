import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { money, qty, when } from '../../lib/format';
import { Badge, Card, ErrorBox, Skeleton, Table, Td, Th } from '../../lib/ui';
import clsx from 'clsx';
import { AlertTriangle, Boxes, CalendarDays, ClipboardList, Euro, FilePen, Globe, Layers, PackageX, TrendingUp, Wallet } from 'lucide-react';
import { PageTitle } from '../App';

interface Dash {
  products: number;
  published: number;
  drafts: number;
  archived: number;
  out_of_stock: number;
  units: string;
  purchase_value?: string;
  selling_value: string;
  sync: { last_event_at: string | null; rejected_24h: number; held: number };
  orders: { open: number; attention: number; today: number; revenue_30d?: string | null };
  recentMovements: { created_at: string; type: string; before: string; after: string; product_id: number; sku: string; title: string }[];
}

function Stat({ label, value, to, tone, icon: Icon }: { label: string; value: React.ReactNode; to?: string; tone?: 'bad' | 'warn'; icon: typeof Boxes }) {
  const body = (
    <div
      className={clsx(
        'group h-full rounded-2xl border bg-surface p-5 shadow-[0_1px_2px_rgb(0_0_0/0.03)] transition-all duration-200',
        to && 'hover:-translate-y-0.5 hover:shadow-[0_12px_30px_-18px_rgb(0_0_0/0.25)]',
        tone === 'bad' ? 'border-bad/30' : tone === 'warn' ? 'border-warn/30' : 'border-line',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] text-fg-2">{label}</span>
        <span className={clsx('flex size-8 items-center justify-center rounded-lg', tone === 'bad' ? 'bg-bad-soft text-bad' : tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent')}>
          <Icon className="size-4" strokeWidth={1.8} aria-hidden />
        </span>
      </div>
      <div className={clsx('mt-3 text-[28px] leading-none font-semibold tracking-[-0.02em] tabular', tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : '')}>{value}</div>
      {to && <div className="mt-3 text-xs text-muted transition-colors group-hover:text-fg">Προβολή →</div>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

export function Dashboard() {
  const d = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dash>('/api/admin/dashboard'), refetchInterval: 30_000 });
  if (d.error) return <ErrorBox error={d.error} />;
  const x = d.data;
  const stale = x?.sync.last_event_at ? Date.now() - new Date(x.sync.last_event_at).getTime() > 30 * 60_000 : true;
  return (
    <>
      <PageTitle title="Πίνακας" subtitle="Όλα τα νούμερα από τη βάση, τώρα." />
      {!x ? (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-32" />)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Stat icon={ClipboardList} label="Ανοιχτές παραγγελίες" value={x.orders.open} to="/orders" />
            <Stat icon={AlertTriangle} label="Θέλουν έλεγχο" value={x.orders.attention} to="/orders?attention=1" tone={x.orders.attention ? 'bad' : undefined} />
            <Stat icon={CalendarDays} label="Παραγγελίες σήμερα" value={x.orders.today} to="/orders" />
            {x.orders.revenue_30d != null ? <Stat icon={TrendingUp} label="Έσοδα 30 ημερών" value={money(x.orders.revenue_30d)} /> : <Stat icon={Boxes} label="Προϊόντα" value={x.products} to="/products" />}
            {x.orders.revenue_30d != null && <Stat icon={Boxes} label="Προϊόντα" value={x.products} to="/products" />}
            <Stat icon={Globe} label="Δημοσιευμένα" value={x.published} to="/products?status=PUBLISHED" />
            <Stat icon={FilePen} label="Πρόχειρα" value={x.drafts} to="/products?status=DRAFT" />
            <Stat icon={PackageX} label="Χωρίς απόθεμα" value={x.out_of_stock} to="/products?stock=out" tone={x.out_of_stock ? 'warn' : undefined} />
            <Stat icon={Layers} label="Τεμάχια σε απόθεμα" value={qty(x.units)} />
            <Stat icon={Euro} label="Αξία σε τιμή πώλησης" value={money(x.selling_value)} />
            {x.purchase_value !== undefined && <Stat icon={Wallet} label="Αξία σε τιμή αγοράς" value={money(x.purchase_value)} />}
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_2fr]">
            <Card title="Συγχρονισμός αποθήκης">
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between"><dt className="text-fg-2">Τελευταίο μήνυμα</dt><dd>{when(x.sync.last_event_at)} {stale && <Badge tone="warn">παλιό</Badge>}</dd></div>
                <div className="flex justify-between"><dt className="text-fg-2">Απορρίψεις (24 ώρες)</dt><dd>{x.sync.rejected_24h ? <Badge tone="bad">{x.sync.rejected_24h}</Badge> : 0}</dd></div>
                <div className="flex justify-between"><dt className="text-fg-2">Λίστες σε αναμονή</dt><dd>{x.sync.held ? <Link to="/integration"><Badge tone="warn">{x.sync.held}</Badge></Link> : 0}</dd></div>
              </dl>
            </Card>
            <Card title="Τελευταίες κινήσεις αποθέματος">
              <Table head={<tr><Th>Πότε</Th><Th>Προϊόν</Th><Th className="text-right">Από → Σε</Th></tr>}>
                {x.recentMovements.map((m, i) => (
                  <tr key={i}>
                    <Td className="text-fg-2">{when(m.created_at)}</Td>
                    <Td><Link className="hover:underline" to={`/products/${m.product_id}`}>{m.sku}</Link> <span className="text-muted">{m.title}</span></Td>
                    <Td className="text-right tabular">{qty(m.before)} → {qty(m.after)}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          </div>
        </>
      )}
    </>
  );
}

import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { money, qty, when } from '../../lib/format';
import { Badge, Card, ErrorBox, Skeleton, Table, Td, Th } from '../../lib/ui';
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

function Stat({ label, value, to, tone }: { label: string; value: React.ReactNode; to?: string; tone?: 'bad' | 'warn' }) {
  const body = (
    <div className="rounded-lg border border-line bg-surface p-4 transition-colors hover:border-line-strong">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular ${tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : ''}`}>{value}</div>
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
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
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Προϊόντα" value={x.products} to="/products" />
            <Stat label="Δημοσιευμένα" value={x.published} to="/products?status=PUBLISHED" />
            <Stat label="Πρόχειρα" value={x.drafts} to="/products?status=DRAFT" />
            <Stat label="Χωρίς απόθεμα" value={x.out_of_stock} to="/products?stock=out" tone={x.out_of_stock ? 'warn' : undefined} />
            <Stat label="Ανοιχτές παραγγελίες" value={x.orders.open} to="/orders" />
            <Stat label="Θέλουν έλεγχο" value={x.orders.attention} to="/orders?attention=1" tone={x.orders.attention ? 'bad' : undefined} />
            <Stat label="Τεμάχια σε απόθεμα" value={qty(x.units)} />
            <Stat label="Αξία σε τιμή πώλησης" value={money(x.selling_value)} />
            {x.purchase_value !== undefined && <Stat label="Αξία σε τιμή αγοράς" value={money(x.purchase_value)} />}
            {x.orders.revenue_30d != null && <Stat label="Έσοδα 30 ημερών" value={money(x.orders.revenue_30d)} />}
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

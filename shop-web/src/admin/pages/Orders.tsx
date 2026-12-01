import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { api, qs } from '../../lib/api';
import { money, when } from '../../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Input, Pagination, Select, Spinner, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';
import { AccountantExport } from './AccountantExport';

export const ORDER_STATUS: Record<string, { label: string; tone: 'ok' | 'neutral' | 'bad' | 'warn' | 'accent' }> = {
  PENDING: { label: 'Αναμονή πληρωμής κάρτας', tone: 'warn' },
  AWAITING_PAYMENT: { label: 'Αναμονή κατάθεσης', tone: 'warn' },
  CONFIRMED: { label: 'Επιβεβαιωμένη', tone: 'accent' },
  PROCESSING: { label: 'Σε προετοιμασία', tone: 'accent' },
  SHIPPED: { label: 'Απεστάλη', tone: 'ok' },
  DELIVERED: { label: 'Παραδόθηκε', tone: 'ok' },
  CANCELLED: { label: 'Ακυρώθηκε', tone: 'neutral' },
  RETURNED: { label: 'Επιστράφηκε', tone: 'neutral' },
  REFUNDED: { label: 'Επιστροφή χρημάτων', tone: 'neutral' },
};
export const PAYMENT: Record<string, string> = { card: 'Κάρτα', bank_transfer: 'Κατάθεση', cod: 'Αντικαταβολή' };
export const PAY_STATUS: Record<string, string> = { unpaid: 'Απλήρωτη', pending: 'Σε εξέλιξη', paid: 'Πληρωμένη', failed: 'Απέτυχε', refunded: 'Επιστράφηκε', partially_refunded: 'Μερική επιστροφή' };

interface Row { id: number; number: string; status: string; payment_method: string; payment_status: string; customer: string; email: string; grand_total: string; attention: string | null; created_at: string }

export function Orders() {
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const filters = { q: params.get('q') ?? '', status: params.get('status') ?? '', attention: params.get('attention') ?? '', page: Number(params.get('page') ?? 1) };
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    setParams(p);
  };
  const list = useQuery({
    queryKey: ['orders', filters],
    queryFn: () => api.get<{ items: Row[]; total: number; page: number; pageSize: number }>(`/api/admin/orders${qs({ ...filters, pageSize: 50 })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  return (
    <>
      <PageTitle title="Παραγγελίες" actions={can('reports.financial') && <AccountantExport />} />
      <Card>
        <div className="mb-4 flex flex-wrap gap-2">
          <form className="relative min-w-60 flex-1" onSubmit={(e) => { e.preventDefault(); set('q', q.trim()); }}>
            <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted" />
            <Input className="pl-9" placeholder="Αριθμός, e-mail, όνομα…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Αναζήτηση" />
          </form>
          <Select className="w-auto" value={filters.status} onChange={(e) => set('status', e.target.value)} aria-label="Κατάσταση">
            <option value="">Όλες</option>
            {Object.entries(ORDER_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
          <Button variant={filters.attention ? 'primary' : 'secondary'} onClick={() => set('attention', filters.attention ? '' : '1')}>Θέλουν έλεγχο</Button>
        </div>
        <ErrorBox error={list.error} />
        {list.isLoading ? <Spinner /> : !list.data?.items.length ? <Empty title="Καμία παραγγελία" /> : (
          <Table head={<tr><Th>Αριθμός</Th><Th>Πελάτης</Th><Th>Κατάσταση</Th><Th>Πληρωμή</Th><Th className="text-right">Σύνολο</Th><Th>Ημερομηνία</Th></tr>}>
            {list.data.items.map((o) => (
              <tr key={o.id} className="hover:bg-surface-2/60">
                <Td>
                  <Link className="font-medium hover:underline" to={`/orders/${o.id}`}>{o.number}</Link>
                  {o.attention && <div><Badge tone="bad">Έλεγχος</Badge></div>}
                </Td>
                <Td>{o.customer}<div className="text-xs text-muted">{o.email}</div></Td>
                <Td><Badge tone={ORDER_STATUS[o.status]?.tone}>{ORDER_STATUS[o.status]?.label ?? o.status}</Badge></Td>
                <Td className="text-sm">{PAYMENT[o.payment_method]}<div className="text-xs text-muted">{PAY_STATUS[o.payment_status]}</div></Td>
                <Td className="text-right tabular">{money(o.grand_total)}</Td>
                <Td className="text-fg-2">{when(o.created_at)}</Td>
              </tr>
            ))}
          </Table>
        )}
        <div className="mt-3">{list.data && <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => set('page', String(n))} />}</div>
      </Card>
    </>
  );
}

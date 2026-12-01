import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Search } from 'lucide-react';
import { api, qs } from '../../lib/api';
import { money, qty } from '../../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Input, Pagination, Select, Spinner, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

export interface AdminProduct {
  id: number;
  externalId: string | null;
  parentId: number | null;
  sku: string;
  title: string | null;
  displayTitle: string;
  slug: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  price: string | null;
  purchasePrice?: string;
  stock: { physical: number; reserved: number; available: number };
  images: number;
  variants: number;
  review: string[];
  warehouse: { status: string; name: string; barcode: string | null; size: string | null };
}

export const STATUS: Record<string, { label: string; tone: 'ok' | 'neutral' | 'bad' }> = {
  PUBLISHED: { label: 'Δημοσιευμένο', tone: 'ok' },
  DRAFT: { label: 'Πρόχειρο', tone: 'neutral' },
  ARCHIVED: { label: 'Αρχειοθετημένο', tone: 'bad' },
};
export const REVIEW: Record<string, string> = {
  NO_PRICE: 'Χωρίς τιμή',
  NO_IMAGE: 'Χωρίς φωτογραφία',
  NO_CATEGORY: 'Χωρίς κατηγορία',
  WAREHOUSE_NAME_ONLY: 'Μόνο όνομα αποθήκης',
  WAREHOUSE_INACTIVE: 'Ανενεργό στην αποθήκη',
  WAREHOUSE_DELETED: 'Διαγράφηκε στην αποθήκη',
};

export function Products() {
  const can = useCan();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const filters = { q: params.get('q') ?? '', status: params.get('status') ?? '', stock: params.get('stock') ?? '', review: params.get('review') ?? '', page: Number(params.get('page') ?? 1) };
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    setParams(p);
    setSelected(new Set());
  };
  const list = useQuery({
    queryKey: ['products', filters],
    queryFn: () => api.get<{ items: AdminProduct[]; total: number; page: number; pageSize: number }>(`/api/admin/products${qs({ ...filters, pageSize: 50 })}`),
    placeholderData: keepPreviousData,
  });
  const bulk = useMutation({
    mutationFn: (action: string) => api.post<{ done: number[]; refused: { id: number; reason: string }[] }>('/api/admin/products/bulk', { ids: [...selected], action }),
    onSuccess: (r) => {
      toast.success(`Έγινε σε ${r.done.length} προϊόντα${r.refused.length ? `, ${r.refused.length} δεν άλλαξαν (π.χ. χωρίς τιμή)` : ''}`);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ['products'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const items = list.data?.items ?? [];
  const all = items.length > 0 && items.every((p) => selected.has(p.id));
  return (
    <>
      <PageTitle title="Προϊόντα" subtitle="Έρχονται αυτόματα από την αποθήκη. Εδώ ορίζετε τίτλους, κείμενα, φωτογραφίες, κατηγορίες και δημοσίευση." />
      <Card>
        <div className="mb-4 flex flex-wrap gap-2">
          <form className="relative min-w-60 flex-1" onSubmit={(e) => { e.preventDefault(); set('q', q.trim()); }}>
            <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted" />
            <Input className="pl-9" placeholder="Κωδικός, barcode, τίτλος…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Αναζήτηση" />
          </form>
          <Select className="w-auto" value={filters.status} onChange={(e) => set('status', e.target.value)} aria-label="Κατάσταση">
            <option value="">Όλες οι καταστάσεις</option>
            <option value="DRAFT">Πρόχειρα</option>
            <option value="PUBLISHED">Δημοσιευμένα</option>
            <option value="ARCHIVED">Αρχειοθετημένα</option>
          </Select>
          <Select className="w-auto" value={filters.stock} onChange={(e) => set('stock', e.target.value)} aria-label="Απόθεμα">
            <option value="">Κάθε απόθεμα</option>
            <option value="in">Διαθέσιμα</option>
            <option value="out">Χωρίς απόθεμα</option>
          </Select>
          <Button variant={filters.review ? 'primary' : 'secondary'} onClick={() => set('review', filters.review ? '' : '1')}>
            Θέλουν έλεγχο
          </Button>
        </div>
        {selected.size > 0 && can('products.publish') && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md bg-accent-soft px-3 py-2 text-sm">
            <span className="font-medium">{selected.size} επιλεγμένα</span>
            <Button size="sm" variant="primary" loading={bulk.isPending} onClick={() => bulk.mutate('publish')}>Δημοσίευση</Button>
            <Button size="sm" loading={bulk.isPending} onClick={() => bulk.mutate('unpublish')}>Απόσυρση</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Καθαρισμός</Button>
          </div>
        )}
        <ErrorBox error={list.error} />
        {list.isLoading ? (
          <Spinner />
        ) : !items.length ? (
          <Empty title="Κανένα προϊόν">Τα προϊόντα εμφανίζονται εδώ μόλις η αποθήκη τα στείλει.</Empty>
        ) : (
          <Table
            head={
              <tr>
                <Th className="w-8">
                  <input type="checkbox" aria-label="Επιλογή όλων" checked={all} onChange={() => setSelected(all ? new Set() : new Set(items.map((p) => p.id)))} />
                </Th>
                <Th>Προϊόν</Th>
                <Th>Κατάσταση</Th>
                <Th className="text-right">Τιμή</Th>
                {can('prices.purchase.view') && <Th className="text-right">Αγορά</Th>}
                <Th className="text-right">Διαθέσιμα</Th>
              </tr>
            }
          >
            {items.map((p) => (
              <tr key={p.id} className="hover:bg-surface-2/60">
                <Td>
                  <input
                    type="checkbox"
                    aria-label={`Επιλογή ${p.sku}`}
                    checked={selected.has(p.id)}
                    onChange={() => {
                      const s = new Set(selected);
                      if (s.has(p.id)) s.delete(p.id);
                      else s.add(p.id);
                      setSelected(s);
                    }}
                  />
                </Td>
                <Td>
                  <Link to={`/products/${p.id}`} className="font-medium hover:underline">{p.displayTitle}</Link>
                  <div className="text-xs text-muted">
                    {p.sku}
                    {p.warehouse.barcode && ` · ${p.warehouse.barcode}`}
                    {p.parentId && ' · μέγεθος'}
                    {p.variants > 0 && ` · ${p.variants} μεγέθη`}
                  </div>
                  {p.status === 'DRAFT' && p.review.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">{p.review.map((r) => <Badge key={r} tone="warn">{REVIEW[r] ?? r}</Badge>)}</div>
                  )}
                </Td>
                <Td><Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge></Td>
                <Td className="text-right tabular">{money(p.price)}</Td>
                {can('prices.purchase.view') && <Td className="text-right tabular text-fg-2">{money(p.purchasePrice)}</Td>}
                <Td className={`text-right tabular ${p.stock.available <= 0 ? 'text-bad' : ''}`}>{qty(p.stock.available)}</Td>
              </tr>
            ))}
          </Table>
        )}
        <div className="mt-3">
          {list.data && <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => set('page', String(n))} />}
        </div>
      </Card>
    </>
  );
}

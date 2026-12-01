import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Card, Empty, Input, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';

export function Customers() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const rows = useQuery({ queryKey: ['customers', search], queryFn: () => api.get<{ id: number; email: string; full_name: string; phone: string | null; email_verified_at: string | null; orders: number; created_at: string }[]>(`/api/admin/customers${qs({ q: search })}`) });
  return (
    <>
      <PageTitle title="Πελάτες" subtitle="Λογαριασμοί πελατών. Οι επισκέπτες χωρίς λογαριασμό φαίνονται μόνο στις παραγγελίες τους." />
      <Card>
        <form className="mb-4" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
          <Input placeholder="E-mail ή όνομα…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Αναζήτηση" />
        </form>
        {!rows.data?.length ? <Empty title="Κανένας πελάτης" /> : (
          <Table head={<tr><Th>Πελάτης</Th><Th>Τηλέφωνο</Th><Th className="text-right">Παραγγελίες</Th><Th>Εγγραφή</Th></tr>}>
            {rows.data.map((c) => (
              <tr key={c.id}>
                <Td>{c.full_name}<div className="text-xs text-muted">{c.email} {c.email_verified_at ? <Badge tone="ok">επιβεβαιωμένο</Badge> : <Badge>ανεπιβεβαίωτο</Badge>}</div></Td>
                <Td>{c.phone ?? '—'}</Td>
                <Td className="text-right tabular">{c.orders}</Td>
                <Td className="text-fg-2">{when(c.created_at)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

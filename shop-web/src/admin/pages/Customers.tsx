import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, qs } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Empty, Input, Modal, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

type Customer = { id: number; email: string; full_name: string; phone: string | null; email_verified_at: string | null; orders: number; created_at: string };

export function Customers() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const can = useCan();
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<Customer | null>(null);
  const rows = useQuery({ queryKey: ['customers', search], queryFn: () => api.get<Customer[]>(`/api/admin/customers${qs({ q: search })}`) });
  const remove = useMutation({
    mutationFn: (id: number) => api.post<{ ordersKept: number }>(`/api/admin/customers/${id}/delete`),
    onSuccess: (r) => {
      toast.success(`Ο λογαριασμός διαγράφηκε. Παραγγελίες που κρατήθηκαν: ${r.ordersKept}`);
      setRemoving(null);
      qc.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <>
      <PageTitle title="Πελάτες" subtitle="Λογαριασμοί πελατών. Οι επισκέπτες χωρίς λογαριασμό φαίνονται μόνο στις παραγγελίες τους." />
      <Card>
        <form className="mb-4" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
          <Input placeholder="E-mail ή όνομα…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Αναζήτηση" />
        </form>
        {!rows.data?.length ? <Empty title="Κανένας πελάτης" /> : (
          <Table head={<tr><Th>Πελάτης</Th><Th>Τηλέφωνο</Th><Th className="text-right">Παραγγελίες</Th><Th>Εγγραφή</Th><Th className="text-right">Δεδομένα (GDPR)</Th></tr>}>
            {rows.data.map((c) => (
              <tr key={c.id}>
                <Td>{c.full_name}<div className="text-xs text-muted">{c.email} {c.email_verified_at ? <Badge tone="ok">επιβεβαιωμένο</Badge> : <Badge>ανεπιβεβαίωτο</Badge>}</div></Td>
                <Td>{c.phone ?? '—'}</Td>
                <Td className="text-right tabular">{c.orders}</Td>
                <Td className="text-fg-2">{when(c.created_at)}</Td>
                <Td className="text-right whitespace-nowrap">
                  <a className="text-sm text-accent hover:underline" href={`/api/admin/customers/${c.id}/export`} download>Λήψη</a>
                  {can('customers.manage') && (
                    <Button size="sm" variant="ghost" className="ml-2 text-bad" onClick={() => setRemoving(c)}>Διαγραφή</Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Modal
        open={!!removing}
        title="Διαγραφή λογαριασμού πελάτη"
        onClose={() => setRemoving(null)}
        footer={<Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>Οριστική διαγραφή</Button>}
      >
        {removing && (
          <div className="space-y-2 text-sm">
            <p>
              Μόνο αν το ζήτησε ο ίδιος ο πελάτης: <strong>{removing.full_name}</strong> ({removing.email}).
            </p>
            <p className="text-fg-2">
              Διαγράφονται ο λογαριασμός και οι αποθηκευμένες διευθύνσεις. Οι {removing.orders} παραγγελίες του μένουν, χωρίς σύνδεση με λογαριασμό, όπως ορίζει ο νόμος για τα
              λογιστικά. Ο πελάτης ενημερώνεται με e-mail.
            </p>
          </div>
        )}
      </Modal>
    </>
  );
}

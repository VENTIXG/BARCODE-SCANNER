import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { Button, Card, Empty, Input, Select, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

interface Row { id: number; name: string; slug: string; products: number; parent_id?: number | null; sort?: number }

function List({ kind, title }: { kind: 'categories' | 'brands'; title: string }) {
  const can = useCan();
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: [kind], queryFn: () => api.get<Row[]>(`/api/admin/${kind}`) });
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const done = () => qc.invalidateQueries({ queryKey: [kind] });
  const add = useMutation({
    mutationFn: () => api.post(`/api/admin/${kind}`, kind === 'categories' ? { name, parentId: parent ? Number(parent) : null } : { name }),
    onSuccess: () => { setName(''); done(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const rename = useMutation({ mutationFn: ({ id, name }: { id: number; name: string }) => api.patch(`/api/admin/${kind}/${id}`, { name }), onSuccess: done, onError: (e) => toast.error((e as Error).message) });
  const remove = useMutation({ mutationFn: (id: number) => api.del(`/api/admin/${kind}/${id}`), onSuccess: done, onError: (e) => toast.error((e as Error).message) });
  const byId = new Map(rows.data?.map((r) => [r.id, r]));
  return (
    <Card title={title}>
      {can('catalog.manage') && (
        <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
          <Input className="min-w-40 flex-1" placeholder="Όνομα" value={name} onChange={(e) => setName(e.target.value)} aria-label="Νέο όνομα" />
          {kind === 'categories' && (
            <Select className="w-auto" value={parent} onChange={(e) => setParent(e.target.value)} aria-label="Γονική κατηγορία">
              <option value="">Κύρια κατηγορία</option>
              {rows.data?.filter((r) => !r.parent_id).map((r) => <option key={r.id} value={r.id}>μέσα σε: {r.name}</option>)}
            </Select>
          )}
          <Button type="submit" variant="primary" loading={add.isPending}>Προσθήκη</Button>
        </form>
      )}
      {!rows.data?.length ? <Empty title="Τίποτα ακόμα" /> : (
        <Table head={<tr><Th>Όνομα</Th><Th>Διεύθυνση</Th><Th className="text-right">Προϊόντα</Th><Th /></tr>}>
          {rows.data.map((r) => (
            <tr key={r.id}>
              <Td>
                {r.parent_id ? <span className="text-muted">{byId.get(r.parent_id)?.name} › </span> : null}
                {can('catalog.manage') ? (
                  <input className="rounded bg-transparent px-1 hover:bg-surface-2 focus:bg-surface-2" defaultValue={r.name} aria-label="Όνομα" onBlur={(e) => e.target.value.trim() && e.target.value !== r.name && rename.mutate({ id: r.id, name: e.target.value.trim() })} />
                ) : r.name}
              </Td>
              <Td className="text-fg-2">/{kind === 'brands' ? 'brand' : 'c'}/{r.slug}</Td>
              <Td className="text-right tabular">{r.products}</Td>
              <Td className="text-right">
                {can('catalog.manage') && <button className="p-1 text-muted hover:text-bad" aria-label="Διαγραφή" onClick={() => confirm(`Διαγραφή «${r.name}»; Τα προϊόντα μένουν χωρίς ${kind === 'brands' ? 'μάρκα' : 'κατηγορία'}.`) && remove.mutate(r.id)}><Trash2 className="size-4" /></button>}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

export function Catalog() {
  return (
    <>
      <PageTitle title="Κατηγορίες & μάρκες" subtitle="Του καταστήματος· δεν αλλάζουν από την αποθήκη." />
      <div className="grid gap-6 lg:grid-cols-2">
        <List kind="categories" title="Κατηγορίες" />
        <List kind="brands" title="Μάρκες" />
      </div>
    </>
  );
}

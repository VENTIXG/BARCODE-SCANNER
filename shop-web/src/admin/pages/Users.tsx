import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Field, Input, Modal, Select, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan, useMe } from '../session';

const ROLES: Record<string, string> = {
  SUPER_ADMIN: 'Κύριος διαχειριστής',
  ADMIN: 'Διαχειριστής',
  WAREHOUSE_MANAGER: 'Υπεύθυνος αποθήκης',
  PRODUCT_MANAGER: 'Υπεύθυνος προϊόντων',
  ORDER_MANAGER: 'Υπεύθυνος παραγγελιών',
  SUPPORT: 'Εξυπηρέτηση',
  READ_ONLY: 'Μόνο ανάγνωση',
};

export function UsersPage() {
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<{ id: number; email: string; full_name: string; role: string; is_active: boolean; must_change_password: boolean; two_factor: boolean; last_login_at: string | null }[]>('/api/admin/users') });
  const [resetFor, setResetFor] = useState<{ id: number; email: string } | null>(null);
  const reset = useMutation({
    mutationFn: (id: number) => api.post(`/api/admin/users/${id}/reset-two-factor`),
    onSuccess: () => { toast.success('Ο διπλός έλεγχος απενεργοποιήθηκε· ο χρήστης θα τον ρυθμίσει ξανά'); setResetFor(null); qc.invalidateQueries({ queryKey: ['users'] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  const audit = useQuery({ queryKey: ['audit'], queryFn: () => api.get<{ id: number; action: string; entity_type: string | null; entity_id: string | null; user_email: string | null; ip: string | null; created_at: string }[]>('/api/admin/audit?pageSize=100'), enabled: can('audit.view') });
  const [form, setForm] = useState<{ email: string; fullName: string; role: string; password: string } | null>(null);
  const err = (e: unknown) => toast.error((e as Error).message);
  const create = useMutation({ mutationFn: () => api.post('/api/admin/users', form), onSuccess: () => { toast.success('Ο χρήστης θα αλλάξει τον κωδικό στην πρώτη σύνδεση'); setForm(null); qc.invalidateQueries({ queryKey: ['users'] }); }, onError: err });
  const update = useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.patch(`/api/admin/users/${id}`, body), onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }), onError: err });
  return (
    <>
      <PageTitle title="Χρήστες & ιστορικό" actions={<Button variant="primary" onClick={() => setForm({ email: '', fullName: '', role: 'PRODUCT_MANAGER', password: '' })}>Νέος χρήστης</Button>} />
      <Card title="Προσωπικό">
        <Table head={<tr><Th>Χρήστης</Th><Th>Ρόλος</Th><Th>Τελευταία σύνδεση</Th><Th /></tr>}>
          {users.data?.map((u) => (
            <tr key={u.id}>
              <Td>{u.full_name}<div className="text-xs text-muted">{u.email} {!u.is_active && <Badge tone="bad">ανενεργός</Badge>} {u.must_change_password && <Badge tone="warn">προσωρινός κωδικός</Badge>} {u.two_factor ? <Badge tone="ok">2FA</Badge> : null}</div></Td>
              <Td>
                <Select className="w-auto" value={u.role} disabled={u.id === me.id} onChange={(e) => update.mutate({ id: u.id, body: { role: e.target.value } })} aria-label="Ρόλος">
                  {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Td>
              <Td className="text-fg-2">{when(u.last_login_at)}</Td>
              <Td className="text-right">
                {u.id !== me.id && u.two_factor && <Button size="sm" variant="ghost" onClick={() => setResetFor({ id: u.id, email: u.email })}>Επαναφορά 2FA</Button>}
                {u.id !== me.id && <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: u.id, body: { isActive: !u.is_active } })}>{u.is_active ? 'Απενεργοποίηση' : 'Ενεργοποίηση'}</Button>}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {can('audit.view') && (
        <Card title="Ιστορικό ενεργειών" className="mt-6">
          <Table head={<tr><Th>Πότε</Th><Th>Ποιος</Th><Th>Ενέργεια</Th><Th>Σε</Th></tr>}>
            {audit.data?.map((a) => (
              <tr key={a.id}><Td className="text-fg-2">{when(a.created_at)}</Td><Td>{a.user_email ?? 'σύστημα'}</Td><Td className="font-mono text-xs">{a.action}</Td><Td className="text-fg-2">{a.entity_type} {a.entity_id}</Td></tr>
            ))}
          </Table>
        </Card>
      )}
      <Modal
        open={!!resetFor}
        title="Επαναφορά διπλού ελέγχου;"
        onClose={() => setResetFor(null)}
        footer={<><Button variant="ghost" onClick={() => setResetFor(null)}>Άκυρο</Button><Button variant="danger" loading={reset.isPending} onClick={() => resetFor && reset.mutate(resetFor.id)}>Επαναφορά</Button></>}
      >
        <p className="text-sm">Για όταν ο χρήστης {resetFor?.email} έχασε το κινητό και τους κωδικούς ανάκτησης. Αποσυνδέεται από παντού και συνδέεται ξανά μόνο με τον κωδικό του, ώσπου να ρυθμίσει νέο διπλό έλεγχο.</p>
      </Modal>
      <Modal open={!!form} title="Νέος χρήστης" onClose={() => setForm(null)} footer={<Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>Δημιουργία</Button>}>
        {form && (
          <div className="space-y-4">
            <Field label="Ονοματεπώνυμο"><Input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></Field>
            <Field label="E-mail"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Ρόλος"><Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{Object.entries(ROLES).filter(([k]) => k !== 'SUPER_ADMIN' || me.role === 'SUPER_ADMIN').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <Field label="Προσωρινός κωδικός" hint="Τουλάχιστον 10 χαρακτήρες με γράμματα και αριθμούς. Θα τον αλλάξει στην πρώτη σύνδεση."><Input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}

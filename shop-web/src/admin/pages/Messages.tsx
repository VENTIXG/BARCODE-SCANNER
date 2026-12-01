import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Empty, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

export function Messages() {
  const can = useCan();
  const qc = useQueryClient();
  const notes = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ id: number; type: string; message: string; entity_type: string | null; entity_id: string | null; created_at: string; read_at: string | null }[]>('/api/admin/notifications') });
  const mails = useQuery({ queryKey: ['emails'], queryFn: () => api.get<{ id: number; to_address: string; subject: string; body: string; status: string; created_at: string }[]>('/api/admin/emails'), enabled: can('settings.manage') });
  const read = useMutation({ mutationFn: () => api.post('/api/admin/notifications/read'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  return (
    <>
      <PageTitle title="Ειδοποιήσεις & e-mail" />
      <Card title="Ειδοποιήσεις" actions={<Button size="sm" onClick={() => read.mutate()}>Όλες διαβασμένες</Button>}>
        {!notes.data?.length ? <Empty title="Καμία ειδοποίηση" /> : (
          <ul className="divide-y divide-line">
            {notes.data.map((n) => (
              <li key={n.id} className={`flex flex-wrap gap-3 py-2.5 text-sm ${n.read_at ? 'text-fg-2' : 'font-medium'}`}>
                <span className="w-32 shrink-0 text-fg-2">{when(n.created_at)}</span>
                <span className="flex-1">
                  {n.entity_type === 'order' ? <Link className="hover:underline" to={`/orders/${n.entity_id}`}>{n.message}</Link> : n.message}
                </span>
                {n.type === 'ORDER_ATTENTION' && <Badge tone="bad">έλεγχος</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {can('settings.manage') && (
        <Card title="E-mail προς πελάτες" className="mt-6">
          <p className="mb-3 text-sm text-warn">Δεν έχει οριστεί υπηρεσία αποστολής e-mail: τα μηνύματα κρατούνται εδώ και <strong>δεν</strong> φεύγουν προς τους πελάτες.</p>
          <Table head={<tr><Th>Πότε</Th><Th>Προς</Th><Th>Θέμα</Th><Th>Κατάσταση</Th></tr>}>
            {mails.data?.map((m) => (
              <tr key={m.id}>
                <Td className="text-fg-2">{when(m.created_at)}</Td>
                <Td>{m.to_address}</Td>
                <Td><details><summary className="cursor-pointer">{m.subject}</summary><pre className="mt-2 text-xs whitespace-pre-wrap text-fg-2">{m.body}</pre></details></Td>
                <Td><Badge tone={m.status === 'sent' ? 'ok' : m.status === 'failed' ? 'bad' : 'neutral'}>{m.status === 'captured' ? 'δεν στάλθηκε' : m.status}</Badge></Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </>
  );
}

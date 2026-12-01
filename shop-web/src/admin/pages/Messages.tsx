import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { api, qs } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Empty, Select, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';
import { mailError, type MailStatus } from './EmailSettings';

interface Mail {
  id: number;
  to_address: string;
  subject: string;
  body: string;
  template: string;
  status: 'captured' | 'pending' | 'sent' | 'failed';
  error: string | null;
  attempts: number;
  next_attempt_at: string | null;
  sent_at: string | null;
  created_at: string;
}

const STATUS: Record<Mail['status'], [string, 'ok' | 'warn' | 'bad' | 'neutral']> = {
  sent: ['στάλθηκε', 'ok'],
  pending: ['σε αναμονή', 'warn'],
  failed: ['απέτυχε', 'bad'],
  captured: ['δεν στάλθηκε', 'neutral'],
};

function Mails() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const mail = useQuery({ queryKey: ['email-settings'], queryFn: () => api.get<MailStatus>('/api/admin/email-settings') });
  const mails = useQuery({
    queryKey: ['emails', status],
    queryFn: () => api.get<Mail[]>(`/api/admin/emails${qs({ status, pageSize: 100 })}`),
    refetchInterval: 15_000,
  });
  const send = useMutation({
    mutationFn: (id: number) => api.post(`/api/admin/emails/${id}/send`),
    onSuccess: () => {
      toast.success('Μπήκε στην ουρά αποστολής');
      qc.invalidateQueries({ queryKey: ['emails'] });
      qc.invalidateQueries({ queryKey: ['email-settings'] });
    },
    onError: (e) => toast.error(mailError(e)),
  });
  const configured = mail.data?.configured;
  return (
    <Card
      title="E-mail προς πελάτες"
      className="mt-6"
      actions={
        <Select aria-label="Κατάσταση" value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 w-40 text-xs">
          <option value="">Όλα</option>
          <option value="pending">Σε αναμονή</option>
          <option value="failed">Απέτυχαν</option>
          <option value="sent">Στάλθηκαν</option>
          <option value="captured">Δεν στάλθηκαν</option>
        </Select>
      }
    >
      {mail.data && !configured && (
        <p className="mb-3 text-sm text-warn">
          Δεν έχει οριστεί αποστολή e-mail: τα μηνύματα κρατούνται εδώ και <strong>δεν</strong> φεύγουν προς τους πελάτες.{' '}
          <Link to="/settings" className="underline">Ρύθμιση στο Ρυθμίσεις → Αποστολή e-mail</Link>
        </p>
      )}
      {!mails.data?.length ? (
        <Empty title="Κανένα μήνυμα" />
      ) : (
        <Table head={<tr><Th>Πότε</Th><Th>Προς</Th><Th>Θέμα</Th><Th>Κατάσταση</Th><Th /></tr>}>
          {mails.data.map((m) => (
            <tr key={m.id}>
              <Td className="whitespace-nowrap text-fg-2">{when(m.created_at)}</Td>
              <Td>{m.to_address}</Td>
              <Td>
                <details>
                  <summary className="cursor-pointer">{m.subject}</summary>
                  <pre className="mt-2 text-xs whitespace-pre-wrap text-fg-2">{m.body}</pre>
                </details>
              </Td>
              <Td>
                <Badge tone={STATUS[m.status][1]}>{STATUS[m.status][0]}</Badge>
                <div className="mt-1 max-w-72 text-xs text-fg-2">
                  {m.status === 'sent' && m.sent_at && when(m.sent_at)}
                  {m.status === 'pending' && m.attempts > 0 && `${m.attempts} προσπάθειες · επόμενη ${when(m.next_attempt_at)}`}
                  {m.status === 'captured' && 'χωρίς mail server'}
                  {m.error && m.status !== 'sent' && <div className="break-words text-bad">{m.error}</div>}
                </div>
              </Td>
              <Td className="text-right">
                {configured && (m.status === 'failed' || m.status === 'captured') && (
                  <Button size="sm" loading={send.isPending && send.variables === m.id} onClick={() => send.mutate(m.id)}>
                    {m.status === 'failed' ? 'Ξανά αποστολή' : 'Αποστολή'}
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

export function Messages() {
  const can = useCan();
  const qc = useQueryClient();
  const notes = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ id: number; type: string; message: string; entity_type: string | null; entity_id: string | null; created_at: string; read_at: string | null }[]>('/api/admin/notifications') });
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
                {n.type === 'EMAIL_FAILED' && <Badge tone="bad">e-mail</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {can('settings.manage') && <Mails />}
    </>
  );
}

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, qs } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Select, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

interface Status { last_event_at: string | null; events_24h: number; rejected_24h: number; synced_products: number; keys: string[]; held: { id: number; event_id: string; would_archive: number; total: number; received_at: string }[] }
interface Ev { id: number; event_id: string; type: string; external_id: string | null; version: string | null; status: string; message: string | null; received_at: string }

const TONE: Record<string, 'ok' | 'neutral' | 'warn' | 'bad'> = { applied: 'ok', stale: 'neutral', held: 'warn', rejected: 'bad' };

export function Integration() {
  const can = useCan();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const s = useQuery({ queryKey: ['integration'], queryFn: () => api.get<Status>('/api/admin/integration'), refetchInterval: 15_000 });
  const ev = useQuery({ queryKey: ['integration', 'events', status], queryFn: () => api.get<Ev[]>(`/api/admin/integration/events${qs({ status, pageSize: 100 })}`), refetchInterval: 15_000 });
  const held = useMutation({
    mutationFn: ({ id, action }: { id: number; action: 'apply' | 'discard' }) => api.post<{ archived: number }>(`/api/admin/integration/held/${id}/${action}`),
    onSuccess: (r) => { toast.success(`Έγινε${r.archived ? `: ${r.archived} αρχειοθετήθηκαν` : ''}`); qc.invalidateQueries({ queryKey: ['integration'] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  const d = s.data;
  const stale = d?.last_event_at ? Date.now() - new Date(d.last_event_at).getTime() > 30 * 60_000 : true;
  return (
    <>
      <PageTitle title="Συγχρονισμός αποθήκης" subtitle="Η αποθήκη στέλνει κάθε αλλαγή προϊόντος, αποθέματος και τιμής σε περίπου ένα δευτερόλεπτο." />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Card><div className="text-xs text-muted">Τελευταίο μήνυμα</div><div className="mt-1 font-semibold">{when(d?.last_event_at)}</div>{stale && <Badge tone="warn">Καμία επαφή πάνω από 30′</Badge>}</Card>
        <Card><div className="text-xs text-muted">Μηνύματα 24 ωρών</div><div className="mt-1 text-xl font-semibold tabular">{d?.events_24h ?? '—'}</div></Card>
        <Card><div className="text-xs text-muted">Απορρίψεις 24 ωρών</div><div className={`mt-1 text-xl font-semibold tabular ${d?.rejected_24h ? 'text-bad' : ''}`}>{d?.rejected_24h ?? '—'}</div></Card>
        <Card><div className="text-xs text-muted">Προϊόντα από την αποθήκη</div><div className="mt-1 text-xl font-semibold tabular">{d?.synced_products ?? '—'}</div></Card>
      </div>
      {!!d?.held.length && (
        <Card title="Λίστες προϊόντων σε αναμονή" className="mb-6">
          <p className="mb-3 text-sm text-fg-2">Η αποθήκη έστειλε πλήρη λίστα προϊόντων όπου λείπουν πολλά. Για ασφάλεια δεν αρχειοθετήθηκε τίποτα. Αν η λίστα είναι σωστή (π.χ. διαγράψατε πολλά), εφαρμόστε τη.</p>
          <Table head={<tr><Th>Πότε</Th><Th className="text-right">Θα αρχειοθετηθούν</Th><Th /></tr>}>
            {d.held.map((h) => (
              <tr key={h.id}>
                <Td>{when(h.received_at)}</Td>
                <Td className="text-right tabular">{h.would_archive} από {h.total}</Td>
                <Td className="text-right">
                  {can('integration.manage') && (
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="danger" onClick={() => confirm(`Αρχειοθέτηση ${h.would_archive} προϊόντων;`) && held.mutate({ id: h.id, action: 'apply' })}>Εφαρμογή</Button>
                      <Button size="sm" onClick={() => held.mutate({ id: h.id, action: 'discard' })}>Απόρριψη</Button>
                    </div>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <Card title="Ιστορικό μηνυμάτων" actions={<Select className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Φίλτρο"><option value="">Όλα</option><option value="applied">Εφαρμόστηκαν</option><option value="stale">Παλιά (αγνοήθηκαν)</option><option value="held">Σε αναμονή</option><option value="rejected">Απορρίφθηκαν</option></Select>}>
        <Table head={<tr><Th>Πότε</Th><Th>Είδος</Th><Th>Προϊόν</Th><Th>Αποτέλεσμα</Th></tr>}>
          {ev.data?.map((e) => (
            <tr key={e.id}>
              <Td className="text-fg-2">{when(e.received_at)}</Td>
              <Td className="font-mono text-xs">{e.type}</Td>
              <Td>{e.external_id ?? '—'}</Td>
              <Td><Badge tone={TONE[e.status]}>{e.status}</Badge>{e.message && <div className="text-xs text-fg-2">{e.message}</div>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <p className="mt-4 text-xs text-muted">Κλειδιά σύνδεσης σε χρήση: {d?.keys.join(', ') || 'κανένα (ορίστε WAREHOUSE_KEYS)'}</p>
    </>
  );
}

import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import { api } from '../../lib/api';
import { money, parseAmount, when } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, Spinner, Table, Td, Th } from '../../lib/ui';
import { useCan } from '../session';
import { ORDER_STATUS, PAY_STATUS, PAYMENT } from './Orders';

interface Order {
  id: number;
  number: string;
  status: string;
  payment_method: string;
  payment_status: string;
  stock_status: string;
  email: string;
  phone: string | null;
  shipping_method: string;
  shipping_address: Record<string, string>;
  billing_address: Record<string, string> | null;
  subtotal: string;
  discount_total: string;
  shipping_total: string;
  cod_fee: string;
  tax_total: string;
  grand_total: string;
  refunded_total: string;
  discount_code: string | null;
  customer_notes: string | null;
  attention: string | null;
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  invoice: { company: string; vatNumber: string; taxOffice?: string | null; activity?: string | null } | null;
  created_at: string;
  items: { id: number; sku: string; title: string; quantity: number; unit_price: string; discount: string; tax_rate: string; line_total: string }[];
  events: { type: string; message: string | null; created_at: string; user_email: string | null }[];
  payments: { id: number; provider: string; provider_ref: string | null; amount: string; status: string }[];
  refunds: { id: number; amount: string; reason: string; status: string; created_at: string }[];
  commitments: { id: number; kind: string; status: string; message: string | null; warehouse_ref: string | null; created_at: string }[];
}

const STOCK: Record<string, string> = { reserved: 'Δεσμευμένο', committing: 'Στην αποθήκη για εξαγωγή', committed: 'Βγήκε από την αποθήκη', released: 'Αποδεσμεύτηκε', returned: 'Επέστρεψε στην αποθήκη' };

/** Why an order needs a person (the server stores a code and an English note), in Greek. */
function attentionText(a: string) {
  const i = a.indexOf(':');
  const code = i > 0 ? a.slice(0, i) : a;
  const detail = i > 0 ? a.slice(i + 1).trim() : '';
  switch (code) {
    case 'STOCK_UNCONFIRMED': {
      const since = /since (.+)$/.exec(detail)?.[1];
      const last = since && since !== 'never' ? when(since) : 'ποτέ';
      return `Η παραγγελία έγινε χωρίς πρόσφατη επικοινωνία με την αποθήκη (τελευταία: ${last}). Ελέγξτε ότι υπάρχει το απόθεμα.`;
    }
    case 'PAID_AFTER_CANCEL':
      return 'Πληρώθηκε αφού είχε ακυρωθεί: επιστρέψτε τα χρήματα ή φτιάξτε ξανά την παραγγελία.';
    case 'CANCELLED_PAID':
      return 'Ακυρώθηκε ενώ είχε πληρωθεί: επιστρέψτε τα χρήματα στον πελάτη.';
    case 'WAREHOUSE_REFUSED':
      return `Η αποθήκη δεν δέχτηκε την κίνηση του αποθέματος${detail && detail !== 'no reason given' ? ` (${detail})` : ''}. Ελέγξτε το απόθεμα στην αποθήκη.`;
    case 'PAYMENT_AMOUNT_MISMATCH':
      return 'Το ποσό που πληρώθηκε με κάρτα διαφέρει από το σύνολο της παραγγελίας και δεν καταχωρήθηκε ως πληρωμή. Ελέγξτε το στο Stripe.';
    default:
      return a;
  }
}

export function OrderDetail() {
  const id = Number(useParams().id);
  const can = useCan();
  const qc = useQueryClient();
  const o = useQuery({ queryKey: ['order', id], queryFn: () => api.get<Order>(`/api/admin/orders/${id}`), refetchInterval: 20_000 });
  const [dialog, setDialog] = useState<'ship' | 'cancel' | 'refund' | null>(null);
  const [form, setForm] = useState({ carrier: '', tracking: '', reason: '', amount: '' });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api.post(`/api/admin/orders/${id}/${path}`, body),
    onSuccess: () => {
      toast.success('Έγινε');
      setDialog(null);
      qc.invalidateQueries({ queryKey: ['order', id] });
      qc.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (o.isLoading) return <Spinner />;
  if (o.error) return <ErrorBox error={o.error} />;
  const d = o.data!;
  const manage = can('orders.manage');
  const a = d.shipping_address;
  const refundable = ['paid', 'partially_refunded'].includes(d.payment_status);
  return (
    <>
      <Link to="/orders" className="mb-4 inline-flex items-center gap-1 text-sm text-fg-2 hover:text-fg"><ArrowLeft className="size-4" /> Παραγγελίες</Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[34px] leading-[1.05] font-light tracking-[-0.025em] sm:text-[40px]">Παραγγελία {d.number}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-2">
            <Badge tone={ORDER_STATUS[d.status]?.tone}>{ORDER_STATUS[d.status]?.label}</Badge>
            <span>{PAYMENT[d.payment_method]} · {PAY_STATUS[d.payment_status]}</span>
            <span>· {STOCK[d.stock_status]}</span>
            <span>· {when(d.created_at)}</span>
          </div>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            {d.payment_method !== 'card' && ['AWAITING_PAYMENT', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(d.status) && d.payment_status === 'unpaid' && (
              <Button variant="primary" onClick={() => confirm('Καταχώρηση πληρωμής;') && act.mutate({ path: 'mark-paid' })}>Πληρώθηκε</Button>
            )}
            {d.status === 'CONFIRMED' && <Button onClick={() => act.mutate({ path: 'process' })}>Σε προετοιμασία</Button>}
            {['CONFIRMED', 'PROCESSING'].includes(d.status) && <Button variant="primary" disabled={d.stock_status !== 'committed'} title={d.stock_status !== 'committed' ? 'Περιμένει το δελτίο της αποθήκης' : undefined} onClick={() => setDialog('ship')}>Αποστολή</Button>}
            {d.status === 'SHIPPED' && <Button onClick={() => act.mutate({ path: 'deliver' })}>Παραδόθηκε</Button>}
            {['SHIPPED', 'DELIVERED'].includes(d.status) && <Button onClick={() => confirm('Το δέμα επέστρεψε; Το απόθεμα θα ξαναμπεί στην αποθήκη.') && act.mutate({ path: 'return-received' })}>Επιστροφή δέματος</Button>}
            {['PENDING', 'AWAITING_PAYMENT', 'CONFIRMED', 'PROCESSING'].includes(d.status) && <Button variant="ghost" onClick={() => setDialog('cancel')}>Ακύρωση</Button>}
            {can('refunds.manage') && refundable && <Button variant="ghost" onClick={() => setDialog('refund')}>Επιστροφή χρημάτων</Button>}
          </div>
        )}
      </div>
      {d.attention && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border border-bad/30 bg-bad-soft p-4 text-sm text-bad">
          <AlertTriangle className="size-5" />
          <span className="flex-1">{attentionText(d.attention)}</span>
          {manage && <Button size="sm" onClick={() => act.mutate({ path: 'clear-attention' })}>Το είδα</Button>}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card title="Είδη">
            <Table head={<tr><Th>Προϊόν</Th><Th className="text-right">Ποσ.</Th><Th className="text-right">Τιμή</Th><Th className="text-right">ΦΠΑ</Th><Th className="text-right">Σύνολο</Th></tr>}>
              {d.items.map((i) => (
                <tr key={i.id}>
                  <Td>{i.title}<div className="text-xs text-muted">{i.sku}</div></Td>
                  <Td className="text-right tabular">{i.quantity}</Td>
                  <Td className="text-right tabular">{money(i.unit_price)}</Td>
                  <Td className="text-right tabular">{Number(i.tax_rate)}%</Td>
                  <Td className="text-right tabular">{money(i.line_total)}</Td>
                </tr>
              ))}
            </Table>
            <dl className="mt-4 ml-auto max-w-xs space-y-1 text-sm">
              {[
                ['Υποσύνολο', d.subtotal],
                [`Έκπτωση${d.discount_code ? ` (${d.discount_code})` : ''}`, `-${d.discount_total}`],
                ['Μεταφορικά', d.shipping_total],
                ['Αντικαταβολή', d.cod_fee],
              ].filter(([, v]) => !['0.00', '-0.00'].includes(v)).map(([k, v]) => (
                <div key={k} className="flex justify-between"><dt className="text-fg-2">{k}</dt><dd className="tabular">{money(v)}</dd></div>
              ))}
              <div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>Σύνολο</dt><dd className="tabular">{money(d.grand_total)}</dd></div>
              <div className="flex justify-between text-xs text-muted"><dt>εκ των οποίων ΦΠΑ</dt><dd className="tabular">{money(d.tax_total)}</dd></div>
              {d.refunded_total !== '0.00' && <div className="flex justify-between text-bad"><dt>Επιστράφηκαν</dt><dd className="tabular">{money(d.refunded_total)}</dd></div>}
            </dl>
          </Card>
          <Card title="Πορεία">
            <ol className="space-y-2 text-sm">
              {d.events.map((e, i) => (
                <li key={i} className="flex gap-3">
                  <span className="w-32 shrink-0 text-fg-2">{when(e.created_at)}</span>
                  <span><strong className="font-medium">{e.type}</strong>{e.message && ` · ${e.message}`}{e.user_email && <span className="text-muted"> · {e.user_email}</span>}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Πελάτης & αποστολή">
            <p className="text-sm">{a.fullName}<br />{a.street}<br />{a.postalCode} {a.city}{a.region ? `, ${a.region}` : ''}<br />{a.country}</p>
            <p className="mt-3 text-sm"><a className="hover:underline" href={`mailto:${d.email}`}>{d.email}</a>{d.phone && <><br /><a href={`tel:${d.phone}`}>{d.phone}</a></>}</p>
            <p className="mt-3 text-sm text-fg-2">
              Τρόπος: {d.shipping_method}
              {d.tracking_number && <><br />{d.carrier} {d.tracking_number}</>}
              {d.tracking_url && <><br /><a className="text-accent hover:underline" href={d.tracking_url} target="_blank" rel="noreferrer">Παρακολούθηση αποστολής</a></>}
            </p>
            {d.invoice ? (
              <div className="mt-3 rounded border border-line p-2 text-sm">
                <p className="font-medium">Τιμολόγιο</p>
                <p className="text-fg-2">
                  {d.invoice.company}
                  <br />
                  ΑΦΜ {d.invoice.vatNumber}
                  {d.invoice.taxOffice && <> · ΔΟΥ {d.invoice.taxOffice}</>}
                  {d.invoice.activity && <><br />{d.invoice.activity}</>}
                </p>
              </div>
            ) : (
              <p className="mt-3 text-sm text-fg-2">Παραστατικό: απόδειξη</p>
            )}
            {d.customer_notes && <p className="mt-3 rounded bg-surface-2 p-2 text-sm">{d.customer_notes}</p>}
          </Card>
          <Card title="Αποθήκη">
            {d.commitments.length === 0 ? <p className="text-sm text-muted">Τίποτα ακόμα· το απόθεμα είναι δεσμευμένο.</p> : (
              <ul className="space-y-2 text-sm">
                {d.commitments.map((c) => (
                  <li key={c.id}>
                    <strong className="font-medium">{c.kind === 'dispatch' ? 'Δελτίο εξαγωγής' : 'Παραλαβή επιστροφής'}</strong>{' '}
                    <Badge tone={c.status === 'applied' ? 'ok' : c.status === 'failed' ? 'bad' : 'warn'}>{{ applied: 'έγινε', failed: 'απέτυχε', pending: 'σε αναμονή' }[c.status]}</Badge>
                    {c.warehouse_ref && <span className="text-fg-2"> {c.warehouse_ref}</span>}
                    {c.message && <div className="text-xs text-bad">{c.message}</div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Πληρωμές">
            {d.payments.length === 0 && d.refunds.length === 0 ? <p className="text-sm text-muted">Καμία ακόμα.</p> : (
              <ul className="space-y-1 text-sm">
                {d.payments.map((p) => <li key={p.id}>{p.provider} · {money(p.amount)} · {p.status}</li>)}
                {d.refunds.map((r) => <li key={`r${r.id}`} className="text-bad">Επιστροφή {money(r.amount)} · {r.reason} · {r.status}</li>)}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Modal open={dialog === 'ship'} title="Αποστολή" onClose={() => setDialog(null)} footer={<Button variant="primary" loading={act.isPending} onClick={() => act.mutate({ path: 'ship', body: { carrier: form.carrier || undefined, trackingNumber: form.tracking || undefined } })}>Καταχώρηση</Button>}>
        <div className="space-y-4">
          <Field label="Courier" hint="κενό: ο courier του τρόπου αποστολής"><Input value={form.carrier} onChange={(e) => setForm({ ...form, carrier: e.target.value })} placeholder="ACS, ΕΛΤΑ, Geniki…" /></Field>
          <Field label="Αριθμός αποστολής"><Input value={form.tracking} onChange={(e) => setForm({ ...form, tracking: e.target.value })} /></Field>
          <p className="text-xs text-muted">Ο πελάτης ειδοποιείται με e-mail, με σύνδεσμο παρακολούθησης αν ο τρόπος αποστολής έχει σελίδα παρακολούθησης.</p>
        </div>
      </Modal>
      <Modal open={dialog === 'cancel'} title="Ακύρωση παραγγελίας" onClose={() => setDialog(null)} footer={<Button variant="danger" disabled={!form.reason.trim()} loading={act.isPending} onClick={() => act.mutate({ path: 'cancel', body: { reason: form.reason } })}>Ακύρωση παραγγελίας</Button>}>
        <Field label="Αιτία" hint="Τη βλέπει ο πελάτης στο e-mail."><Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
        <p className="mt-3 text-sm text-fg-2">Το απόθεμα αποδεσμεύεται· αν έχει ήδη βγει από την αποθήκη, ξαναμπαίνει με δελτίο παραλαβής.{d.payment_status === 'paid' && ' Η παραγγελία είναι πληρωμένη: μετά κάντε επιστροφή χρημάτων.'}</p>
      </Modal>
      <Modal open={dialog === 'refund'} title="Επιστροφή χρημάτων" onClose={() => setDialog(null)} footer={<Button variant="danger" disabled={!parseAmount(form.amount) || !form.reason.trim()} loading={act.isPending} onClick={() => act.mutate({ path: 'refund', body: { amount: parseAmount(form.amount), reason: form.reason } })}>Επιστροφή</Button>}>
        <div className="space-y-4">
          <Field label="Ποσό" hint={`Έως ${money(Number(d.grand_total) - Number(d.refunded_total))}`}><Input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="Αιτία"><Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
          <p className="text-xs text-muted">{d.payment_method === 'card' ? 'Επιστρέφεται στην κάρτα μέσω του παρόχου.' : 'Καταγράφεται εδώ· τα χρήματα τα επιστρέφετε εσείς (π.χ. με κατάθεση).'}</p>
        </div>
      </Modal>
    </>
  );
}

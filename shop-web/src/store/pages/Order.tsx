import { useEffect } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { api } from '../../lib/api';
import { money, when } from '../../lib/format';
import { Spinner } from '../../lib/ui';

const STATUS: Record<string, string> = {
  PENDING: 'Αναμένεται η πληρωμή με κάρτα', AWAITING_PAYMENT: 'Αναμένεται η κατάθεση', CONFIRMED: 'Επιβεβαιώθηκε', PROCESSING: 'Ετοιμάζεται',
  SHIPPED: 'Απεστάλη', DELIVERED: 'Παραδόθηκε', CANCELLED: 'Ακυρώθηκε', RETURNED: 'Επιστράφηκε', REFUNDED: 'Έγινε επιστροφή χρημάτων',
};

interface O { number: string; status: string; payment_method: string; payment_status: string; grand_total: string; subtotal: string; shipping_total: string; cod_fee: string; discount_total: string; tax_total: string; carrier: string | null; tracking_number: string | null; tracking_url: string | null; invoice: { company: string; vatNumber: string; taxOffice?: string | null } | null; created_at: string; bank_details?: string; checkout_url: string | null; shipping_address: Record<string, string>; items: { sku: string; title: string; quantity: number; line_total: string }[] }

export function OrderPage() {
  const { number } = useParams();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const o = useQuery({ queryKey: ['order', number, token], queryFn: () => api.get<O>(`/api/v1/store/orders/${number}${token ? `?token=${encodeURIComponent(token)}` : ''}`), refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? 5000 : false) });
  useEffect(() => { document.title = `Παραγγελία ${number}`; }, [number]);
  if (o.isLoading) return <Spinner />;
  if (!o.data) return <div className="py-16 text-center"><p>Η παραγγελία δεν βρέθηκε. Ανοίξτε τον σύνδεσμο από το e-mail σας.</p></div>;
  const d = o.data;
  return (
    <div className="mx-auto max-w-2xl">
      {params.get('new') && (
        <div className="mb-8 flex items-center gap-3 rounded-lg bg-ok-soft p-4 text-ok"><CheckCircle2 className="size-6" /><span>Ευχαριστούμε! Λάβαμε την παραγγελία σας.</span></div>
      )}
      <h1 className="font-display text-3xl">Παραγγελία {d.number}</h1>
      <p className="mt-1 text-fg-2">{when(d.created_at)} · <strong className="text-fg">{STATUS[d.status] ?? d.status}</strong></p>
      {d.status === 'PENDING' && d.checkout_url && <a href={d.checkout_url} className="mt-4 inline-flex h-11 items-center rounded-md bg-accent px-5 font-medium text-white dark:text-bg">Συνέχεια πληρωμής</a>}
      {d.bank_details && (
        <div className="mt-6 rounded-lg border border-line bg-surface p-4 text-sm">
          <p className="font-medium">Στοιχεία κατάθεσης</p>
          <p className="mt-2 whitespace-pre-line">{d.bank_details}</p>
          <p className="mt-2">Ποσό: <strong>{money(d.grand_total)}</strong> · Αιτιολογία: <strong>{d.number}</strong></p>
        </div>
      )}
      {d.tracking_number && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <p>Αποστολή με {d.carrier ?? 'courier'}: <strong>{d.tracking_number}</strong></p>
          {d.tracking_url && (
            <a href={d.tracking_url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-md border border-line px-3 font-medium hover:bg-surface-2">
              Παρακολούθηση αποστολής
            </a>
          )}
        </div>
      )}
      {d.invoice && (
        <p className="mt-4 text-sm text-fg-2">
          Τιμολόγιο: {d.invoice.company} · ΑΦΜ {d.invoice.vatNumber}
          {d.invoice.taxOffice && <> · ΔΟΥ {d.invoice.taxOffice}</>}
        </p>
      )}
      <ul className="mt-8 divide-y divide-line border-y border-line text-sm">
        {d.items.map((i) => <li key={i.sku} className="flex justify-between gap-3 py-3"><span>{i.quantity} × {i.title}</span><span className="tabular">{money(i.line_total)}</span></li>)}
      </ul>
      <dl className="mt-4 ml-auto max-w-xs space-y-1 text-sm">
        <div className="flex justify-between"><dt>Υποσύνολο</dt><dd className="tabular">{money(d.subtotal)}</dd></div>
        {d.discount_total !== '0.00' && <div className="flex justify-between"><dt>Έκπτωση</dt><dd className="tabular">-{money(d.discount_total)}</dd></div>}
        <div className="flex justify-between"><dt>Μεταφορικά</dt><dd className="tabular">{money(d.shipping_total)}</dd></div>
        {d.cod_fee !== '0.00' && <div className="flex justify-between"><dt>Αντικαταβολή</dt><dd className="tabular">{money(d.cod_fee)}</dd></div>}
        <div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>Σύνολο</dt><dd className="tabular">{money(d.grand_total)}</dd></div>
        <div className="flex justify-between text-xs text-muted"><dt>εκ των οποίων ΦΠΑ</dt><dd className="tabular">{money(d.tax_total)}</dd></div>
      </dl>
      <p className="mt-8 text-sm text-fg-2">Αποστολή σε: {d.shipping_address.fullName}, {d.shipping_address.street}, {d.shipping_address.postalCode} {d.shipping_address.city}</p>
      <Link to="/shop" className="mt-8 inline-block text-accent hover:underline">Συνέχεια αγορών</Link>
    </div>
  );
}

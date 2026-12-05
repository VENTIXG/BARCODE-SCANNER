import { Link, useParams, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Check, Landmark, Package } from 'lucide-react';
import { api } from '../../lib/api';
import { money, onDay } from '../../lib/format';
import { useT, useTitle } from '../i18n';
import { Loading, btnClass } from '../kit';

const STATUS: Record<string, string> = {
  PENDING: 'Αναμένεται η πληρωμή με κάρτα',
  AWAITING_PAYMENT: 'Αναμένεται η κατάθεση',
  CONFIRMED: 'Επιβεβαιώθηκε',
  PROCESSING: 'Ετοιμάζεται',
  SHIPPED: 'Απεστάλη',
  DELIVERED: 'Παραδόθηκε',
  CANCELLED: 'Ακυρώθηκε',
  RETURNED: 'Επιστράφηκε',
  REFUNDED: 'Έγινε επιστροφή χρημάτων',
};
/** The usual way of an order, for the timeline. */
const FLOW = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'] as const;
const FLOW_LABEL: Record<(typeof FLOW)[number], string> = { CONFIRMED: 'Επιβεβαίωση', PROCESSING: 'Ετοιμασία', SHIPPED: 'Αποστολή', DELIVERED: 'Παράδοση' };

interface O {
  number: string;
  status: string;
  payment_method: string;
  payment_status: string;
  grand_total: string;
  subtotal: string;
  shipping_total: string;
  cod_fee: string;
  discount_total: string;
  tax_total: string;
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  invoice: { company: string; vatNumber: string; taxOffice?: string | null } | null;
  created_at: string;
  bank_details?: string;
  checkout_url: string | null;
  shipping_address: Record<string, string>;
  items: { sku: string; title: string; quantity: number; line_total: string }[];
}

/** A check mark that draws itself. */
function DrawnCheck() {
  return (
    <svg viewBox="0 0 52 52" className="size-16" aria-hidden>
      <circle cx="26" cy="26" r="24" fill="none" stroke="currentColor" strokeWidth="2" className="[stroke-dasharray:151] [stroke-dashoffset:151] motion-safe:animate-[draw_0.9s_var(--ease-out-expo)_forwards] motion-reduce:[stroke-dashoffset:0]" />
      <path d="M15 27l7 7 15-16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="[stroke-dasharray:40] [stroke-dashoffset:40] motion-safe:animate-[draw_0.6s_0.6s_var(--ease-out-expo)_forwards] motion-reduce:[stroke-dashoffset:0]" />
    </svg>
  );
}

function Timeline({ status }: { status: string }) {
  const { t } = useT();
  const at = FLOW.indexOf(status as (typeof FLOW)[number]);
  if (at < 0) return null;
  return (
    <ol className="mt-10 flex items-start" aria-label={t('Πορεία παραγγελίας')}>
      {FLOW.map((s, i) => (
        <li key={s} className="relative flex flex-1 flex-col items-center text-center" aria-current={i === at ? 'step' : undefined}>
          {/* From the previous step's dot to this one's. */}
          {i > 0 && <span className={clsx('absolute top-[13px] right-1/2 h-0.5 w-full rounded-full', i <= at ? 'bg-accent' : 'bg-line-strong')} aria-hidden />}
          <span className={clsx('relative z-10 flex size-7 items-center justify-center rounded-full border-2 transition-colors', i <= at ? 'border-accent bg-accent text-on-accent' : 'border-line-strong bg-bg text-muted')}>
            {i < at ? <Check className="size-3.5" /> : <span className="size-1.5 rounded-full bg-current" />}
          </span>
          <p className={clsx('mt-2 text-[12px]', i <= at ? 'font-medium text-fg' : 'text-muted')}>{t(FLOW_LABEL[s])}</p>
        </li>
      ))}
    </ol>
  );
}

export function OrderPage() {
  const { t } = useT();
  const { number } = useParams();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const o = useQuery({
    queryKey: ['order', number, token],
    queryFn: () => api.get<O>(`/api/v1/store/orders/${number}${token ? `?token=${encodeURIComponent(token)}` : ''}`),
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? 5000 : false),
  });
  useTitle(t('Παραγγελία {number}', { number: number ?? '' }));
  if (o.isLoading) return <Loading />;
  if (!o.data)
    return (
      <div className="mx-auto max-w-xl px-4 py-28 text-center">
        <p className="font-display text-3xl">{t('Η παραγγελία δεν βρέθηκε')}</p>
        <p className="mt-3 text-fg-2">{t('Ανοίξτε τον σύνδεσμο από το e-mail σας.')}</p>
      </div>
    );
  const d = o.data;
  const fresh = !!params.get('new');
  return (
    <div className="mx-auto max-w-3xl px-4 pt-10 sm:px-6 lg:pt-16">
      {fresh && (
        <div className="mb-10 flex flex-col items-center text-center text-ok">
          <DrawnCheck />
          <p className="mt-4 animate-fade-up text-lg font-medium">{t('Ευχαριστούμε! Λάβαμε την παραγγελία σας.')}</p>
          <p className="mt-1 animate-fade-up text-sm text-fg-2 [animation-delay:120ms]">{t('Θα λάβετε επιβεβαίωση στο e-mail σας.')}</p>
        </div>
      )}
      <div className={clsx('flex flex-wrap items-end justify-between gap-4', fresh && 'border-t border-line pt-10')}>
        <div>
          <h1 className="font-display text-[clamp(32px,4.6vw,56px)] leading-none font-light tracking-[-0.03em]">{t('Παραγγελία {number}', { number: d.number })}</h1>
          <p className="mt-3 text-fg-2">{onDay(d.created_at)}</p>
        </div>
        <span className="rounded-[var(--radius-btn)] bg-accent-soft px-4 py-2 text-sm font-medium text-accent">{t(STATUS[d.status] ?? d.status)}</span>
      </div>
      <Timeline status={d.status} />

      {d.status === 'PENDING' && d.checkout_url && (
        <a href={d.checkout_url} className={btnClass('ink', 'lg', 'mt-8')}>
          {t('Συνέχεια πληρωμής')}
        </a>
      )}
      {d.bank_details && (
        <div className="mt-8 rounded-3xl border border-line bg-surface p-6">
          <p className="flex items-center gap-2 font-medium">
            <Landmark className="size-4 text-accent" aria-hidden /> {t('Στοιχεία κατάθεσης')}
          </p>
          <p className="mt-3 text-[14.5px] whitespace-pre-line text-fg-2">{d.bank_details}</p>
          <p className="mt-3 text-[14.5px]">
            {t('Ποσό')}: <strong className="tabular">{money(d.grand_total)}</strong> · {t('Αιτιολογία')}: <strong>{d.number}</strong>
          </p>
        </div>
      )}
      {d.tracking_number && (
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-line bg-surface p-6">
          <p className="flex items-center gap-3 text-[14.5px]">
            <Package className="size-5 text-accent" aria-hidden />
            <span>
              {t('Αποστολή με {carrier}', { carrier: d.carrier ?? 'courier' })}: <strong className="font-mono">{d.tracking_number}</strong>
            </span>
          </p>
          {d.tracking_url && (
            <a href={d.tracking_url} target="_blank" rel="noreferrer" className={btnClass('outline', 'sm')}>
              {t('Παρακολούθηση αποστολής')} <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          )}
        </div>
      )}
      <ul className="mt-10 divide-y divide-line border-y border-line text-[14.5px]">
        {d.items.map((i) => (
          <li key={i.sku} className="flex justify-between gap-4 py-4">
            <span>
              <span className="text-muted tabular">{i.quantity} ×</span> {i.title}
            </span>
            <span className="font-medium tabular">{money(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-6 ml-auto max-w-xs space-y-2 text-[14px]">
        <div className="flex justify-between">
          <dt className="text-fg-2">{t('Υποσύνολο')}</dt>
          <dd className="tabular">{money(d.subtotal)}</dd>
        </div>
        {d.discount_total !== '0.00' && (
          <div className="flex justify-between">
            <dt className="text-fg-2">{t('Έκπτωση')}</dt>
            <dd className="tabular">−{money(d.discount_total)}</dd>
          </div>
        )}
        <div className="flex justify-between">
          <dt className="text-fg-2">{t('Μεταφορικά')}</dt>
          <dd className="tabular">{money(d.shipping_total)}</dd>
        </div>
        {d.cod_fee !== '0.00' && (
          <div className="flex justify-between">
            <dt className="text-fg-2">{t('Αντικαταβολή')}</dt>
            <dd className="tabular">{money(d.cod_fee)}</dd>
          </div>
        )}
        <div className="flex items-baseline justify-between border-t border-line pt-3">
          <dt className="font-medium">{t('Σύνολο')}</dt>
          <dd className="text-xl font-semibold tabular">{money(d.grand_total)}</dd>
        </div>
        <div className="flex justify-between text-xs text-muted">
          <dt>{t('εκ των οποίων ΦΠΑ')}</dt>
          <dd className="tabular">{money(d.tax_total)}</dd>
        </div>
      </dl>
      <div className="mt-10 grid gap-6 rounded-3xl bg-surface-2/70 p-6 text-[14px] sm:grid-cols-2">
        <div>
          <p className="mb-1.5 text-[11px] font-semibold tracking-[0.2em] text-muted uppercase">{t('Αποστολή σε')}</p>
          <p className="leading-relaxed">
            {d.shipping_address.fullName}
            <br />
            {d.shipping_address.street}
            <br />
            {d.shipping_address.postalCode} {d.shipping_address.city}
          </p>
        </div>
        {d.invoice && (
          <div>
            <p className="mb-1.5 text-[11px] font-semibold tracking-[0.2em] text-muted uppercase">{t('Τιμολόγιο')}</p>
            <p className="leading-relaxed">
              {d.invoice.company}
              <br />
              {t('ΑΦΜ')} {d.invoice.vatNumber}
              {d.invoice.taxOffice && (
                <>
                  <br />
                  {t('ΔΟΥ')} {d.invoice.taxOffice}
                </>
              )}
            </p>
          </div>
        )}
      </div>
      <Link to="/shop" className={btnClass('outline', 'lg', 'mt-10')}>
        {t('Συνέχεια αγορών')}
      </Link>
    </div>
  );
}

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CreditCard, Landmark, Lock, Tag } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { money } from '../../lib/format';
import { sized } from '../../lib/images';
import { PROBLEM, useCart, useMe, type Quote } from '../data';
import { useT, useTitle } from '../i18n';
import { Btn, ErrorNote, Field, Loading, btnClass, inputClass } from '../kit';

interface Options {
  shippingMethods: { code: string; name: string; kind: string; price: string; freeOver: string | null; countries: string; codAllowed: boolean; codFee: string }[];
  paymentMethods: ('card' | 'bank_transfer' | 'cod')[];
}
const PAY = {
  card: { label: 'Κάρτα', note: 'Ασφαλής σελίδα του παρόχου πληρωμών', icon: CreditCard },
  bank_transfer: { label: 'Τραπεζική κατάθεση', note: 'Στέλνουμε όταν φανεί η κατάθεση', icon: Landmark },
  cod: { label: 'Αντικαταβολή', note: 'Πληρώνετε στον courier', icon: Banknote },
} as const;
const SHIP_ERR: Record<string, string> = {
  COUNTRY_NOT_SERVED: 'Δεν αποστέλλουμε σε αυτή τη χώρα με αυτόν τον τρόπο',
  COD_NOT_ALLOWED: 'Αυτός ο τρόπος αποστολής δεν δέχεται αντικαταβολή',
  UNKNOWN_SHIPPING: 'Επιλέξτε τρόπο αποστολής',
};
const CODE_ERR: Record<string, string> = { INVALID_CODE: 'Ο κωδικός δεν ισχύει', CODE_USED_UP: 'Ο κωδικός έχει εξαντληθεί', BELOW_MINIMUM: 'Ο κωδικός ισχύει για μεγαλύτερες αγορές' };

function Step({ n, title, children, aside }: { n: number; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="border-t border-line pt-8">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-3 text-[17px] font-medium">
          <span className="flex size-7 items-center justify-center rounded-full bg-fg text-[12px] font-semibold text-bg tabular">{n}</span>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A choice drawn as a card (shipping, payment, document): a real radio button inside. */
function Choice({ name, checked, onChange, children, right }: { name: string; checked: boolean; onChange: () => void; children: ReactNode; right?: ReactNode }) {
  return (
    <label className={clsx('flex cursor-pointer items-center gap-4 rounded-2xl border p-4 transition-all duration-200', checked ? 'border-fg bg-surface shadow-[0_0_0_1px_var(--color-fg)]' : 'border-line-strong hover:border-fg/50')}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="size-[18px] shrink-0 accent-[var(--color-fg)]" />
      <span className="min-w-0 flex-1 text-[14.5px]">{children}</span>
      {right && <span className="shrink-0 text-[14.5px] font-medium tabular">{right}</span>}
    </label>
  );
}

export function Checkout() {
  const { t } = useT();
  const cart = useCart();
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const options = useQuery({ queryKey: ['checkout-options'], queryFn: () => api.get<Options>('/api/v1/store/checkout/options') });
  const [f, setF] = useState({
    email: '',
    fullName: '',
    phone: '',
    street: '',
    city: '',
    postalCode: '',
    region: '',
    country: 'GR',
    notes: '',
    shippingMethod: '',
    paymentMethod: '' as '' | 'card' | 'bank_transfer' | 'cod',
    code: '',
    codeApplied: '',
    accept: false,
    document: 'receipt' as 'receipt' | 'invoice',
    company: '',
    vatNumber: '',
    taxOffice: '',
    activity: '',
  });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useTitle(t('Ολοκλήρωση αγοράς'));
  useEffect(() => {
    if (me.data && !f.email) setF((x) => ({ ...x, email: me.data!.email, fullName: x.fullName || me.data!.full_name }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.data]);
  useEffect(() => {
    const o = options.data;
    if (o && !f.shippingMethod && o.shippingMethods[0]) setF((x) => ({ ...x, shippingMethod: o.shippingMethods[0].code, paymentMethod: x.paymentMethod || o.paymentMethods[0] || '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.data]);
  const quote = useQuery({
    queryKey: ['quote', f.shippingMethod, f.paymentMethod, f.codeApplied, f.country, cart.dataUpdatedAt],
    queryFn: () =>
      api.post<Quote>('/api/v1/store/checkout/quote', { shippingMethod: f.shippingMethod || undefined, paymentMethod: f.paymentMethod || undefined, discountCode: f.codeApplied || undefined, country: f.country }),
    enabled: !!cart.data?.lines.length,
    placeholderData: (prev) => prev,
  });
  if (cart.isLoading || options.isLoading) return <Loading />;
  if (!cart.data?.lines.length)
    return (
      <div className="mx-auto max-w-xl px-4 py-28 text-center">
        <p className="font-display text-3xl">{t('Το καλάθι σας είναι άδειο')}</p>
        <Link to="/shop" className={btnClass('ink', 'lg', 'mt-8')}>
          {t('Στα προϊόντα')}
        </Link>
      </div>
    );
  const q = quote.data;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      const address = { fullName: f.fullName, phone: f.phone || null, street: f.street, city: f.city, postalCode: f.postalCode, region: f.region || null, country: f.country };
      const r = await api.post<{ number: string; accessToken: string; payment: { checkoutUrl?: string } }>('/api/v1/store/checkout', {
        email: f.email,
        phone: f.phone || null,
        shippingAddress: address,
        shippingMethod: f.shippingMethod,
        paymentMethod: f.paymentMethod,
        discountCode: f.codeApplied || null,
        notes: f.notes || null,
        expectedTotal: q.grandTotal,
        invoice: f.document === 'invoice' ? { company: f.company, vatNumber: f.vatNumber, taxOffice: f.taxOffice || null, activity: f.activity || null } : null,
      });
      void qc.invalidateQueries({ queryKey: ['cart'] });
      if (r.payment.checkoutUrl) window.location.assign(r.payment.checkoutUrl);
      else navigate(`/order/${r.number}?token=${encodeURIComponent(r.accessToken)}&new=1`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PRICE_CHANGED') {
        await quote.refetch();
        setError(new Error(t('Οι τιμές ή το απόθεμα άλλαξαν. Ελέγξτε το νέο σύνολο και πατήστε ξανά.')));
      } else if (err instanceof ApiError && err.code === 'STOCK_PROBLEM') {
        await qc.invalidateQueries({ queryKey: ['cart'] });
        setError(new Error(t('Κάποια προϊόντα δεν είναι πια διαθέσιμα στην ποσότητα που ζητήσατε. Δείτε το καλάθι.')));
      } else setError(err);
    } finally {
      setBusy(false);
    }
  };
  const methods = options.data!.shippingMethods;
  const chosen = methods.find((x) => x.code === f.shippingMethod);
  const pays = options.data!.paymentMethods.filter((m) => m !== 'cod' || chosen?.codAllowed);
  const lines = (q ?? cart.data).lines;
  return (
    <form onSubmit={submit} className="mx-auto grid max-w-[1240px] gap-12 px-4 pt-8 pb-16 sm:px-6 lg:grid-cols-[1fr_420px] lg:gap-16 lg:px-8 lg:pt-12">
      <div className="space-y-10">
        <div>
          <h1 className="font-display text-[clamp(36px,5vw,64px)] leading-none font-light tracking-[-0.03em]">{t('Ολοκλήρωση αγοράς')}</h1>
          {!me.data && (
            <p className="mt-4 text-[14.5px] text-fg-2">
              {t('Έχετε λογαριασμό;')}{' '}
              <Link to="/account?next=/checkout" className="font-medium text-fg underline underline-offset-4">
                {t('Συνδεθείτε')}
              </Link>{' '}
              {t('— ή συνεχίστε ως επισκέπτης.')}
            </p>
          )}
        </div>
        <Step n={1} title={t('Στοιχεία επικοινωνίας')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="E-mail">
              <input className={inputClass} type="email" required autoComplete="email" value={f.email} onChange={set('email')} />
            </Field>
            <Field label={t('Κινητό')} hint={t('Για τον courier')}>
              <input className={inputClass} type="tel" required autoComplete="tel" value={f.phone} onChange={set('phone')} />
            </Field>
          </div>
        </Step>
        <Step n={2} title={t('Διεύθυνση αποστολής')}>
          <div className="grid gap-4 sm:grid-cols-6">
            <Field label={t('Ονοματεπώνυμο')} className="sm:col-span-6">
              <input className={inputClass} required autoComplete="name" value={f.fullName} onChange={set('fullName')} />
            </Field>
            <Field label={t('Οδός και αριθμός')} className="sm:col-span-6">
              <input className={inputClass} required autoComplete="street-address" value={f.street} onChange={set('street')} />
            </Field>
            <Field label={t('Πόλη')} className="sm:col-span-3">
              <input className={inputClass} required autoComplete="address-level2" value={f.city} onChange={set('city')} />
            </Field>
            <Field label={t('Τ.Κ.')} className="sm:col-span-3">
              <input className={inputClass} required autoComplete="postal-code" inputMode="numeric" value={f.postalCode} onChange={set('postalCode')} pattern="[0-9A-Za-z \-]{3,10}" />
            </Field>
            <Field label={t('Νομός / Περιοχή')} className="sm:col-span-3">
              <input className={inputClass} autoComplete="address-level1" value={f.region} onChange={set('region')} />
            </Field>
            <Field label={t('Χώρα')} className="sm:col-span-3">
              <select className={inputClass} value={f.country} onChange={set('country')} autoComplete="country">
                <option value="GR">{t('Ελλάδα')}</option>
                <option value="CY">{t('Κύπρος')}</option>
              </select>
            </Field>
          </div>
        </Step>
        <Step n={3} title={t('Τρόπος αποστολής')}>
          <div className="space-y-3">
            {!methods.length && <p className="text-sm text-bad">{t('Δεν υπάρχει διαθέσιμος τρόπος αποστολής αυτή τη στιγμή.')}</p>}
            {methods.map((m) => (
              <Choice key={m.code} name="ship" checked={f.shippingMethod === m.code} onChange={() => setF({ ...f, shippingMethod: m.code })} right={Number(m.price) ? money(m.price) : t('Δωρεάν')}>
                <span className="font-medium">{m.name}</span>
                {m.freeOver && <span className="block text-[13px] text-muted">{t('Δωρεάν από {amount}', { amount: money(m.freeOver) })}</span>}
              </Choice>
            ))}
            {q?.shippingError && <p className="text-sm text-bad">{t(SHIP_ERR[q.shippingError] ?? q.shippingError)}</p>}
          </div>
        </Step>
        <Step n={4} title={t('Πληρωμή')} aside={<Lock className="size-4 text-muted" aria-label={t('Ασφαλής σύνδεση')} />}>
          <div className="space-y-3">
            {pays.map((m) => {
              const P = PAY[m];
              const fee = m === 'cod' && Number(chosen?.codFee) > 0 ? `+${money(chosen!.codFee)}` : undefined;
              return (
                <Choice key={m} name="pay" checked={f.paymentMethod === m} onChange={() => setF({ ...f, paymentMethod: m })} right={fee}>
                  <span className="flex items-center gap-3">
                    <P.icon className="size-5 shrink-0 text-fg-2" strokeWidth={1.6} aria-hidden />
                    <span>
                      <span className="font-medium">{t(P.label)}</span>
                      <span className="block text-[13px] text-muted">{t(P.note)}</span>
                    </span>
                  </span>
                </Choice>
              );
            })}
          </div>
        </Step>
        <Step n={5} title={t('Παραστατικό')}>
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t('Παραστατικό')}>
            {(['receipt', 'invoice'] as const).map((d) => (
              <Choice key={d} name="document" checked={f.document === d} onChange={() => setF({ ...f, document: d })}>
                <span className="font-medium">{d === 'receipt' ? t('Απόδειξη') : t('Τιμολόγιο')}</span>
              </Choice>
            ))}
          </div>
          {f.document === 'invoice' && (
            <div className="mt-5 grid animate-fade-up gap-4 sm:grid-cols-2">
              <Field label={t('Επωνυμία')} className="sm:col-span-2">
                <input className={inputClass} required autoComplete="organization" value={f.company} onChange={set('company')} maxLength={200} />
              </Field>
              <Field label={t('ΑΦΜ')}>
                <input className={inputClass} required inputMode="numeric" value={f.vatNumber} onChange={set('vatNumber')} maxLength={20} />
              </Field>
              <Field label={t('ΔΟΥ')}>
                <input className={inputClass} required={f.country === 'GR'} value={f.taxOffice} onChange={set('taxOffice')} maxLength={100} />
              </Field>
              <Field label={t('Δραστηριότητα')} className="sm:col-span-2">
                <input className={inputClass} value={f.activity} onChange={set('activity')} maxLength={200} />
              </Field>
            </div>
          )}
        </Step>
        <section className="border-t border-line pt-8">
          <Field label={t('Σχόλια παραγγελίας (προαιρετικά)')}>
            <textarea className={clsx(inputClass, 'h-auto min-h-24 py-3')} value={f.notes} onChange={set('notes')} maxLength={2000} />
          </Field>
        </section>
      </div>

      <aside className="h-fit lg:sticky lg:top-24">
        <div className="space-y-5 rounded-3xl border border-line bg-surface p-6">
          <h2 className="font-display text-2xl tracking-[-0.01em]">{t('Η παραγγελία σας')}</h2>
          <ul className="space-y-4">
            {lines.map((l) => (
              <li key={l.productId} className="flex items-center gap-3">
                <span className="relative shrink-0">
                  {l.image ? <img src={sized(l.image, 320)} alt="" className="size-14 rounded-xl bg-surface-2 object-cover" /> : <span className="block size-14 rounded-xl bg-surface-2" />}
                  <span className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-fg text-[11px] font-semibold text-bg tabular">{l.quantity}</span>
                </span>
                <span className="min-w-0 flex-1 text-[13.5px] leading-snug">
                  <span className="sr-only">{l.quantity} × </span>
                  {l.title}
                </span>
                <span className="text-[13.5px] font-medium tabular">{money(l.total)}</span>
              </li>
            ))}
          </ul>
          {q?.problems.map((p) => (
            <p key={p.productId} className="text-sm text-bad">
              {t(PROBLEM[p.code] ?? p.code)}
            </p>
          ))}
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Tag className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input className={clsx(inputClass, 'h-11 pl-10 text-sm')} placeholder={t('Κωδικός έκπτωσης')} value={f.code} onChange={set('code')} aria-label={t('Κωδικός έκπτωσης')} />
            </div>
            <Btn look="outline" size="md" className="h-11" onClick={() => setF({ ...f, codeApplied: f.code.trim() })}>
              {t('Εφαρμογή')}
            </Btn>
          </div>
          {q?.discountError && f.codeApplied && <p className="text-sm text-bad">{t(CODE_ERR[q.discountError] ?? q.discountError)}</p>}
          {q && (
            <dl className="space-y-2 border-t border-line pt-5 text-[14px]">
              <div className="flex justify-between">
                <dt className="text-fg-2">{t('Υποσύνολο')}</dt>
                <dd className="tabular">{money(q.subtotal)}</dd>
              </div>
              {q.discountTotal !== '0.00' && (
                <div className="flex justify-between text-ok">
                  <dt>
                    {t('Έκπτωση')} {q.discountCode}
                  </dt>
                  <dd className="tabular">−{money(q.discountTotal)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-fg-2">{t('Μεταφορικά')}</dt>
                <dd className="tabular">{q.shippingTotal === '0.00' ? t('Δωρεάν') : money(q.shippingTotal)}</dd>
              </div>
              {q.codFee !== '0.00' && (
                <div className="flex justify-between">
                  <dt className="text-fg-2">{t('Αντικαταβολή')}</dt>
                  <dd className="tabular">{money(q.codFee)}</dd>
                </div>
              )}
              <div className="flex items-baseline justify-between border-t border-line pt-4">
                <dt className="font-medium">{t('Σύνολο')}</dt>
                <dd className="text-2xl font-semibold tabular">{money(q.grandTotal)}</dd>
              </div>
              <div className="flex justify-between text-xs text-muted">
                <dt>{t('εκ των οποίων ΦΠΑ')}</dt>
                <dd className="tabular">{money(q.taxTotal)}</dd>
              </div>
            </dl>
          )}
          <label className="flex items-start gap-3 text-[13px] leading-relaxed text-fg-2">
            <input type="checkbox" required checked={f.accept} onChange={(e) => setF({ ...f, accept: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-[var(--color-fg)]" />
            <span>
              {t('Αποδέχομαι τους')}{' '}
              <Link to="/info/terms" className="underline underline-offset-2" target="_blank">
                {t('όρους')}
              </Link>{' '}
              {t('και την')}{' '}
              <Link to="/info/privacy" className="underline underline-offset-2" target="_blank">
                {t('πολιτική απορρήτου')}
              </Link>
              .
            </span>
          </label>
          <ErrorNote error={error} />
          <Btn type="submit" look="ink" size="xl" className="w-full" loading={busy} disabled={!q || !!q.problems.length || !!q.shippingError || !f.paymentMethod || !f.shippingMethod}>
            {f.paymentMethod === 'card' ? t('Πληρωμή') : t('Υποβολή παραγγελίας')}
          </Btn>
          <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted">
            <Lock className="size-3.5" aria-hidden /> {t('Τα στοιχεία σας ταξιδεύουν κρυπτογραφημένα.')}
          </p>
        </div>
      </aside>
    </form>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { money } from '../../lib/format';
import { Button, ErrorBox, Field, Input, Spinner, Textarea } from '../../lib/ui';
import { PROBLEM, useCart, useMe, type Quote } from '../data';

interface Options { shippingMethods: { code: string; name: string; kind: string; price: string; freeOver: string | null; countries: string; codAllowed: boolean; codFee: string }[]; paymentMethods: ('card' | 'bank_transfer' | 'cod')[] }
const PAY_LABEL = { card: 'Κάρτα', bank_transfer: 'Τραπεζική κατάθεση', cod: 'Αντικαταβολή' };
const SHIP_ERR: Record<string, string> = { COUNTRY_NOT_SERVED: 'Δεν αποστέλλουμε σε αυτή τη χώρα με αυτόν τον τρόπο', COD_NOT_ALLOWED: 'Αυτός ο τρόπος αποστολής δεν δέχεται αντικαταβολή', UNKNOWN_SHIPPING: 'Επιλέξτε τρόπο αποστολής' };
const CODE_ERR: Record<string, string> = { INVALID_CODE: 'Ο κωδικός δεν ισχύει', CODE_USED_UP: 'Ο κωδικός έχει εξαντληθεί', BELOW_MINIMUM: 'Ο κωδικός ισχύει για μεγαλύτερες αγορές' };

export function Checkout() {
  const cart = useCart();
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const options = useQuery({ queryKey: ['checkout-options'], queryFn: () => api.get<Options>('/api/v1/store/checkout/options') });
  const [f, setF] = useState({ email: '', fullName: '', phone: '', street: '', city: '', postalCode: '', region: '', country: 'GR', notes: '', shippingMethod: '', paymentMethod: '' as '' | 'card' | 'bank_transfer' | 'cod', code: '', codeApplied: '', accept: false, document: 'receipt' as 'receipt' | 'invoice', company: '', vatNumber: '', taxOffice: '', activity: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'Ολοκλήρωση αγοράς'; }, []);
  useEffect(() => { if (me.data && !f.email) setF((x) => ({ ...x, email: me.data!.email, fullName: x.fullName || me.data!.full_name })); }, [me.data]);
  useEffect(() => {
    const o = options.data;
    if (o && !f.shippingMethod && o.shippingMethods[0]) setF((x) => ({ ...x, shippingMethod: o.shippingMethods[0].code, paymentMethod: x.paymentMethod || o.paymentMethods[0] || '' }));
  }, [options.data]);
  const quote = useQuery({
    queryKey: ['quote', f.shippingMethod, f.paymentMethod, f.codeApplied, f.country, cart.dataUpdatedAt],
    queryFn: () => api.post<Quote>('/api/v1/store/checkout/quote', { shippingMethod: f.shippingMethod || undefined, paymentMethod: f.paymentMethod || undefined, discountCode: f.codeApplied || undefined, country: f.country }),
    enabled: !!cart.data?.lines.length,
  });
  if (cart.isLoading || options.isLoading) return <Spinner />;
  if (!cart.data?.lines.length) return <div className="py-16 text-center"><p>Το καλάθι σας είναι άδειο.</p><Link to="/shop" className="mt-4 inline-block text-accent hover:underline">Στα προϊόντα</Link></div>;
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
        email: f.email, phone: f.phone || null, shippingAddress: address, shippingMethod: f.shippingMethod, paymentMethod: f.paymentMethod,
        discountCode: f.codeApplied || null, notes: f.notes || null, expectedTotal: q.grandTotal,
        invoice: f.document === 'invoice' ? { company: f.company, vatNumber: f.vatNumber, taxOffice: f.taxOffice || null, activity: f.activity || null } : null,
      });
      qc.invalidateQueries({ queryKey: ['cart'] });
      if (r.payment.checkoutUrl) window.location.assign(r.payment.checkoutUrl);
      else navigate(`/order/${r.number}?token=${encodeURIComponent(r.accessToken)}&new=1`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PRICE_CHANGED') {
        await quote.refetch();
        setError(new Error('Οι τιμές ή το απόθεμα άλλαξαν. Ελέγξτε το νέο σύνολο και πατήστε ξανά.'));
      } else if (err instanceof ApiError && err.code === 'STOCK_PROBLEM') {
        await qc.invalidateQueries({ queryKey: ['cart'] });
        setError(new Error('Κάποια προϊόντα δεν είναι πια διαθέσιμα στην ποσότητα που ζητήσατε. Δείτε το καλάθι.'));
      } else setError(err);
    } finally {
      setBusy(false);
    }
  };
  const methods = options.data!.shippingMethods;
  const pays = options.data!.paymentMethods.filter((m) => m !== 'cod' || methods.find((x) => x.code === f.shippingMethod)?.codAllowed);
  return (
    <form onSubmit={submit} className="grid gap-10 lg:grid-cols-[1fr_380px]">
      <div className="space-y-8">
        <h1 className="font-display text-3xl">Ολοκλήρωση αγοράς</h1>
        {!me.data && <p className="text-sm text-fg-2">Έχετε λογαριασμό; <Link to="/account?next=/checkout" className="text-accent hover:underline">Συνδεθείτε</Link> — ή συνεχίστε ως επισκέπτης.</p>}
        <section className="space-y-4">
          <h2 className="font-medium">Στοιχεία επικοινωνίας</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="E-mail"><Input type="email" required autoComplete="email" value={f.email} onChange={set('email')} /></Field>
            <Field label="Κινητό"><Input type="tel" required autoComplete="tel" value={f.phone} onChange={set('phone')} /></Field>
          </div>
        </section>
        <section className="space-y-4">
          <h2 className="font-medium">Διεύθυνση αποστολής</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Ονοματεπώνυμο" className="sm:col-span-2"><Input required autoComplete="name" value={f.fullName} onChange={set('fullName')} /></Field>
            <Field label="Οδός και αριθμός" className="sm:col-span-2"><Input required autoComplete="street-address" value={f.street} onChange={set('street')} /></Field>
            <Field label="Πόλη"><Input required autoComplete="address-level2" value={f.city} onChange={set('city')} /></Field>
            <Field label="Τ.Κ."><Input required autoComplete="postal-code" value={f.postalCode} onChange={set('postalCode')} pattern="[0-9A-Za-z \-]{3,10}" /></Field>
            <Field label="Νομός / Περιοχή"><Input autoComplete="address-level1" value={f.region} onChange={set('region')} /></Field>
            <Field label="Χώρα">
              <select className="h-10 w-full rounded-md border border-line-strong bg-surface px-3 text-sm" value={f.country} onChange={set('country')}>
                <option value="GR">Ελλάδα</option><option value="CY">Κύπρος</option>
              </select>
            </Field>
          </div>
        </section>
        <section className="space-y-3">
          <h2 className="font-medium">Αποστολή</h2>
          {!methods.length && <p className="text-sm text-bad">Δεν υπάρχει διαθέσιμος τρόπος αποστολής αυτή τη στιγμή.</p>}
          {methods.map((m) => (
            <label key={m.code} className={`flex cursor-pointer items-center justify-between rounded-md border p-3 text-sm ${f.shippingMethod === m.code ? 'border-accent bg-accent-soft' : 'border-line'}`}>
              <span className="flex items-center gap-2"><input type="radio" name="ship" checked={f.shippingMethod === m.code} onChange={() => setF({ ...f, shippingMethod: m.code })} /> {m.name}{m.freeOver && <span className="text-xs text-muted">(δωρεάν από {money(m.freeOver)})</span>}</span>
              <span className="tabular">{Number(m.price) ? money(m.price) : 'Δωρεάν'}</span>
            </label>
          ))}
          {q?.shippingError && <p className="text-sm text-bad">{SHIP_ERR[q.shippingError] ?? q.shippingError}</p>}
        </section>
        <section className="space-y-3">
          <h2 className="font-medium">Πληρωμή</h2>
          {pays.map((m) => (
            <label key={m} className={`flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm ${f.paymentMethod === m ? 'border-accent bg-accent-soft' : 'border-line'}`}>
              <input type="radio" name="pay" checked={f.paymentMethod === m} onChange={() => setF({ ...f, paymentMethod: m })} /> {PAY_LABEL[m]}
              {m === 'cod' && Number(methods.find((x) => x.code === f.shippingMethod)?.codFee) > 0 && <span className="text-xs text-muted">(+{money(methods.find((x) => x.code === f.shippingMethod)!.codFee)})</span>}
              {m === 'card' && <span className="text-xs text-muted">ασφαλής σελίδα του παρόχου πληρωμών</span>}
            </label>
          ))}
        </section>
        <section className="space-y-3">
          <h2 className="font-medium">Παραστατικό</h2>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Παραστατικό">
            {(['receipt', 'invoice'] as const).map((d) => (
              <label key={d} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${f.document === d ? 'border-accent bg-accent-soft' : 'border-line'}`}>
                <input type="radio" name="document" checked={f.document === d} onChange={() => setF({ ...f, document: d })} /> {d === 'receipt' ? 'Απόδειξη' : 'Τιμολόγιο'}
              </label>
            ))}
          </div>
          {f.document === 'invoice' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Επωνυμία" className="sm:col-span-2"><Input required autoComplete="organization" value={f.company} onChange={set('company')} maxLength={200} /></Field>
              <Field label="ΑΦΜ"><Input required inputMode="numeric" value={f.vatNumber} onChange={set('vatNumber')} maxLength={20} /></Field>
              <Field label="ΔΟΥ"><Input required={f.country === 'GR'} value={f.taxOffice} onChange={set('taxOffice')} maxLength={100} /></Field>
              <Field label="Δραστηριότητα" className="sm:col-span-2"><Input value={f.activity} onChange={set('activity')} maxLength={200} /></Field>
            </div>
          )}
        </section>
        <Field label="Σχόλια παραγγελίας (προαιρετικά)"><Textarea value={f.notes} onChange={set('notes')} maxLength={2000} className="min-h-16" /></Field>
      </div>
      <aside className="h-fit space-y-4 rounded-lg border border-line bg-surface p-5 lg:sticky lg:top-28">
        <h2 className="font-medium">Η παραγγελία σας</h2>
        <ul className="space-y-2 text-sm">
          {(q ?? cart.data).lines.map((l) => <li key={l.productId} className="flex justify-between gap-3"><span>{l.quantity} × {l.title}</span><span className="tabular">{money(l.total)}</span></li>)}
        </ul>
        {q?.problems.map((p) => <p key={p.productId} className="text-sm text-bad">{PROBLEM[p.code]}</p>)}
        <div className="flex gap-2">
          <Input placeholder="Κωδικός έκπτωσης" value={f.code} onChange={set('code')} aria-label="Κωδικός έκπτωσης" />
          <Button onClick={() => setF({ ...f, codeApplied: f.code.trim() })}>Εφαρμογή</Button>
        </div>
        {q?.discountError && f.codeApplied && <p className="text-sm text-bad">{CODE_ERR[q.discountError] ?? q.discountError}</p>}
        {q && (
          <dl className="space-y-1 border-t border-line pt-3 text-sm">
            <div className="flex justify-between"><dt>Υποσύνολο</dt><dd className="tabular">{money(q.subtotal)}</dd></div>
            {q.discountTotal !== '0.00' && <div className="flex justify-between text-ok"><dt>Έκπτωση {q.discountCode}</dt><dd className="tabular">-{money(q.discountTotal)}</dd></div>}
            <div className="flex justify-between"><dt>Μεταφορικά</dt><dd className="tabular">{money(q.shippingTotal)}</dd></div>
            {q.codFee !== '0.00' && <div className="flex justify-between"><dt>Αντικαταβολή</dt><dd className="tabular">{money(q.codFee)}</dd></div>}
            <div className="flex justify-between border-t border-line pt-2 text-base font-semibold"><dt>Σύνολο</dt><dd className="tabular">{money(q.grandTotal)}</dd></div>
            <div className="flex justify-between text-xs text-muted"><dt>εκ των οποίων ΦΠΑ</dt><dd className="tabular">{money(q.taxTotal)}</dd></div>
          </dl>
        )}
        <label className="flex items-start gap-2 text-xs text-fg-2"><input type="checkbox" required checked={f.accept} onChange={(e) => setF({ ...f, accept: e.target.checked })} className="mt-0.5" /> <span>Αποδέχομαι τους <Link to="/info/terms" className="underline" target="_blank">όρους</Link> και την <Link to="/info/privacy" className="underline" target="_blank">πολιτική απορρήτου</Link>.</span></label>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!q || !!q.problems.length || !!q.shippingError || !f.paymentMethod || !f.shippingMethod}>
          {f.paymentMethod === 'card' ? 'Πληρωμή' : 'Υποβολή παραγγελίας'}
        </Button>
      </aside>
    </form>
  );
}

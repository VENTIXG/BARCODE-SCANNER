import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '../../lib/api';
import { Button, Card, Field, Input, Select, Spinner, Textarea } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan, useMe } from '../session';
import { BackupsCard } from './Backups';
import { EmailSettings } from './EmailSettings';

interface Settings {
  publishMode: 'draft' | 'auto';
  outOfStock: 'show' | 'hide';
  stockBuffer: number;
  snapshotMaxArchivePercent: number;
  storeMode: 'coming_soon' | 'open';
  storeName: string;
  publicUrl: string;
  storeEmail: string;
  pricesIncludeTax: boolean;
  paymentMethods: { card: boolean; bank_transfer: boolean; cod: boolean };
  bankDetails: string;
  cardReservationMinutes: number;
  bankTransferHours: number;
  warehouseStaleMinutes: number;
  twoFactorForAdmins: boolean;
  pages: Record<string, string>;
}

const PAGES: [string, string][] = [
  ['about', 'Ποιοι είμαστε'],
  ['contact', 'Επικοινωνία'],
  ['shipping', 'Αποστολές & επιστροφές'],
  ['faq', 'Συχνές ερωτήσεις'],
  ['terms', 'Όροι χρήσης'],
  ['privacy', 'Προσωπικά δεδομένα'],
];

export function SettingsPage() {
  const qc = useQueryClient();
  const can = useCan();
  const me = useMe();
  const s = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/api/admin/settings') });
  const [f, setF] = useState<Settings | null>(null);
  useEffect(() => setF(s.data ?? null), [s.data]);
  const save = useMutation({
    mutationFn: () => api.put<Settings>('/api/admin/settings', f),
    onSuccess: () => { toast.success('Αποθηκεύτηκε'); qc.invalidateQueries({ queryKey: ['settings'] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!f) return <Spinner />;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF({ ...f, [k]: v });
  return (
    <>
      <PageTitle title="Ρυθμίσεις" actions={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Αποθήκευση</Button>} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Κατάστημα">
          <div className="space-y-4">
            <Field label="Όνομα καταστήματος"><Input value={f.storeName} onChange={(e) => set('storeName', e.target.value)} /></Field>
            <Field label="E-mail καταστήματος"><Input type="email" value={f.storeEmail} onChange={(e) => set('storeEmail', e.target.value)} /></Field>
            <Field label="Δημόσια διεύθυνση καταστήματος" hint="π.χ. https://shop.example.gr · για τους συνδέσμους στα e-mail και στις πληρωμές">
              <Input type="url" placeholder="https://" value={f.publicUrl} onChange={(e) => set('publicUrl', e.target.value.trim())} />
            </Field>
            <Field label="Δημόσια σελίδα" hint="«Σύντομα κοντά σας»: οι πελάτες δεν βλέπουν προϊόντα, εσείς δουλεύετε κανονικά.">
              <Select value={f.storeMode} onChange={(e) => set('storeMode', e.target.value as Settings['storeMode'])}><option value="coming_soon">Σύντομα κοντά σας (κλειστό)</option><option value="open">Ανοιχτό</option></Select>
            </Field>
          </div>
        </Card>
        <Card title="Προϊόντα & απόθεμα">
          <div className="space-y-4">
            <Field label="Νέα προϊόντα από την αποθήκη">
              <Select value={f.publishMode} onChange={(e) => set('publishMode', e.target.value as Settings['publishMode'])}><option value="draft">Πρόχειρα (τα ελέγχω πρώτα)</option><option value="auto">Δημοσιεύονται αμέσως, αν έχουν τιμή</option></Select>
            </Field>
            <Field label="Προϊόντα χωρίς απόθεμα">
              <Select value={f.outOfStock} onChange={(e) => set('outOfStock', e.target.value as Settings['outOfStock'])}><option value="show">Φαίνονται ως «μη διαθέσιμο»</option><option value="hide">Κρύβονται</option></Select>
            </Field>
            <Field label="Απόθεμα ασφαλείας ανά προϊόν" hint="Τεμάχια που δεν πωλούνται online (π.χ. βιτρίνα)"><Input type="number" min={0} value={f.stockBuffer} onChange={(e) => set('stockBuffer', Number(e.target.value))} /></Field>
            <Field label="Αρχειοθέτηση χωρίς επιβεβαίωση έως (%)" hint="Όταν η αποθήκη στέλνει πλήρη λίστα όπου λείπουν προϊόντα"><Input type="number" min={0} max={100} value={f.snapshotMaxArchivePercent} onChange={(e) => set('snapshotMaxArchivePercent', Number(e.target.value))} /></Field>
            <Field label="Η αποθήκη θεωρείται εκτός μετά από (λεπτά)" hint="Οι παραγγελίες γίνονται δεκτές αλλά σημειώνονται για έλεγχο"><Input type="number" min={1} value={f.warehouseStaleMinutes} onChange={(e) => set('warehouseStaleMinutes', Number(e.target.value))} /></Field>
          </div>
        </Card>
        <Card title="Πληρωμές">
          <div className="space-y-4">
            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={f.paymentMethods.cod} onChange={(e) => set('paymentMethods', { ...f.paymentMethods, cod: e.target.checked })} /> Αντικαταβολή</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={f.paymentMethods.bank_transfer} onChange={(e) => set('paymentMethods', { ...f.paymentMethods, bank_transfer: e.target.checked })} /> Τραπεζική κατάθεση</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={f.paymentMethods.card} onChange={(e) => set('paymentMethods', { ...f.paymentMethods, card: e.target.checked })} /> Κάρτα (Stripe· χρειάζεται κλειδιά στον server)</label>
            </div>
            <Field label="Στοιχεία κατάθεσης" hint="IBAN, δικαιούχος, τράπεζα"><Textarea value={f.bankDetails} onChange={(e) => set('bankDetails', e.target.value)} className="min-h-20" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Κράτηση για κάρτα (λεπτά)"><Input type="number" min={5} value={f.cardReservationMinutes} onChange={(e) => set('cardReservationMinutes', Number(e.target.value))} /></Field>
              <Field label="Κράτηση για κατάθεση (ώρες)"><Input type="number" min={1} value={f.bankTransferHours} onChange={(e) => set('bankTransferHours', Number(e.target.value))} /></Field>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.pricesIncludeTax} onChange={(e) => set('pricesIncludeTax', e.target.checked)} /> Οι τιμές της αποθήκης περιέχουν ΦΠΑ</label>
          </div>
        </Card>
        {can('settings.manage') && <EmailSettings storeName={s.data?.storeName ?? ''} storeEmail={s.data?.storeEmail ?? ''} />}
        {can('settings.manage') && <BackupsCard />}
        <Card title="Ασφάλεια">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={f.twoFactorForAdmins}
              disabled={!me.twoFactor && !f.twoFactorForAdmins}
              onChange={(e) => set('twoFactorForAdmins', e.target.checked)}
            />
            <span>
              Υποχρεωτικός διπλός έλεγχος σύνδεσης για τους διαχειριστές
              <span className="mt-1 block text-xs text-muted">
                {me.twoFactor
                  ? 'Όποιος διαχειριστής δεν τον έχει θα κληθεί να τον ρυθμίσει στην επόμενη σύνδεση, πριν από οτιδήποτε άλλο.'
                  : 'Ενεργοποιήστε πρώτα τον δικό σας διπλό έλεγχο (Λογαριασμός, κάτω αριστερά): αλλιώς δεν θα μπορούσατε να μπείτε ούτε εσείς.'}
              </span>
            </span>
          </label>
        </Card>
        <Card title="Σελίδες πληροφοριών">
          <p className="mb-3 text-xs text-muted">Το κείμενο εμφανίζεται όπως το γράφετε. Οι όροι και η πολιτική απορρήτου πρέπει να ελεγχθούν από νομικό.</p>
          <div className="space-y-4">
            {PAGES.map(([k, label]) => (
              <Field key={k} label={label}><Textarea value={f.pages?.[k] ?? ''} onChange={(e) => set('pages', { ...f.pages, [k]: e.target.value })} className="min-h-20" /></Field>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

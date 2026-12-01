import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../lib/api';
import { Badge, Button, Card, ErrorBox, Field, Select, Spinner } from '../../lib/ui';
import { PageTitle } from '../App';

interface Report {
  products: number;
  included: { skroutz: number; google: number };
  outOfStock: number;
  missing: { image: number; brand: number; barcode: number; category: number; description: number };
  examples: { id: number; title: string; missing: string[] }[];
}
interface Feeds {
  skroutz: boolean;
  google: boolean;
  skroutzAvailability: string;
  storeOpen: boolean;
  publicUrl: string | null;
  https: boolean;
  urls: { skroutz: string; google: string } | null;
  availabilityOptions: string[];
  report: Report;
}

const MISSING: Record<string, string> = {
  image: 'φωτογραφία',
  brand: 'μάρκα (κατασκευαστής)',
  barcode: 'έγκυρο barcode (EAN)',
  category: 'κατηγορία',
  description: 'περιγραφή',
};

function CopyUrl({ url, on }: { url: string; on: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-xs">{url}</code>
      <Button
        size="sm"
        onClick={() =>
          navigator.clipboard?.writeText(url).then(
            () => toast.success('Αντιγράφηκε'),
            () => toast.error('Επιλέξτε τη διεύθυνση και αντιγράψτε τη'),
          )
        }
      >
        <Copy className="size-3.5" /> Αντιγραφή
      </Button>
      {on && (
        <a className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-fg-2 hover:bg-surface-2" href={url} target="_blank" rel="noreferrer">
          <ExternalLink className="size-3.5" /> Άνοιγμα
        </a>
      )}
    </div>
  );
}

/** Skroutz & Google: the product feeds, their addresses, and what the products still lack. */
export function MerchantFeeds() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['merchant-feeds'], queryFn: () => api.get<Feeds>('/api/admin/merchant-feeds') });
  const [f, setF] = useState<Pick<Feeds, 'skroutz' | 'google' | 'skroutzAvailability'> | null>(null);
  useEffect(() => {
    if (q.data) setF({ skroutz: q.data.skroutz, google: q.data.google, skroutzAvailability: q.data.skroutzAvailability });
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/merchant-feeds', f),
    onSuccess: () => {
      toast.success('Αποθηκεύτηκε');
      qc.invalidateQueries({ queryKey: ['merchant-feeds'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (q.isLoading || !f) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const r = d.report;
  const changed = f.skroutz !== d.skroutz || f.google !== d.google || f.skroutzAvailability !== d.skroutzAvailability;

  return (
    <>
      <PageTitle title="Skroutz & Google" subtitle="Αρχεία προϊόντων (XML) για σύγκριση τιμών και Google Shopping. Ενημερώνονται μόνα τους από τον κατάλογο." />
      {(!d.storeOpen || !d.publicUrl || !d.https) && (
        <div className="mb-4 space-y-1 rounded-md border border-warn/30 bg-warn-soft px-3 py-2.5 text-sm text-warn">
          {!d.storeOpen && <p>Το κατάστημα δεν είναι ανοιχτό: τα αρχεία δίνονται μόνο όταν η δημόσια σελίδα είναι «Ανοιχτό» (Ρυθμίσεις).</p>}
          {!d.publicUrl && <p>Ορίστε τη δημόσια διεύθυνση του καταστήματος (Ρυθμίσεις): οι σύνδεσμοι των προϊόντων τη χρειάζονται.</p>}
          {d.publicUrl && !d.https && <p>Η δημόσια διεύθυνση δεν είναι https: το Skroutz και η Google δέχονται μόνο https.</p>}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={<span className="inline-flex items-center gap-2">Skroutz {d.skroutz ? <Badge tone="ok">ενεργό</Badge> : <Badge>ανενεργό</Badge>}</span>}>
          <div className="space-y-4">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={f.skroutz} onChange={(e) => setF({ ...f, skroutz: e.target.checked })} />
              <span>
                Αρχείο για το Skroutz
                <span className="mt-0.5 block text-xs text-muted">Μόνο προϊόντα που μπορούν να παραγγελθούν τώρα (με απόθεμα). Τα μεγέθη στέλνονται ως παραλλαγές.</span>
              </span>
            </label>
            <Field label="Διαθεσιμότητα που δείχνει το Skroutz" hint="Σε πόσες εργάσιμες παραδίδετε την παραγγελία στο courier. «Άμεσα διαθέσιμο» μόνο αν έχετε ενεργή την Express παράδοση στο Skroutz.">
              <Select value={f.skroutzAvailability} onChange={(e) => setF({ ...f, skroutzAvailability: e.target.value })}>
                {d.availabilityOptions.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </Select>
            </Field>
            {d.urls && <CopyUrl url={d.urls.skroutz} on={d.skroutz && d.storeOpen} />}
            <p className="text-xs text-muted">
              Δώστε τη διεύθυνση στο Skroutz (merchants.skroutz.gr). Το Skroutz κατεβάζει και τις φωτογραφίες: θέλουν τουλάχιστον 1000 pixel στη μία πλευρά.
            </p>
          </div>
        </Card>
        <Card title={<span className="inline-flex items-center gap-2">Google Merchant Center {d.google ? <Badge tone="ok">ενεργό</Badge> : <Badge>ανενεργό</Badge>}</span>}>
          <div className="space-y-4">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={f.google} onChange={(e) => setF({ ...f, google: e.target.checked })} />
              <span>
                Αρχείο για τη Google (Shopping, δωρεάν καταχωρίσεις)
                <span className="mt-0.5 block text-xs text-muted">Τα εξαντλημένα προϊόντα εμφανίζονται ως «εξαντλημένο», όπως στο κατάστημα. Κάθε μέγεθος είναι ξεχωριστή καταχώριση της ίδιας ομάδας.</span>
              </span>
            </label>
            {d.urls && <CopyUrl url={d.urls.google} on={d.google && d.storeOpen} />}
            <p className="text-xs text-muted">Στο Google Merchant Center: Προϊόντα → Προσθήκη προϊόντων → Αρχείο → Προγραμματισμένη λήψη, με αυτή τη διεύθυνση.</p>
            <p className="text-xs text-muted">
              Για το BestPrice: ζητήστε από το BestPrice τη μορφή αρχείου που δέχεται. Αν δέχεται τη μορφή του Skroutz, δώστε τη διεύθυνση του Skroutz.
            </p>
          </div>
        </Card>
      </div>
      <div className="mt-4 flex justify-end">
        <Button variant="primary" disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>
          Αποθήκευση
        </Button>
      </div>

      <Card className="mt-6" title="Τι χρειάζονται τα προϊόντα">
        <div className="grid gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-md border border-line p-3">
            <div className="text-2xl font-semibold">{r.products}</div>
            <div className="text-xs text-muted">δημοσιευμένα προϊόντα</div>
          </div>
          <div className="rounded-md border border-line p-3">
            <div className="text-2xl font-semibold">{r.included.skroutz}</div>
            <div className="text-xs text-muted">στο Skroutz ({r.outOfStock} χωρίς απόθεμα δεν μπαίνουν)</div>
          </div>
          <div className="rounded-md border border-line p-3">
            <div className="text-2xl font-semibold">{r.included.google}</div>
            <div className="text-xs text-muted">καταχωρίσεις στη Google</div>
          </div>
        </div>
        <ul className="mt-4 space-y-1 text-sm">
          {Object.entries(r.missing).map(([k, n]) => (
            <li key={k} className="flex items-center justify-between gap-3 border-b border-line py-1.5 last:border-0">
              <span>Χωρίς {MISSING[k]}</span>
              {n ? <Badge tone="warn">{n}</Badge> : <Badge tone="ok">κανένα</Badge>}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted">
          Το Skroutz θέλει σε κάθε προϊόν φωτογραφία, μάρκα, κωδικό κατασκευαστή, barcode, κατηγορία και περιγραφή. Όσα λείπουν καθυστερούν ή εμποδίζουν την καταχώριση.
        </p>
        {r.examples.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium">Διορθώστε πρώτα αυτά</h3>
            <ul className="space-y-1 text-sm">
              {r.examples.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2">
                  <Link to={`/products/${e.id}`} className="font-medium text-accent hover:underline">
                    {e.title}
                  </Link>
                  <span className="text-xs text-muted">χωρίς {e.missing.map((m) => MISSING[m]).join(', ')}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </>
  );
}

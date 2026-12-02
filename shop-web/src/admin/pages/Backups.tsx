import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Empty, Table, Td, Th } from '../../lib/ui';

interface BackupFile {
  name: string;
  size: number;
  createdAt: string;
}
interface Offsite {
  configured: boolean;
  host: string | null;
  bucket: string | null;
  encrypted: boolean;
  keep: number | null;
  lastUploadAt: string | null;
  lastFile: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}
interface Backups {
  folder: string | null;
  keep: number;
  due: boolean;
  files: BackupFile[];
  offsite: Offsite;
}

const KIND: Record<string, string> = { auto: 'αυτόματο', manual: 'χειροκίνητο', 'before-restore': 'πριν από επαναφορά', 'before-rollback': 'πριν από επιστροφή έκδοσης' };
const kindOf = (name: string) => {
  const m = /_(auto|manual|before-restore|before-rollback|before-update-v(\d+)-(\d+)-(\d+))\.jsonl\.gz$/.exec(name);
  if (!m) return '';
  return m[2] ? `πριν από την ενημέρωση ${m[2]}.${m[3]}.${m[4]}` : (KIND[m[1]] ?? '');
};

/** Copies in cloud storage: set up on the server (sudo eshop offsite), shown and pushed here. */
function OffsiteLine({ o }: { o: Offsite }) {
  const qc = useQueryClient();
  const sync = useMutation({
    mutationFn: () => api.post<{ uploaded: string[] }>('/api/admin/backups/offsite-sync'),
    onSuccess: (r) => {
      toast.success(r.uploaded.length ? `Ανέβηκαν στο cloud: ${r.uploaded.length}` : 'Όλα είναι ήδη στο cloud');
      qc.invalidateQueries({ queryKey: ['backups'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!o.configured)
    return (
      <div className="mb-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn">
        Τα αντίγραφα μένουν μόνο σε αυτόν τον server. Για αντίγραφα και σε cloud storage (π.χ. Backblaze B2, Cloudflare R2), στον server:{' '}
        <code className="font-mono">sudo eshop offsite</code>
      </div>
    );
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-2/50 px-4 py-3 text-sm">
      <div className="min-w-0">
        <p className="font-medium">
          Αντίγραφα και στο cloud: {o.bucket} <span className="font-normal text-muted">({o.host})</span> {o.encrypted ? <Badge tone="ok">κρυπτογραφημένα</Badge> : <Badge>χωρίς κρυπτογράφηση</Badge>}
        </p>
        <p className="mt-0.5 text-xs text-muted">
          Τελευταίο ανέβασμα: {o.lastUploadAt ? `${when(o.lastUploadAt)} (${o.lastFile})` : 'κανένα ακόμα'} · κρατούνται τα {o.keep} πιο πρόσφατα
        </p>
        {o.lastError && <p className="mt-1 text-xs text-bad">Πρόβλημα στο τελευταίο ανέβασμα ({when(o.lastErrorAt)}): {o.lastError}</p>}
      </div>
      <Button size="sm" loading={sync.isPending} onClick={() => sync.mutate()}>
        Ανέβασμα τώρα
      </Button>
    </div>
  );
}
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);

/** Settings → Backups: daily backups on the server, made now and downloaded here. */
export function BackupsCard() {
  const qc = useQueryClient();
  const b = useQuery({ queryKey: ['backups'], queryFn: () => api.get<Backups>('/api/admin/backups') });
  const now = useMutation({
    mutationFn: () => api.post<BackupFile>('/api/admin/backups'),
    onSuccess: (f) => {
      toast.success(`Έτοιμο: ${size(f.size)}`);
      qc.invalidateQueries({ queryKey: ['backups'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const d = b.data;
  return (
    <Card
      className="lg:col-span-2"
      title={
        <span className="inline-flex items-center gap-2">
          Αντίγραφα ασφαλείας
          {d && (d.folder ? d.due ? <Badge tone="warn">εκκρεμεί</Badge> : <Badge tone="ok">ενεργά</Badge> : <Badge tone="bad">ανενεργά</Badge>)}
        </span>
      }
      actions={
        d?.folder && (
          <Button size="sm" loading={now.isPending} onClick={() => now.mutate()}>
            Αντίγραφο τώρα
          </Button>
        )
      }
    >
      {d?.folder && d.offsite && <OffsiteLine o={d.offsite} />}
      {d && !d.folder ? (
        <p className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          Δεν έχει οριστεί φάκελος αντιγράφων στον server (SHOP_BACKUP_DIR): δεν γίνονται αυτόματα αντίγραφα ασφαλείας.
        </p>
      ) : (
        <p className="mb-4 text-sm text-fg-2">
          Κάθε μέρα γίνεται αυτόματα ένα πλήρες αντίγραφο (προϊόντα, παραγγελίες, πελάτες, ρυθμίσεις, εικόνες). Κρατούνται τα {d?.keep ?? 14} πιο πρόσφατα στον
          server. Κατεβάζετε κατά διαστήματα ένα και το φυλάτε και αλλού. Περιέχει στοιχεία πελατών, γι' αυτό φυλάξτε το με προσοχή.
        </p>
      )}
      {d?.folder &&
        (!d.files.length ? (
          <Empty title="Δεν υπάρχει ακόμα αντίγραφο">Το πρώτο γίνεται μέσα στην επόμενη μισή ώρα, ή πατήστε «Αντίγραφο τώρα».</Empty>
        ) : (
          <Table head={<tr><Th>Πότε</Th><Th>Είδος</Th><Th>Μέγεθος</Th><Th /></tr>}>
            {d.files.slice(0, 20).map((f) => (
              <tr key={f.name}>
                <Td>{when(f.createdAt)}</Td>
                <Td className="text-fg-2">{kindOf(f.name)}</Td>
                <Td className="tabular-nums">{size(f.size)}</Td>
                <Td className="text-right">
                  <a
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-xs font-medium hover:bg-surface-2"
                    href={`/api/admin/backups/${encodeURIComponent(f.name)}`}
                    download={f.name}
                  >
                    <Download className="size-3.5" /> Λήψη
                  </a>
                </Td>
              </tr>
            ))}
          </Table>
        ))}
      {d?.folder && (
        <p className="mt-4 text-xs text-muted">
          Επαναφορά γίνεται μόνο στον server (για ασφάλεια, όχι από εδώ): <code className="font-mono">sudo eshop restore &lt;αρχείο&gt;</code> (ή{' '}
          <code className="font-mono">node shop/dist/cli.js restore &lt;αρχείο&gt;</code> χωρίς τον εγκαταστάτη). Πριν από την επαναφορά κρατιέται αντίγραφο των τωρινών
          δεδομένων.
        </p>
      )}
    </Card>
  );
}

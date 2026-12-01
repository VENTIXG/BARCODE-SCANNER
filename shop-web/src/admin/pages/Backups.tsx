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
interface Backups {
  folder: string | null;
  keep: number;
  due: boolean;
  files: BackupFile[];
}

const KIND: Record<string, string> = { auto: 'αυτόματο', manual: 'χειροκίνητο', 'before-restore': 'πριν από επαναφορά' };
const kindOf = (name: string) => KIND[/_(auto|manual|before-restore)\.jsonl\.gz$/.exec(name)?.[1] ?? ''] ?? '';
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
          Επαναφορά γίνεται μόνο στον server (για ασφάλεια, όχι από εδώ): <code className="font-mono">node shop/dist/cli.js restore &lt;αρχείο&gt;</code>. Πριν από την
          επαναφορά κρατιέται αντίγραφο των τωρινών δεδομένων.
        </p>
      )}
    </Card>
  );
}

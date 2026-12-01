import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError, api } from '../../lib/api';
import { when } from '../../lib/format';
import { Badge, Button, Card, Field, Input, Modal, Select } from '../../lib/ui';

type Security = 'starttls' | 'tls' | 'none';
export interface MailStatus {
  configured: boolean;
  source: 'environment' | 'settings' | null;
  host: string;
  port: number;
  security: Security;
  username: string;
  fromAddress: string;
  fromName: string;
  passwordSaved: boolean;
  passwordUnreadable: boolean;
  publicUrl: string;
  queue: { pending: number; failed: number; lastSentAt: string | null; lastError: string | null; paused: { until: string; reason: string } | null };
}

const PORT: Record<Security, number> = { starttls: 587, tls: 465, none: 25 };

/** Server error codes (shop/src/lib/mailer.ts, routes/adminCommerce.ts) in Greek. */
const ERRORS: Record<string, string> = {
  SMTP_AUTH: 'Ο mail server δεν δέχτηκε το όνομα χρήστη ή τον κωδικό.',
  SMTP_HOST: 'Δεν υπάρχει mail server με αυτό το όνομα. Ελέγξτε τον διακομιστή.',
  SMTP_TLS: 'Απέτυχε η ασφαλής σύνδεση με τον mail server. Ελέγξτε τη ρύθμιση «Ασφάλεια».',
  SMTP_TIMEOUT: 'Ο mail server δεν απάντησε εγκαίρως. Ελέγξτε τον διακομιστή και τη θύρα.',
  SMTP_UNREACHABLE: 'Ο mail server δεν απαντά σε αυτή τη διεύθυνση και θύρα.',
  SMTP_REJECTED: 'Ο mail server απέρριψε το μήνυμα.',
  SMTP_TEMPORARY: 'Ο mail server δεν μπόρεσε να δεχτεί το μήνυμα προς το παρόν. Δοκιμάστε ξανά σε λίγο.',
  SMTP_ERROR: 'Η αποστολή απέτυχε.',
  SMTP_PLAINTEXT_PASSWORD: 'Χωρίς κρυπτογράφηση ο κωδικός θα ταξίδευε απροστάτευτος: επιλέξτε STARTTLS ή TLS.',
  SMTP_NO_PASSWORD: 'Γράψτε τον κωδικό του λογαριασμού e-mail.',
  NO_PUBLIC_URL: 'Ορίστε πρώτα τη «Δημόσια διεύθυνση καταστήματος» (πιο πάνω) και πατήστε «Αποθήκευση»: χρειάζεται για τους συνδέσμους στα e-mail.',
  SMTP_NOT_SET: 'Ορίστε πρώτα τον mail server.',
  SMTP_FROM_ENVIRONMENT: 'Ο mail server ορίζεται από το περιβάλλον του server και δεν αλλάζει από εδώ.',
};

export function mailError(e: unknown): string {
  if (!(e instanceof ApiError)) return (e as Error)?.message ?? String(e);
  const d = (e.details ?? {}) as { detail?: string; portHint?: boolean };
  if (e.code === 'VALIDATION_ERROR') return `Ελέγξτε τα πεδία (${e.message}).`;
  const base = ERRORS[e.code ?? ''] ?? e.message;
  return `${base}${d.portHint ? ' Η θύρα 465 χρησιμοποιείται με TLS και η 587 με STARTTLS.' : ''}${d.detail ? ` Απάντηση: ${d.detail}` : ''}`;
}

const empty = { host: '', port: 587, security: 'starttls' as Security, username: '', password: '', fromAddress: '', fromName: '' };

export function EmailSettings({ storeName, storeEmail }: { storeName: string; storeEmail: string }) {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['email-settings'], queryFn: () => api.get<MailStatus>('/api/admin/email-settings'), refetchInterval: 30_000 });
  const s = status.data;
  const [f, setF] = useState(empty);
  const [testTo, setTestTo] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  useEffect(() => {
    if (!s) return;
    if (s.source === 'settings') setF({ host: s.host, port: s.port, security: s.security, username: s.username, password: '', fromAddress: s.fromAddress, fromName: s.fromName });
  }, [s?.source, s?.host, s?.port, s?.security, s?.username, s?.fromAddress, s?.fromName]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setTestTo((v) => v || storeEmail), [storeEmail]);

  const done = (data: MailStatus) => {
    qc.setQueryData(['email-settings'], data);
    qc.invalidateQueries({ queryKey: ['emails'] });
  };
  const save = useMutation({
    mutationFn: () =>
      api.put<MailStatus>('/api/admin/email-settings', { ...f, host: f.host.trim(), username: f.username.trim(), fromAddress: f.fromAddress.trim(), fromName: f.fromName.trim(), password: f.password || null }),
    onSuccess: (r) => {
      done(r);
      setF((x) => ({ ...x, password: '' }));
      toast.success('Ο mail server δέχτηκε τη σύνδεση. Τα e-mail στέλνονται από τώρα.');
    },
  });
  const remove = useMutation({
    mutationFn: () => api.del<MailStatus>('/api/admin/email-settings'),
    onSuccess: (r) => {
      done(r);
      setConfirmOff(false);
      setF(empty);
      toast.success('Η αποστολή e-mail σταμάτησε');
    },
    onError: (e) => toast.error(mailError(e)),
  });
  const test = useMutation({
    mutationFn: () => api.post('/api/admin/email-settings/test', { to: testTo.trim() }),
    onSuccess: () => {
      toast.success(`Στάλθηκε στο ${testTo.trim()}. Ελέγξτε και τον φάκελο ανεπιθύμητης αλληλογραφίας.`);
      qc.invalidateQueries({ queryKey: ['email-settings'] });
      qc.invalidateQueries({ queryKey: ['emails'] });
    },
  });

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const fill = (preset: 'gmail' | 'hosting') => {
    const domain = (f.fromAddress || f.username || storeEmail).split('@')[1] ?? '';
    if (preset === 'gmail') setF((x) => ({ ...x, host: 'smtp.gmail.com', port: 587, security: 'starttls' }));
    else setF((x) => ({ ...x, host: domain ? `mail.${domain}` : 'mail.', port: 465, security: 'tls' }));
  };
  const fromEnv = s?.source === 'environment';
  const troubled = Boolean(s?.configured && (s.queue.paused || s.queue.lastError));
  const canSave = f.host.trim() && f.fromAddress.trim() && (!f.username.trim() || f.password || (s?.passwordSaved && !s.passwordUnreadable));

  return (
    <Card
      className="lg:col-span-2"
      title={
        <span className="inline-flex items-center gap-2">
          Αποστολή e-mail (SMTP)
          {s && (s.configured ? troubled ? <Badge tone="warn">με σφάλματα</Badge> : <Badge tone="ok">ενεργή</Badge> : <Badge>δεν έχει οριστεί</Badge>)}
        </span>
      }
    >
      <p className="mb-4 text-sm text-fg-2">
        Τα e-mail προς τους πελάτες (παραγγελία, πληρωμή, αποστολή, αλλαγή κωδικού) φεύγουν από τον λογαριασμό e-mail που ορίζετε εδώ.
        {!s?.configured && ' Μέχρι τότε κρατούνται στο «Ειδοποιήσεις & e-mail» και δεν φεύγουν.'}
      </p>
      {s && !s.publicUrl && (
        <p className="mb-4 rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">
          Ορίστε πρώτα τη «Δημόσια διεύθυνση καταστήματος» (πιο πάνω): οι σύνδεσμοι στα e-mail χρειάζονται τη διεύθυνση του site.
        </p>
      )}
      {fromEnv ? (
        <p className="text-sm text-fg-2">
          Ορίζεται από το περιβάλλον του server: <span className="font-mono">{s.host}:{s.port}</span> ({s.security.toUpperCase()}) · αποστολέας <span className="font-mono">{s.fromAddress}</span>
        </p>
      ) : (
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="flex flex-wrap items-center gap-2 text-sm sm:col-span-2">
            <span className="text-fg-2">Συμπλήρωση για:</span>
            <Button type="button" size="sm" onClick={() => fill('gmail')}>Gmail / Google Workspace</Button>
            <Button type="button" size="sm" onClick={() => fill('hosting')}>E-mail του hosting (cPanel, Plesk)</Button>
          </div>
          <Field label="Διακομιστής (SMTP server)" hint={f.host === 'smtp.gmail.com' ? 'Στο Gmail ο κωδικός είναι «κωδικός εφαρμογής» (App Password), όχι ο κανονικός.' : 'π.χ. mail.example.gr'}>
            <Input id="smtp-host" value={f.host} onChange={(e) => set('host', e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Ασφάλεια">
              <Select
                id="smtp-security"
                value={f.security}
                onChange={(e) => {
                  const v = e.target.value as Security;
                  setF((x) => ({ ...x, security: v, port: Object.values(PORT).includes(x.port) ? PORT[v] : x.port }));
                }}
              >
                <option value="starttls">STARTTLS</option>
                <option value="tls">TLS / SSL</option>
                <option value="none">Χωρίς (μόνο τοπικός server)</option>
              </Select>
            </Field>
            <Field label="Θύρα">
              <Input id="smtp-port" type="number" min={1} max={65535} value={f.port} onChange={(e) => set('port', Number(e.target.value))} />
            </Field>
          </div>
          <Field label="Όνομα χρήστη" hint="Συνήθως η διεύθυνση e-mail του λογαριασμού">
            <Input id="smtp-user" value={f.username} onChange={(e) => set('username', e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <Field
            label="Κωδικός"
            hint={s?.passwordUnreadable ? undefined : s?.passwordSaved ? 'Αποθηκευμένος. Αφήστε κενό για να μείνει ο ίδιος.' : undefined}
            error={s?.passwordUnreadable ? 'Ο αποθηκευμένος κωδικός δεν διαβάζεται πια (άλλαξε το μυστικό κλειδί του server): γράψτε τον ξανά.' : null}
          >
            <Input id="smtp-password" type="password" value={f.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="Διεύθυνση αποστολέα" hint={storeEmail && f.fromAddress && storeEmail !== f.fromAddress ? `Οι απαντήσεις πηγαίνουν στο ${storeEmail}` : 'Αυτή βλέπει ο πελάτης'}>
            <Input id="smtp-from" type="email" value={f.fromAddress} onChange={(e) => set('fromAddress', e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Όνομα αποστολέα">
            <Input id="smtp-from-name" value={f.fromName} placeholder={storeName} onChange={(e) => set('fromName', e.target.value)} />
          </Field>
          {save.error && (
            <div role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad sm:col-span-2">
              {mailError(save.error)}
            </div>
          )}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" variant="primary" loading={save.isPending} disabled={!canSave}>
              Έλεγχος σύνδεσης & αποθήκευση
            </Button>
            {s?.configured && (
              <Button type="button" variant="ghost" onClick={() => setConfirmOff(true)}>
                Κατάργηση
              </Button>
            )}
          </div>
        </form>
      )}

      {s?.configured && (
        <div className="mt-5 space-y-4 border-t border-line pt-4">
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-fg-2">Σε αναμονή</dt>
              <dd className="text-lg font-semibold tabular-nums">{s.queue.pending}</dd>
            </div>
            <div>
              <dt className="text-xs text-fg-2">Απέτυχαν (7 ημέρες)</dt>
              <dd className={`text-lg font-semibold tabular-nums ${s.queue.failed ? 'text-bad' : ''}`}>{s.queue.failed}</dd>
            </div>
            <div>
              <dt className="text-xs text-fg-2">Τελευταία αποστολή</dt>
              <dd>{when(s.queue.lastSentAt)}</dd>
            </div>
          </dl>
          {s.queue.paused ? (
            <p className="text-sm text-warn">Η αποστολή ξαναδοκιμάζεται στις {when(s.queue.paused.until)}: {s.queue.paused.reason}</p>
          ) : (
            s.queue.lastError && <p className="text-sm text-warn">Τελευταίο σφάλμα: {s.queue.lastError}</p>
          )}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              test.mutate();
            }}
          >
            <Field label="Δοκιμαστικό e-mail προς" className="min-w-64 flex-1">
              <Input id="smtp-test-to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
            </Field>
            <Button type="submit" loading={test.isPending} disabled={!testTo.trim()}>
              Αποστολή δοκιμαστικού
            </Button>
          </form>
          {test.error && (
            <div role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
              {mailError(test.error)}
            </div>
          )}
        </div>
      )}

      <Modal
        open={confirmOff}
        title="Κατάργηση αποστολής e-mail;"
        onClose={() => setConfirmOff(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOff(false)}>Άκυρο</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Κατάργηση</Button>
          </>
        }
      >
        <p className="text-sm">Τα νέα e-mail θα κρατούνται μόνο στη διαχείριση και δεν θα φεύγουν προς τους πελάτες. Ο αποθηκευμένος κωδικός διαγράφεται.</p>
      </Modal>
    </Card>
  );
}

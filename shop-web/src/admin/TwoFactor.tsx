import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button, ErrorBox, Field, Input } from '../lib/ui';
import { useMe, type Me } from './session';

type Step = { kind: 'off' } | { kind: 'scan'; secret: string; qr: string } | { kind: 'codes'; codes: string[] };

/** The ten recovery codes, shown once, with a way to keep them. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  return (
    <div className="space-y-4">
      <p className="text-sm">
        Κωδικοί ανάκτησης: ο καθένας δουλεύει <strong>μία φορά</strong>, αν χάσετε το κινητό. Φυλάξτε τους κάπου ασφαλές (εκτύπωση ή password manager).
        <strong> Δεν θα ξαναεμφανιστούν.</strong>
      </p>
      <ol className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md border border-line bg-surface-2 p-3 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() =>
            navigator.clipboard.writeText(text).then(
              () => toast.success('Αντιγράφηκαν'),
              () => toast.error('Επιλέξτε τους κωδικούς και αντιγράψτε τους με Ctrl+C'),
            )
          }
        >
          Αντιγραφή
        </Button>
        <a
          className="inline-flex h-10 items-center rounded-md border border-line px-4 text-sm hover:bg-surface-2"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(`Κωδικοί ανάκτησης (μία χρήση ο καθένας)\n\n${text}\n`)}`}
          download="kodikoi-anaktisis.txt"
        >
          Λήψη αρχείου
        </a>
        <Button variant="primary" onClick={onDone}>
          Τους φύλαξα
        </Button>
      </div>
    </div>
  );
}

/** Set-up: password → QR code → first code → recovery codes. */
export function TwoFactorSetup({ onDone }: { onDone?: () => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: 'off' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const run = async (e: FormEvent, fn: () => Promise<void>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (step.kind === 'codes')
    return (
      <RecoveryCodes
        codes={step.codes}
        onDone={() => {
          qc.invalidateQueries({ queryKey: ['me'] });
          onDone?.();
        }}
      />
    );
  if (step.kind === 'scan')
    return (
      <form
        className="space-y-4"
        onSubmit={(e) =>
          run(e, async () => {
            const r = await api.post<{ recoveryCodes: string[] }>('/api/admin/auth/two-factor/enable', { code: code.trim() });
            setStep({ kind: 'codes', codes: r.recoveryCodes });
          })
        }
      >
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>Ανοίξτε μια εφαρμογή επαλήθευσης στο κινητό (Google Authenticator, Microsoft Authenticator, 1Password κ.ά.).</li>
          <li>Σκανάρετε τον κωδικό QR.</li>
          <li>Γράψτε τον 6ψήφιο κωδικό που εμφανίζεται.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-4">
          <img src={step.qr} alt="Κωδικός QR για την εφαρμογή επαλήθευσης" className="size-44 rounded-md bg-white p-2" />
          <div className="min-w-0 flex-1 text-xs text-fg-2">
            Δεν σκανάρει; Γράψτε στην εφαρμογή αυτό το κλειδί:
            <div className="mt-1 font-mono text-sm break-all text-fg">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</div>
          </div>
        </div>
        <Field label="Κωδικός από την εφαρμογή">
          <Input id="totp-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" loading={busy} disabled={code.length !== 6}>
          Ενεργοποίηση
        </Button>
      </form>
    );
  return (
    <form
      className="space-y-4"
      onSubmit={(e) =>
        run(e, async () => {
          const r = await api.post<{ secret: string; qr: string }>('/api/admin/auth/two-factor/setup', { password });
          setStep({ kind: 'scan', secret: r.secret, qr: r.qr });
        })
      }
    >
      <p className="text-sm text-fg-2">Μετά τον κωδικό σας θα ζητείται και ένας 6ψήφιος κωδικός από το κινητό σας. Έτσι, ένας κλεμμένος κωδικός δεν αρκεί για να μπει κάποιος.</p>
      <Field label="Ο κωδικός σας (για επιβεβαίωση)">
        <Input id="totp-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <ErrorBox error={error} />
      <Button type="submit" variant="primary" loading={busy}>
        Συνέχεια
      </Button>
    </form>
  );
}

/** Account → two-step sign-in: state, set up, new recovery codes, turn off. */
export function TwoFactorPanel() {
  const me = useMe();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'view' | 'setup' | 'codes' | 'off'>('view');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const withPassword = (path: string, then: (r: { recoveryCodes?: string[] }) => void) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      then(await api.post<{ recoveryCodes?: string[] }>(path, { password }));
      setPassword('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (codes) return <RecoveryCodes codes={codes} onDone={() => { setCodes(null); setMode('view'); qc.invalidateQueries({ queryKey: ['me'] }); }} />;
  if (mode === 'setup') return <TwoFactorSetup onDone={() => setMode('view')} />;
  if (mode === 'codes' || mode === 'off')
    return (
      <form className="space-y-4" onSubmit={mode === 'codes' ? withPassword('/api/admin/auth/two-factor/recovery-codes', (r) => setCodes(r.recoveryCodes ?? [])) : withPassword('/api/admin/auth/two-factor/disable', () => { toast.success('Ο διπλός έλεγχος απενεργοποιήθηκε'); qc.invalidateQueries({ queryKey: ['me'] }); setMode('view'); })}>
        <p className="text-sm text-fg-2">{mode === 'codes' ? 'Οι παλιοί κωδικοί ανάκτησης θα σταματήσουν να ισχύουν.' : 'Η σύνδεση θα ζητά ξανά μόνο τον κωδικό σας.'}</p>
        <Field label="Ο κωδικός σας (για επιβεβαίωση)">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </Field>
        <ErrorBox error={error} />
        <div className="flex gap-2">
          <Button type="submit" variant={mode === 'off' ? 'danger' : 'primary'} loading={busy}>{mode === 'codes' ? 'Νέοι κωδικοί ανάκτησης' : 'Απενεργοποίηση'}</Button>
          <Button variant="ghost" onClick={() => setMode('view')}>Άκυρο</Button>
        </div>
      </form>
    );
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm">
        <ShieldCheck className={`size-5 ${me.twoFactor ? 'text-ok' : 'text-muted'}`} />
        Διπλός έλεγχος σύνδεσης {me.twoFactor ? <Badge tone="ok">ενεργός</Badge> : <Badge tone={me.twoFactorRequired ? 'bad' : 'warn'}>ανενεργός</Badge>}
      </div>
      {me.twoFactor ? (
        <>
          <p className="text-sm text-fg-2">Απομένουν {me.recoveryCodesLeft ?? 0} κωδικοί ανάκτησης.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setMode('codes')}>Νέοι κωδικοί ανάκτησης</Button>
            {!me.twoFactorRequired && <Button variant="ghost" onClick={() => setMode('off')}>Απενεργοποίηση</Button>}
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-fg-2">Προστατεύει τον λογαριασμό ακόμα κι αν κάποιος μάθει τον κωδικό σας. Συνιστάται σε όλους τους διαχειριστές.</p>
          <Button variant="primary" onClick={() => setMode('setup')}>Ενεργοποίηση</Button>
        </>
      )}
    </div>
  );
}

/** Shown instead of the admin when the owner requires two-step sign-in and it is not set up yet. */
export function TwoFactorRequired({ me }: { me: Me }) {
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md animate-fade-up rounded-2xl border border-line bg-surface p-7 shadow-[0_30px_80px_-40px_rgb(0_0_0/0.35)]">
        <h1 className="mb-3 font-display text-[30px] leading-[1.05] font-light tracking-[-0.02em]">Διπλός έλεγχος σύνδεσης</h1>
        <p className="mb-5 text-sm text-fg-2">Για τους διαχειριστές του καταστήματος ({me.email}) είναι υποχρεωτικός. Ρυθμίζεται μία φορά, σε ένα λεπτό.</p>
        <TwoFactorSetup />
      </div>
    </main>
  );
}

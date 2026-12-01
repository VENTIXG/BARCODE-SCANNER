import { useState, type FormEvent } from 'react';
import { Copy, Download, ShieldCheck, ShieldOff } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { Badge, Button, ErrorBox, Field, Input } from './ui';

/** The ten recovery codes, shown once, with ways to keep them. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useT();
  const text = codes.join('\n');
  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-2">
        {t('Recovery codes: each one works once, if you lose your phone. Keep them somewhere safe (printed, or in a password manager).')}{' '}
        <strong className="text-fg">{t('They will not be shown again.')}</strong>
      </p>
      <ol data-testid="recovery-codes" className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-xl border border-line bg-surface-2 p-4 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          icon={<Copy className="size-4" />}
          onClick={() =>
            navigator.clipboard?.writeText(text).then(
              () => toast.success(t('Copied')),
              () => toast.error(t('Select the codes and copy them with Ctrl+C')),
            )
          }
        >
          {t('Copy')}
        </Button>
        <a
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3.5 text-sm font-medium text-fg shadow-sm hover:bg-surface-3"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${t('Recovery codes (each works once)')}\n\n${text}\n`)}`}
          download="recovery-codes.txt"
        >
          <Download className="size-4" /> {t('Download')}
        </a>
        <Button variant="primary" className="ml-auto" onClick={onDone}>
          {t('I have saved them')}
        </Button>
      </div>
    </div>
  );
}

type Step = { kind: 'password' } | { kind: 'scan'; secret: string; qr: string } | { kind: 'codes'; codes: string[] };

/** Set-up: password → QR code → first code → recovery codes. */
export function TwoFactorSetup({ onDone }: { onDone?: () => void }) {
  const t = useT();
  const { refresh } = useAuth();
  const [step, setStep] = useState<Step>({ kind: 'password' });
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
          toast.success(t('Two-step sign-in is on'));
          void refresh();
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
            const r = await api.post<{ data: { recoveryCodes: string[] } }>('/auth/two-factor/enable', { code: code.trim() });
            setStep({ kind: 'codes', codes: r.data.recoveryCodes });
          })
        }
      >
        <ol className="list-decimal space-y-1 pl-5 text-sm text-fg-2">
          <li>{t('Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password and others).')}</li>
          <li>{t('Scan the QR code.')}</li>
          <li>{t('Type the 6-digit code it shows.')}</li>
        </ol>
        <div className="flex flex-wrap items-center gap-4">
          <img src={step.qr} alt={t('QR code for the authenticator app')} className="size-44 rounded-xl border border-line bg-white p-2" />
          <div className="min-w-0 flex-1 text-xs text-muted">
            {t('Cannot scan? Type this key in the app:')}
            <div data-testid="totp-secret" className="mt-1 font-mono text-sm break-all text-fg">
              {step.secret.replace(/(.{4})/g, '$1 ').trim()}
            </div>
          </div>
        </div>
        <Field label={t('Code from the app')}>
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            className="font-mono tracking-[0.3em]"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            required
            autoFocus
          />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" loading={busy} disabled={code.length !== 6}>
          {t('Turn on')}
        </Button>
      </form>
    );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) =>
        run(e, async () => {
          const r = await api.post<{ data: { secret: string; qr: string } }>('/auth/two-factor/setup', { password });
          setPassword('');
          setStep({ kind: 'scan', secret: r.data.secret, qr: r.data.qr });
        })
      }
    >
      <p className="text-sm text-fg-2">
        {t('After your password, a 6-digit code from your phone will be asked too. A stolen password is then not enough to sign in as you.')}
      </p>
      <Field label={t('Your password (to confirm)')}>
        <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <ErrorBox error={error} />
      <Button type="submit" variant="primary" loading={busy}>
        {t('Continue')}
      </Button>
    </form>
  );
}

/** My account → two-step sign-in: state, set up, new recovery codes, turn off. */
export function TwoFactorPanel() {
  const t = useT();
  const { user, refresh } = useAuth();
  const [mode, setMode] = useState<'view' | 'setup' | 'codes' | 'off'>('view');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  if (!user) return null;

  const withPassword = (path: string, then: (r: { data?: { recoveryCodes?: string[] } }) => void) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      then(await api.post<{ data?: { recoveryCodes?: string[] } }>(path, { password }));
      setPassword('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const back = () => (setMode('view'), setError(null), setPassword(''));

  if (codes)
    return (
      <div className="p-4">
        <RecoveryCodes codes={codes} onDone={() => (setCodes(null), back(), void refresh())} />
      </div>
    );
  if (mode === 'setup')
    return (
      <div className="p-4">
        <TwoFactorSetup onDone={back} />
      </div>
    );
  if (mode === 'codes' || mode === 'off')
    return (
      <form
        className="space-y-4 p-4"
        onSubmit={
          mode === 'codes'
            ? withPassword('/auth/two-factor/recovery-codes', (r) => setCodes(r.data?.recoveryCodes ?? []))
            : withPassword('/auth/two-factor/disable', () => {
                toast.success(t('Two-step sign-in is off'));
                back();
                void refresh();
              })
        }
      >
        <p className="text-sm text-fg-2">
          {mode === 'codes' ? t('The old recovery codes will stop working.') : t('Signing in will ask for your password only.')}
        </p>
        <Field label={t('Your password (to confirm)')}>
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </Field>
        <ErrorBox error={error} />
        <div className="flex gap-2">
          <Button type="submit" variant={mode === 'off' ? 'danger' : 'primary'} loading={busy}>
            {mode === 'codes' ? t('New recovery codes') : t('Turn off')}
          </Button>
          <Button variant="ghost" onClick={back}>
            {t('Cancel')}
          </Button>
        </div>
      </form>
    );

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2 text-sm">
        {user.twoFactor ? <ShieldCheck className="size-5 text-ok" /> : <ShieldOff className="size-5 text-muted" />}
        <span className="font-medium">{t('Two-step sign-in')}</span>
        {user.twoFactor ? (
          <Badge tone="ok">{t('Turned on')}</Badge>
        ) : (
          <Badge tone={user.twoFactorRequired ? 'bad' : 'warn'}>{t('Not turned on')}</Badge>
        )}
      </div>
      {user.twoFactor ? (
        <>
          <p className="text-sm text-fg-2">
            {t('{n} recovery codes left.', { n: user.recoveryCodesLeft ?? 0 })}
            {(user.recoveryCodesLeft ?? 0) <= 3 && <> {t('Make new ones before they run out.')}</>}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setMode('codes')}>{t('New recovery codes')}</Button>
            {!user.twoFactorRequired && (
              <Button variant="ghost" onClick={() => setMode('off')}>
                {t('Turn off')}
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-fg-2">
            {t('Protects your account even if someone learns your password: signing in also needs a code from your phone. Recommended for administrators and managers.')}
          </p>
          <Button variant="primary" icon={<ShieldCheck className="size-4" />} onClick={() => setMode('setup')}>
            {t('Turn on two-step sign-in')}
          </Button>
        </>
      )}
    </div>
  );
}

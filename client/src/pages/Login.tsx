import { useState } from 'react';
import { ArrowLeft, Smartphone, Warehouse } from 'lucide-react';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { Button, ErrorBox, Field, Input } from '../components/ui';

export function LoginPage() {
  const { t, lang, setLang } = useI18n();
  const { login, verifyCode } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  // Two-step sign-in: after the password, a code from the app (or a recovery code).
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      // The ticket is valid for 5 minutes: after that, start from the password again.
      if (err instanceof ApiError && err.code === 'TICKET_EXPIRED') {
        setTicket(null);
        setCode('');
      }
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitPassword = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const next = await login(username, password);
      if (next) {
        setTicket(next.ticket);
        setCode('');
        setRecovery(false);
      }
    });
  };

  const submitCode = (value = code) => {
    if (!ticket) return;
    void run(async () => {
      try {
        await verifyCode(ticket, value.trim());
      } catch (err) {
        setCode('');
        throw err;
      }
    });
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex size-12 items-center justify-center rounded-xl bg-brand text-white shadow-lg shadow-brand/20">
            {ticket ? <Smartphone className="size-6" /> : <Warehouse className="size-6" />}
          </div>
          <h1 className="text-xl font-semibold text-fg">{ticket ? t('Two-step sign-in') : 'Warehouse IMS'}</h1>
          <p className="mt-1 text-sm text-muted">
            {!ticket
              ? t('Sign in to continue')
              : recovery
                ? t('Enter one of your recovery codes. Each one works once.')
                : t('Enter the 6-digit code from the authenticator app on your phone.')}
          </p>
        </div>
        {ticket ? (
          <form
            onSubmit={(e) => (e.preventDefault(), submitCode())}
            className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-sm"
          >
            {recovery ? (
              <Field label={t('Recovery code')}>
                <Input
                  key="recovery"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="xxxx-xxxx-xxxx"
                  className="font-mono"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  maxLength={40}
                  required
                />
              </Field>
            ) : (
              <Field label={t('Code from the app')}>
                <Input
                  key="totp"
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  placeholder="000000"
                  className="text-center font-mono text-2xl tracking-[0.4em]"
                  value={code}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                    setCode(digits);
                    // Six digits: no need to press the button.
                    if (digits.length === 6 && !loading) submitCode(digits);
                  }}
                  required
                />
              </Field>
            )}
            <ErrorBox error={error} />
            <Button type="submit" variant="primary" className="w-full" size="lg" loading={loading} disabled={recovery ? code.trim().length < 12 : code.length !== 6}>
              {t('Verify')}
            </Button>
            <div className="flex items-center justify-between text-sm">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-muted hover:text-fg"
                onClick={() => (setTicket(null), setCode(''), setError(null))}
              >
                <ArrowLeft className="size-3.5" /> {t('Back')}
              </button>
              <button type="button" className="text-brand-fg hover:underline" onClick={() => (setRecovery(!recovery), setCode(''), setError(null))}>
                {recovery ? t('Use the code from the app') : t('Lost your phone? Use a recovery code')}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={submitPassword} className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-sm">
            <Field label={t('Username')}>
              <Input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
            </Field>
            <Field label={t('Password')}>
              <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </Field>
            <ErrorBox error={error} />
            <Button type="submit" variant="primary" className="w-full" size="lg" loading={loading}>
              {t('Sign in')}
            </Button>
          </form>
        )}
        <div className="mt-4 text-center">
          <button onClick={() => setLang(lang === 'el' ? 'en' : 'el')} className="text-xs text-muted hover:text-fg">
            {lang === 'el' ? 'English' : 'Ελληνικά'}
          </button>
        </div>
      </div>
    </div>
  );
}

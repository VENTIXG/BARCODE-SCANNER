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
    <div className="grid min-h-full lg:grid-cols-[1.05fr_1fr]">
      {/* The product, on large screens: what this is, in a few words. */}
      <aside className="relative hidden overflow-hidden bg-[#0b0f1a] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute -top-48 -left-40 size-[640px] rounded-full bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--brand)_70%,transparent),transparent)] opacity-60 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -right-40 -bottom-56 size-[560px] rounded-full bg-[radial-gradient(closest-side,rgb(124_58_237/0.55),transparent)] opacity-50 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgb(255_255_255/0.04)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255/0.04)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]" aria-hidden />
        <div className="relative flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20 backdrop-blur">
            <Warehouse className="size-5" />
          </span>
          <span className="text-sm font-semibold tracking-[-0.01em]">Warehouse IMS</span>
        </div>
        <div className="relative">
          <p className="max-w-md text-[44px] leading-[1.05] font-semibold tracking-[-0.035em]">{t('Stock, barcodes and documents for every PC in the warehouse.')}</p>
          <ul className="mt-8 space-y-3 text-[15px] text-white/70">
            {[t('Scan, receive and dispatch in seconds'), t('Changes appear on every PC at once'), t('Connected to the e-shop'), t('Your data stays on your own server')].map((line) => (
              <li key={line} className="flex items-center gap-3">
                <span className="flex size-5 items-center justify-center rounded-full bg-white/10 text-[11px] ring-1 ring-white/20">✓</span>
                {line}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/40">© {new Date().getFullYear()} Warehouse IMS</p>
      </aside>
      <div className="flex items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-sm animate-fade-up">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-[linear-gradient(140deg,var(--brand),color-mix(in_srgb,var(--brand)_55%,#7c3aed))] text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_10px_24px_-10px_color-mix(in_srgb,var(--brand)_70%,transparent)] lg:hidden">
            {ticket ? <Smartphone className="size-6" /> : <Warehouse className="size-6" />}
          </div>
          <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-fg">{ticket ? t('Two-step sign-in') : 'Warehouse IMS'}</h1>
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
            className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-card"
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
          <form onSubmit={submitPassword} className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-card">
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
    </div>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import { Link, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Download, LogOut } from 'lucide-react';
import { api } from '../../lib/api';
import { money, onDay } from '../../lib/format';
import { useMe } from '../data';
import { useT, useTitle } from '../i18n';
import { Btn, ErrorNote, Field, Loading, btnClass, inputClass } from '../kit';

function useSubmit(fn: () => Promise<unknown>, after?: () => void) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { run, error, busy };
}

function SignIn() {
  const { t } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [f, setF] = useState({ email: '', password: '', fullName: '' });
  const [sent, setSent] = useState(false);
  const done = () => {
    void qc.invalidateQueries();
    const next = params.get('next');
    if (next?.startsWith('/') && !next.startsWith('//')) navigate(next);
  };
  const login = useSubmit(() => api.post('/api/v1/store/account/login', { email: f.email, password: f.password }), done);
  const register = useSubmit(() => api.post('/api/v1/store/account/register', { email: f.email, password: f.password, fullName: f.fullName }), done);
  const forgot = useSubmit(() => api.post('/api/v1/store/account/request-reset', { email: f.email }), () => setSent(true));
  const s = mode === 'login' ? login : mode === 'register' ? register : forgot;
  const title = mode === 'login' ? t('Σύνδεση') : mode === 'register' ? t('Νέος λογαριασμός') : t('Ξεχάσατε τον κωδικό;');
  return (
    <div className="mx-auto grid max-w-[1100px] items-start gap-12 px-4 pt-12 sm:px-6 lg:grid-cols-2 lg:pt-20">
      <div className="hidden lg:block">
        <p className="text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Ο λογαριασμός μου')}</p>
        <p className="mt-5 font-display text-[64px] leading-[0.95] font-light tracking-[-0.03em]">
          {t('Καλώς')} <em className="font-normal italic">{t('ήρθατε')}</em>
        </p>
        <ul className="mt-8 space-y-3 text-[15px] text-fg-2">
          <li>✦ {t('Οι παραγγελίες σας σε ένα σημείο')}</li>
          <li>✦ {t('Πιο γρήγορη ολοκλήρωση αγοράς')}</li>
          <li>✦ {t('Τα δεδομένα σας, στον έλεγχό σας')}</li>
        </ul>
      </div>
      <div className="rounded-3xl border border-line bg-surface p-6 sm:p-10">
        {mode !== 'forgot' && (
          <div className="mb-8 grid grid-cols-2 rounded-full bg-surface-2 p-1 text-sm font-medium" role="tablist">
            {(['login', 'register'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => {
                  setMode(m);
                  setSent(false);
                }}
                className={clsx('h-10 rounded-full transition-all', mode === m ? 'bg-bg text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}
              >
                {m === 'login' ? t('Έχω λογαριασμό') : t('Είμαι νέος πελάτης')}
              </button>
            ))}
          </div>
        )}
        <h1 className="mb-6 font-display text-4xl tracking-[-0.02em]">{title}</h1>
        {sent ? (
          <p className="text-fg-2">{t('Αν υπάρχει λογαριασμός με αυτό το e-mail, θα λάβετε σύνδεσμο για νέο κωδικό.')}</p>
        ) : (
          <form onSubmit={s.run} className="space-y-4">
            {mode === 'register' && (
              <Field label={t('Ονοματεπώνυμο')}>
                <input className={inputClass} required autoComplete="name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} />
              </Field>
            )}
            <Field label="E-mail">
              <input className={inputClass} type="email" required autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            </Field>
            {mode !== 'forgot' && (
              <Field label={t('Κωδικός')} hint={mode === 'register' ? t('Τουλάχιστον 10 χαρακτήρες, γράμματα και αριθμοί') : undefined}>
                <input className={inputClass} type="password" required autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
              </Field>
            )}
            <ErrorNote error={s.error} />
            <Btn type="submit" look="ink" size="lg" className="w-full" loading={s.busy}>
              {mode === 'login' ? t('Σύνδεση') : mode === 'register' ? t('Δημιουργία λογαριασμού') : t('Αποστολή συνδέσμου')}
            </Btn>
          </form>
        )}
        <div className="mt-6 text-sm">
          {mode === 'login' && (
            <button type="button" className="text-fg-2 underline-offset-4 hover:text-fg hover:underline" onClick={() => setMode('forgot')}>
              {t('Ξέχασα τον κωδικό')}
            </button>
          )}
          {mode === 'forgot' && (
            <button
              type="button"
              className="text-fg-2 underline-offset-4 hover:text-fg hover:underline"
              onClick={() => {
                setMode('login');
                setSent(false);
              }}
            >
              ← {t('Πίσω στη σύνδεση')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function TokenPage({ kind }: { kind: 'verify' | 'reset' }) {
  const { t } = useT();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [ok, setOk] = useState(false);
  const s = useSubmit(() => (kind === 'verify' ? api.post('/api/v1/store/account/verify-email', { token }) : api.post('/api/v1/store/account/reset', { token, password })), () => setOk(true));
  useEffect(() => {
    if (kind === 'verify' && token) void s.run({ preventDefault() {} } as FormEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const box = 'mx-auto max-w-md px-4 pt-20 text-center';
  if (ok)
    return (
      <div className={box}>
        <p className="font-display text-3xl">{kind === 'verify' ? t('Το e-mail σας επιβεβαιώθηκε.') : t('Ο κωδικός άλλαξε.')}</p>
        <Link to="/account" className={btnClass('ink', 'lg', 'mt-8')}>
          {t('Σύνδεση')}
        </Link>
      </div>
    );
  if (kind === 'verify') return <div className={box}>{s.busy ? <Loading /> : <ErrorNote error={s.error} />}</div>;
  return (
    <form onSubmit={s.run} className="mx-auto max-w-md space-y-5 px-4 pt-20">
      <h1 className="font-display text-4xl tracking-[-0.02em]">{t('Νέος κωδικός')}</h1>
      <Field label={t('Νέος κωδικός')} hint={t('Τουλάχιστον 10 χαρακτήρες, γράμματα και αριθμοί')}>
        <input className={inputClass} type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <ErrorNote error={s.error} />
      <Btn type="submit" look="ink" size="lg" className="w-full" loading={s.busy}>
        {t('Αποθήκευση')}
      </Btn>
    </form>
  );
}

/** GDPR: download everything about the account, or delete it (the password confirms). */
function MyData({ onDeleted }: { onDeleted: () => void }) {
  const { t } = useT();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const remove = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/v1/store/account/delete', { password });
      onDeleted();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mt-14 rounded-3xl border border-line p-6 sm:p-8">
      <h2 className="font-display text-2xl tracking-[-0.01em]">{t('Τα δεδομένα μου')}</h2>
      <p className="mt-2 text-[14.5px] text-fg-2">{t('Κατεβάστε όσα στοιχεία κρατάμε για εσάς (λογαριασμός, διευθύνσεις, παραγγελίες, μηνύματα) σε αρχείο.')}</p>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <a href="/api/v1/store/account/export" download className={btnClass('outline', 'md')}>
          <Download className="size-4" aria-hidden /> {t('Λήψη των δεδομένων μου')}
        </a>
        {!asking && (
          <button type="button" onClick={() => setAsking(true)} className="h-11 px-2 text-sm text-bad underline-offset-4 hover:underline">
            {t('Διαγραφή λογαριασμού')}
          </button>
        )}
      </div>
      {asking && (
        <form onSubmit={remove} className="mt-6 max-w-md animate-fade-up space-y-4 rounded-2xl border border-bad/25 bg-bad-soft/50 p-5">
          <p className="text-sm leading-relaxed">{t('Ο λογαριασμός και οι αποθηκευμένες διευθύνσεις θα διαγραφούν οριστικά. Οι παραγγελίες σας φυλάσσονται όσο ορίζει ο νόμος για τα λογιστικά βιβλία, χωρίς σύνδεση με λογαριασμό.')}</p>
          <Field label={t('Ο κωδικός σας (για επιβεβαίωση)')}>
            <input className={inputClass} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <ErrorNote error={error} />
          <div className="flex flex-wrap gap-2">
            <Btn type="submit" look="ink" className="!bg-bad !text-white" loading={busy}>
              {t('Οριστική διαγραφή')}
            </Btn>
            <Btn look="ghost" onClick={() => (setAsking(false), setPassword(''), setError(null))}>
              {t('Άκυρο')}
            </Btn>
          </div>
        </form>
      )}
    </section>
  );
}

const STATUS: Record<string, string> = {
  PENDING: 'Αναμένεται πληρωμή',
  AWAITING_PAYMENT: 'Αναμένεται κατάθεση',
  CONFIRMED: 'Επιβεβαιώθηκε',
  PROCESSING: 'Ετοιμάζεται',
  SHIPPED: 'Απεστάλη',
  DELIVERED: 'Παραδόθηκε',
  CANCELLED: 'Ακυρώθηκε',
  RETURNED: 'Επιστράφηκε',
  REFUNDED: 'Επιστροφή χρημάτων',
};

function Overview() {
  const { t } = useT();
  const me = useMe();
  const qc = useQueryClient();
  const orders = useQuery({
    queryKey: ['my-orders'],
    queryFn: () => api.get<{ number: string; status: string; grand_total: string; created_at: string }[]>('/api/v1/store/account/orders'),
    enabled: !!me.data,
  });
  if (me.isLoading) return <Loading />;
  if (!me.data) return <SignIn />;
  const logout = async () => {
    await api.post('/api/v1/store/account/logout');
    void qc.invalidateQueries();
  };
  return (
    <div className="mx-auto max-w-3xl px-4 pt-12 sm:px-6 lg:pt-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold tracking-[0.22em] text-muted uppercase">{t('Ο λογαριασμός μου')}</p>
          <h1 className="mt-3 font-display text-[clamp(36px,5vw,60px)] leading-none font-light tracking-[-0.03em]">{t('Γεια σας, {name}', { name: me.data.full_name.split(' ')[0] })}</h1>
          <p className="mt-2 text-sm text-fg-2">{me.data.email}</p>
        </div>
        <Btn look="outline" size="sm" icon={<LogOut className="size-4" />} onClick={logout}>
          {t('Αποσύνδεση')}
        </Btn>
      </div>
      <h2 className="mt-14 mb-4 font-display text-2xl tracking-[-0.01em]">{t('Οι παραγγελίες μου')}</h2>
      {!orders.data?.length ? (
        <div className="rounded-3xl border border-dashed border-line-strong px-6 py-12 text-center text-fg-2">
          {t('Καμία παραγγελία ακόμα.')}{' '}
          <Link to="/shop" className="font-medium text-fg underline underline-offset-4">
            {t('Ξεκινήστε τις αγορές')}
          </Link>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-surface">
          {orders.data.map((o) => (
            <li key={o.number}>
              <Link to={`/order/${o.number}`} className="group flex items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-surface-2/60">
                <span>
                  <span className="block font-medium">{o.number}</span>
                  <span className="text-[13px] text-muted">{onDay(o.created_at)}</span>
                </span>
                <span className="flex items-center gap-4">
                  <span className="hidden rounded-full bg-surface-2 px-3 py-1 text-xs text-fg-2 sm:inline">{t(STATUS[o.status] ?? o.status)}</span>
                  <span className="font-medium tabular">{money(o.grand_total)}</span>
                  <ArrowUpRight className="size-4 text-muted transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <MyData onDeleted={() => void qc.invalidateQueries()} />
    </div>
  );
}

export function Account() {
  const { t } = useT();
  useTitle(t('Ο λογαριασμός μου'));
  return (
    <Routes>
      <Route index element={<Overview />} />
      <Route path="verify" element={<TokenPage kind="verify" />} />
      <Route path="reset" element={<TokenPage kind="reset" />} />
    </Routes>
  );
}

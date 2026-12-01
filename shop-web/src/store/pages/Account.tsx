import { useEffect, useState, type FormEvent } from 'react';
import { Link, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { money, when } from '../../lib/format';
import { Button, ErrorBox, Field, Input, Spinner } from '../../lib/ui';
import { useMe } from '../data';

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
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [f, setF] = useState({ email: '', password: '', fullName: '' });
  const [sent, setSent] = useState(false);
  const done = () => {
    qc.invalidateQueries();
    const next = params.get('next');
    if (next?.startsWith('/')) navigate(next);
  };
  const login = useSubmit(() => api.post('/api/v1/store/account/login', { email: f.email, password: f.password }), done);
  const register = useSubmit(() => api.post('/api/v1/store/account/register', { email: f.email, password: f.password, fullName: f.fullName }), done);
  const forgot = useSubmit(() => api.post('/api/v1/store/account/request-reset', { email: f.email }), () => setSent(true));
  const s = mode === 'login' ? login : mode === 'register' ? register : forgot;
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 font-display text-3xl">{mode === 'login' ? 'Σύνδεση' : mode === 'register' ? 'Νέος λογαριασμός' : 'Ξεχάσατε τον κωδικό;'}</h1>
      {sent ? <p className="text-fg-2">Αν υπάρχει λογαριασμός με αυτό το e-mail, θα λάβετε σύνδεσμο για νέο κωδικό.</p> : (
        <form onSubmit={s.run} className="space-y-4">
          {mode === 'register' && <Field label="Ονοματεπώνυμο"><Input required autoComplete="name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>}
          <Field label="E-mail"><Input type="email" required autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          {mode !== 'forgot' && (
            <Field label="Κωδικός" hint={mode === 'register' ? 'Τουλάχιστον 10 χαρακτήρες, γράμματα και αριθμοί' : undefined}>
              <Input type="password" required autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
            </Field>
          )}
          <ErrorBox error={s.error} />
          <Button type="submit" variant="primary" className="w-full" loading={s.busy}>{mode === 'login' ? 'Σύνδεση' : mode === 'register' ? 'Δημιουργία λογαριασμού' : 'Αποστολή συνδέσμου'}</Button>
        </form>
      )}
      <div className="mt-6 space-y-1 text-sm">
        {mode !== 'login' && <button className="block text-accent hover:underline" onClick={() => { setMode('login'); setSent(false); }}>Έχω λογαριασμό</button>}
        {mode !== 'register' && <button className="block text-accent hover:underline" onClick={() => setMode('register')}>Δημιουργία λογαριασμού</button>}
        {mode === 'login' && <button className="block text-fg-2 hover:underline" onClick={() => setMode('forgot')}>Ξέχασα τον κωδικό</button>}
      </div>
    </div>
  );
}

function TokenPage({ kind }: { kind: 'verify' | 'reset' }) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [ok, setOk] = useState(false);
  const s = useSubmit(() => (kind === 'verify' ? api.post('/api/v1/store/account/verify-email', { token }) : api.post('/api/v1/store/account/reset', { token, password })), () => setOk(true));
  useEffect(() => {
    if (kind === 'verify' && token) void s.run({ preventDefault() {} } as FormEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (ok) return <div className="mx-auto max-w-sm"><p>{kind === 'verify' ? 'Το e-mail σας επιβεβαιώθηκε.' : 'Ο κωδικός άλλαξε.'}</p><Link to="/account" className="mt-4 inline-block text-accent hover:underline">Σύνδεση</Link></div>;
  if (kind === 'verify') return <div className="mx-auto max-w-sm">{s.busy ? <Spinner /> : <ErrorBox error={s.error} />}</div>;
  return (
    <form onSubmit={s.run} className="mx-auto max-w-sm space-y-4">
      <h1 className="font-display text-3xl">Νέος κωδικός</h1>
      <Field label="Νέος κωδικός" hint="Τουλάχιστον 10 χαρακτήρες, γράμματα και αριθμοί"><Input type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <ErrorBox error={s.error} />
      <Button type="submit" variant="primary" className="w-full" loading={s.busy}>Αποθήκευση</Button>
    </form>
  );
}

/** GDPR: download everything about the account, or delete it (the password confirms). */
function MyData({ onDeleted }: { onDeleted: () => void }) {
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
    <section className="mt-12 border-t border-line pt-6">
      <h2 className="mb-2 font-medium">Τα δεδομένα μου</h2>
      <p className="text-sm text-fg-2">Κατεβάστε όσα στοιχεία κρατάμε για εσάς (λογαριασμός, διευθύνσεις, παραγγελίες, μηνύματα) σε αρχείο.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a href="/api/v1/store/account/export" download className="inline-flex h-10 items-center rounded-md border border-line-strong px-4 text-sm font-medium hover:bg-surface-2">
          Λήψη των δεδομένων μου
        </a>
        {!asking && (
          <button type="button" onClick={() => setAsking(true)} className="h-10 px-2 text-sm text-bad hover:underline">
            Διαγραφή λογαριασμού
          </button>
        )}
      </div>
      {asking && (
        <form onSubmit={remove} className="mt-4 max-w-md space-y-3 rounded-lg border border-bad/30 bg-bad-soft/40 p-4">
          <p className="text-sm">
            Ο λογαριασμός και οι αποθηκευμένες διευθύνσεις θα διαγραφούν οριστικά. Οι παραγγελίες σας φυλάσσονται όσο ορίζει ο νόμος για τα λογιστικά βιβλία, χωρίς
            σύνδεση με λογαριασμό.
          </p>
          <Field label="Ο κωδικός σας (για επιβεβαίωση)">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <ErrorBox error={error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" loading={busy}>
              Οριστική διαγραφή
            </Button>
            <Button onClick={() => (setAsking(false), setPassword(''), setError(null))}>Άκυρο</Button>
          </div>
        </form>
      )}
    </section>
  );
}

function Overview() {
  const me = useMe();
  const qc = useQueryClient();
  const orders = useQuery({ queryKey: ['my-orders'], queryFn: () => api.get<{ number: string; status: string; grand_total: string; created_at: string }[]>('/api/v1/store/account/orders'), enabled: !!me.data });
  if (me.isLoading) return <Spinner />;
  if (!me.data) return <SignIn />;
  const logout = async () => {
    await api.post('/api/v1/store/account/logout');
    qc.invalidateQueries();
  };
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="font-display text-3xl">Γεια σας, {me.data.full_name}</h1><p className="text-sm text-fg-2">{me.data.email}</p></div>
        <Button onClick={logout}>Αποσύνδεση</Button>
      </div>
      <h2 className="mb-3 font-medium">Οι παραγγελίες μου</h2>
      {!orders.data?.length ? <p className="text-sm text-fg-2">Καμία παραγγελία ακόμα.</p> : (
        <ul className="divide-y divide-line border-y border-line text-sm">
          {orders.data.map((o) => (
            <li key={o.number}><Link to={`/order/${o.number}`} className="flex justify-between gap-3 py-3 hover:bg-surface-2/60"><span>{o.number} · {when(o.created_at)}</span><span className="tabular">{money(o.grand_total)}</span></Link></li>
          ))}
        </ul>
      )}
      <MyData onDeleted={() => qc.invalidateQueries()} />
    </div>
  );
}

export function Account() {
  useEffect(() => { document.title = 'Ο λογαριασμός μου'; }, []);
  return (
    <Routes>
      <Route index element={<Overview />} />
      <Route path="verify" element={<TokenPage kind="verify" />} />
      <Route path="reset" element={<TokenPage kind="reset" />} />
    </Routes>
  );
}

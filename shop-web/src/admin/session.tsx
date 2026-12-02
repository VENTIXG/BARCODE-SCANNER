import { createContext, useContext, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { Button, ErrorBox, Field, Input, Spinner } from '../lib/ui';
import { TwoFactorRequired } from './TwoFactor';

export interface Me {
  id: number;
  email: string;
  role: string;
  mustChangePassword: boolean;
  permissions: string[];
  twoFactor: boolean;
  twoFactorRequired: boolean;
  recoveryCodesLeft: number | null;
}

const Ctx = createContext<Me | null>(null);
export const useMe = () => useContext(Ctx)!;
export const useCan = () => {
  const me = useMe();
  return (p: string) => me.permissions.includes(p);
};

export function SessionGate({ children }: { children: ReactNode }) {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/api/admin/auth/me'), retry: false });
  if (me.isLoading) return <Spinner />;
  if (me.error instanceof ApiError && me.error.status === 401) return <Login />;
  if (me.error) return <div className="p-6"><ErrorBox error={me.error} /></div>;
  if (me.data!.mustChangePassword) return <ChangePassword forced />;
  if (me.data!.twoFactorRequired && !me.data!.twoFactor) return <TwoFactorRequired me={me.data!} />;
  return <Ctx.Provider value={me.data!}>{children}</Ctx.Provider>;
}

/** The sign-in screens: the shop's name on one side, the form on the other. */
function Frame({ title, children }: { title: string; children: ReactNode }) {
  const look = useQuery({ queryKey: ['store-look'], queryFn: () => api.get<{ storeName: string }>('/api/v1/store/settings'), staleTime: 60_000, retry: false });
  const name = look.data?.storeName ?? 'E-shop';
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#141210] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute -top-40 -left-40 size-[620px] rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--brand)_55%,transparent),transparent)] opacity-70 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -right-32 -bottom-48 size-[520px] rounded-full bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--brand)_35%,transparent),transparent)] opacity-60 blur-3xl" aria-hidden />
        <p className="relative text-[11px] font-semibold tracking-[0.28em] text-white/60 uppercase">{name}</p>
        <div className="relative">
          <p className="font-display text-[72px] leading-[0.95] font-light tracking-[-0.03em]">
            Η διαχείριση
            <br />
            του <em className="font-normal italic">καταστήματος</em>
          </p>
          <p className="mt-6 max-w-sm text-[15px] leading-relaxed text-white/65">Παραγγελίες, προϊόντα από την αποθήκη, πελάτες και η εμφάνιση του site, σε ένα σημείο.</p>
        </div>
        <p className="relative text-xs text-white/40">Η σύνδεση είναι κρυπτογραφημένη · μόνο για το προσωπικό</p>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm animate-fade-up">
          <p className="mb-8 text-[11px] font-semibold tracking-[0.24em] text-muted uppercase lg:hidden">{name}</p>
          <h1 className="mb-7 font-display text-[34px] leading-[1.05] font-light tracking-[-0.025em]">{title}</h1>
          {children}
        </div>
      </section>
    </main>
  );
}

function Login() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (ticket) {
        await api.post('/api/admin/auth/login/verify', { ticket, code: code.trim() });
        await qc.invalidateQueries();
      } else {
        const r = await api.post<{ secondStep?: boolean; ticket?: string }>('/api/admin/auth/login', { email, password });
        if (r.secondStep && r.ticket) setTicket(r.ticket);
        else await qc.invalidateQueries();
      }
    } catch (err) {
      // The ticket lasts 5 minutes: after that, the password again.
      if (err instanceof ApiError && err.code === 'TICKET_EXPIRED') {
        setTicket(null);
        setCode('');
      }
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (ticket)
    return (
      <Frame title="Κωδικός επαλήθευσης">
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-fg-2">
            {recovery ? 'Γράψτε έναν από τους κωδικούς ανάκτησης που φυλάξατε.' : 'Γράψτε τον 6ψήφιο κωδικό από την εφαρμογή επαλήθευσης του κινητού σας.'}
          </p>
          <Field label={recovery ? 'Κωδικός ανάκτησης' : 'Κωδικός 6 ψηφίων'}>
            <Input
              id="login-code"
              inputMode={recovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
              autoFocus
            />
          </Field>
          <ErrorBox error={error} />
          <Button type="submit" variant="primary" className="w-full" loading={busy}>
            Σύνδεση
          </Button>
          <button type="button" className="text-sm text-accent hover:underline" onClick={() => { setRecovery(!recovery); setCode(''); }}>
            {recovery ? 'Με κωδικό από την εφαρμογή' : 'Χάσατε το κινητό; Με κωδικό ανάκτησης'}
          </button>
        </form>
      </Frame>
    );
  return (
    <Frame title="Σύνδεση στη διαχείριση">
      <form onSubmit={submit} className="space-y-4">
        <Field label="E-mail">
          <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Κωδικός">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" className="w-full" loading={busy}>
          Σύνδεση
        </Button>
      </form>
    </Frame>
  );
}

export function ChangePassword({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setError(new Error('Οι δύο νέοι κωδικοί διαφέρουν'));
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/admin/auth/change-password', { currentPassword: current, newPassword: next });
      await qc.invalidateQueries({ queryKey: ['me'] });
      onDone?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const form = (
    <form onSubmit={submit} className="space-y-4">
      {forced && <p className="text-sm text-fg-2">Ο κωδικός σας είναι προσωρινός. Επιλέξτε δικό σας για να συνεχίσετε.</p>}
      <Field label="Τρέχων κωδικός">
        <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </Field>
      <Field label="Νέος κωδικός" hint="Τουλάχιστον 10 χαρακτήρες, γράμματα και αριθμοί">
        <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
      </Field>
      <Field label="Νέος κωδικός ξανά">
        <Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
      </Field>
      <ErrorBox error={error} />
      <Button type="submit" variant="primary" className="w-full" loading={busy}>
        Αλλαγή κωδικού
      </Button>
    </form>
  );
  return forced ? <Frame title="Νέος κωδικός">{form}</Frame> : form;
}

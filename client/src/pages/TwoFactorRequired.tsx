import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { TwoFactorSetup } from '../components/TwoFactor';

/**
 * The settings require two-step sign-in for this user's role and it is not set up yet: the
 * server allows nothing else until it is (it takes a minute, once).
 */
export function TwoFactorRequired() {
  const t = useT();
  const { user, logout } = useAuth();
  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex size-12 items-center justify-center rounded-xl bg-brand-soft text-brand-fg">
            <ShieldCheck className="size-6" />
          </div>
          <h1 className="text-xl font-semibold text-fg">{t('Set up two-step sign-in')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('{user}, the administrator requires it for your account. It takes a minute, once.', { user: user?.username ?? '' })}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-6 shadow-sm">
          <TwoFactorSetup />
        </div>
        <button type="button" onClick={() => void logout()} className="mt-4 w-full text-center text-sm text-muted underline hover:text-fg">
          {t('Sign out')}
        </button>
      </div>
    </div>
  );
}

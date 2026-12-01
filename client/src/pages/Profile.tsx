import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { ChangePasswordForm } from '../components/ChangePasswordForm';
import { TwoFactorPanel } from '../components/TwoFactor';
import { Card, CardHeader, PageHeader } from '../components/ui';

export default function Profile() {
  const t = useT();
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <PageHeader title={t('My account')} subtitle={`${user?.fullName} · ${user?.username}`} />
      <Card>
        <CardHeader title={t('Two-step sign-in')} subtitle={t('A code from your phone after the password')} />
        <TwoFactorPanel />
      </Card>
      <Card>
        <CardHeader title={t('Change password')} />
        <ChangePasswordForm />
      </Card>
    </div>
  );
}

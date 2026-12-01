import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { errMsg } from '../lib/queries';
import { Button, Card, CardHeader, Field, Select } from './ui';

type Level = 'none' | 'admins' | 'managers';

/** Settings → Security: who must sign in with a code from an authenticator app too. */
export function SecurityCard({ level }: { level: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { user, refresh } = useAuth();
  const [value, setValue] = useState<Level>(level as Level);
  useEffect(() => setValue(level as Level), [level]);
  const save = useMutation({
    mutationFn: () => api.put('/settings', { two_factor_required: value }),
    onSuccess: () => (toast.success(t('Settings saved')), void refresh(), void qc.invalidateQueries({ queryKey: ['settings'] })),
    onError: (e) => toast.error(errMsg(e)),
  });
  const ownFirst = !user?.twoFactor && value !== 'none';
  return (
    <Card>
      <CardHeader title={t('Security')} subtitle={t('Two-step sign-in: after the password, a code from an app on the phone')} />
      <div className="space-y-4 p-4">
        <Field
          label={t('Required for')}
          hint={t('Whoever it is required for sets it up at their next sign-in, before anything else. Warehouse staff on shared scanners are never required to.')}
        >
          <Select value={value} onChange={(e) => setValue(e.target.value as Level)}>
            <option value="none">{t('Nobody: each user chooses')}</option>
            <option value="admins">{t('Administrators')}</option>
            <option value="managers">{t('Administrators and managers')}</option>
          </Select>
        </Field>
        {ownFirst && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-warn/30 bg-warn-soft px-3 py-2.5 text-sm text-warn">
            <ShieldCheck className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{t('Turn on two-step sign-in for your own account first.')}</span>
            <Link to="/profile" className="font-medium underline">
              {t('My account')}
            </Link>
          </div>
        )}
        <div className="flex justify-end">
          <Button variant="primary" disabled={value === level || ownFirst} loading={save.isPending} onClick={() => save.mutate()}>
            {t('Save')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

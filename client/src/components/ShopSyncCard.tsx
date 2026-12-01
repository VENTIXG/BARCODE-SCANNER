import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlugZap, RefreshCw, Send, Store, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api';
import { fmtDateTime, fmtRelative } from '../lib/format';
import { useT } from '../lib/i18n';
import { errMsg } from '../lib/queries';
import { Badge, Button, Card, CardHeader, ConfirmDialog, ErrorBox, Field, Input } from './ui';

interface Status {
  configured: boolean;
  source: 'environment' | 'settings' | null;
  url: string | null;
  keyId: string | null;
  running: boolean;
  pending: number;
  failing: number;
  oldestPendingAt: string | null;
  snapshotRequested: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  failures: { product_id: number; sku: string; attempts: number; next_attempt_at: string | null; last_error: string | null }[];
}

/** Admin-only: the connection to the e-shop (address, key, secret), its state and actions. */
export function ShopSyncCard() {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['shop-sync'],
    queryFn: () => api.get<{ data: Status }>('/shop-sync').then((r) => r.data),
    refetchInterval: 15_000,
  });
  const [form, setForm] = useState({ url: '', keyId: '', secret: '' });
  const [checked, setChecked] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const s = status.data;
  useEffect(() => {
    if (s?.configured && s.source === 'settings') setForm((f) => ({ ...f, url: f.url || s.url || '', keyId: f.keyId || s.keyId || '' }));
  }, [s?.configured, s?.source, s?.url, s?.keyId]);

  const body = () => ({ url: form.url.trim(), keyId: form.keyId.trim(), secret: form.secret.trim() || null });
  const done = (data: Status) => {
    qc.setQueryData(['shop-sync'], data);
    setForm((f) => ({ ...f, secret: '' }));
  };
  const test = useMutation({
    mutationFn: () => api.post<{ data: { products: number } }>('/shop-sync/test', body()),
    onSuccess: (r) => setChecked(t('Connected: the e-shop has {n} products from the warehouse', { n: r.data.products })),
    onError: () => setChecked(null),
  });
  const connect = useMutation({
    mutationFn: () => api.put<{ data: Status }>('/shop-sync/connection', body()),
    onSuccess: (r) => {
      done(r.data);
      setChecked(null);
      toast.success(t('The e-shop is connected. Products are being sent.'));
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api.del<{ data: Status }>('/shop-sync/connection'),
    onSuccess: (r) => {
      done(r.data);
      setConfirmOff(false);
      setForm({ url: '', keyId: '', secret: '' });
      toast.success(t('The e-shop is disconnected'));
    },
  });
  const action = useMutation({
    mutationFn: (path: 'sync' | 'retry' | 'full-sync') => api.post<{ data: { status: Status; round: { error?: string } | null } }>(`/shop-sync/${path}`),
    onSuccess: (r) => {
      qc.setQueryData(['shop-sync'], r.data.status);
      if (r.data.round?.error) toast.error(t('The e-shop did not answer: changes stay queued and are retried'));
      else toast.success(t('Sent'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const fromEnv = s?.source === 'environment';
  const healthy = s?.configured && !s.failing && !s.lastError;
  const busy = test.isPending || connect.isPending;
  const canSubmit = form.url.trim() && form.keyId.trim() && (form.secret.trim() || (s?.configured && s.source === 'settings'));

  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Store className="size-4" /> {t('E-shop')}
            {s?.configured ? (
              healthy ? <Badge tone="ok">{t('Connected')}</Badge> : <Badge tone="warn">{t('Connected, with errors')}</Badge>
            ) : (
              s && <Badge>{t('Not connected')}</Badge>
            )}
          </span>
        }
        subtitle={t('New products, stock and prices are sent to the e-shop automatically, within about a second.')}
      />
      <div className="space-y-5 p-4">
        {status.error && <ErrorBox error={errMsg(status.error)} />}
        {fromEnv ? (
          <p className="text-sm text-fg-2">
            {t('Set by the server environment')}: <span className="font-mono">{s?.url}</span> · {t('key')} <span className="font-mono">{s?.keyId}</span>
          </p>
        ) : (
          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              connect.mutate();
            }}
          >
            <p className="text-sm text-fg-2 sm:col-span-2">
              {t('Create a key in the e-shop admin (Warehouse sync → New key) and copy its three values here.')}
            </p>
            <Field label={t('E-shop address')} className="sm:col-span-2">
              <Input id="shop-url" type="url" placeholder="https://shop.example.gr" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} autoComplete="off" />
            </Field>
            <Field label={t('Key id')}>
              <Input id="shop-key" placeholder="wh-…" value={form.keyId} onChange={(e) => setForm({ ...form, keyId: e.target.value })} autoComplete="off" className="font-mono" />
            </Field>
            <Field label={t('Secret')} hint={s?.configured ? t('Saved. Leave empty to keep it.') : undefined}>
              <Input id="shop-secret" type="password" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} autoComplete="new-password" className="font-mono" />
            </Field>
            {(test.error || connect.error) && (
              <div className="sm:col-span-2">
                <ErrorBox error={errMsg(test.error ?? connect.error)} />
              </div>
            )}
            {checked && <p className="text-sm text-ok sm:col-span-2">{checked}</p>}
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="button" icon={<PlugZap className="size-4" />} loading={test.isPending} disabled={!canSubmit || busy} onClick={() => test.mutate()}>
                {t('Check connection')}
              </Button>
              <Button type="submit" variant="primary" loading={connect.isPending} disabled={!canSubmit || busy}>
                {s?.configured ? t('Save') : t('Connect')}
              </Button>
              {s?.configured && (
                <Button type="button" variant="ghost" icon={<Unplug className="size-4" />} onClick={() => setConfirmOff(true)}>
                  {t('Disconnect')}
                </Button>
              )}
            </div>
          </form>
        )}

        {s?.configured && (
          <div className="space-y-3 border-t border-line pt-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-fg-2">{t('Waiting to be sent')}</dt>
                <dd className="text-lg font-semibold tabular-nums">{s.pending}</dd>
              </div>
              <div>
                <dt className="text-xs text-fg-2">{t('Failing')}</dt>
                <dd className={`text-lg font-semibold tabular-nums ${s.failing ? 'text-bad' : ''}`}>{s.failing}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-fg-2">{t('Last delivery')}</dt>
                <dd title={fmtDateTime(s.lastSuccessAt)}>{s.lastSuccessAt ? fmtRelative(s.lastSuccessAt) : '—'}</dd>
              </div>
            </dl>
            {s.lastError && <p className="text-sm break-words text-bad">{s.lastError}</p>}
            {s.failures.length > 0 && (
              <ul className="space-y-1 text-xs text-fg-2">
                {s.failures.slice(0, 5).map((f) => (
                  <li key={f.product_id}>
                    <span className="font-medium text-fg">{f.sku}</span> · {t('{n} attempts', { n: f.attempts })} · {f.last_error}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={<Send className="size-4" />} loading={action.isPending && action.variables === 'sync'} onClick={() => action.mutate('sync')}>
                {t('Send now')}
              </Button>
              {s.failing > 0 && (
                <Button size="sm" loading={action.isPending && action.variables === 'retry'} onClick={() => action.mutate('retry')}>
                  {t('Retry failed')}
                </Button>
              )}
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} loading={action.isPending && action.variables === 'full-sync'} onClick={() => action.mutate('full-sync')}>
                {t('Send everything again')}
              </Button>
            </div>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmOff}
        title={t('Disconnect the e-shop?')}
        message={t('Changes stop being sent. Nothing is deleted in the e-shop; connecting again sends what changed meanwhile.')}
        confirmLabel={t('Disconnect')}
        tone="danger"
        loading={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
        onClose={() => setConfirmOff(false)}
      />
    </Card>
  );
}

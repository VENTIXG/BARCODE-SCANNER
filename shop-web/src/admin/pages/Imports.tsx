import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, FileUp, Pause, Play, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import { qty, when } from '../../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, Select, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

const LABEL: Record<string, string> = {
  sku: 'Κωδικός (SKU)', barcode: 'Barcode', title: 'Τίτλος', shortDescription: 'Σύντομη περιγραφή', description: 'Περιγραφή', brand: 'Μάρκα',
  category: 'Κατηγορία', subcategory: 'Υποκατηγορία', images: 'Φωτογραφίες (URL)', priceOverride: 'Τιμή καταστήματος', discountPrice: 'Τιμή προσφοράς',
  seoTitle: 'SEO τίτλος', seoDescription: 'SEO περιγραφή', publish: 'Δημοσίευση (ναι/όχι)', quantity: 'Ποσότητα (για την αποθήκη)',
  purchasePrice: 'Τιμή αγοράς (για την αποθήκη)', sellingPrice: 'Τιμή πώλησης (για την αποθήκη)',
};
const FIELD_ORDER = Object.keys(LABEL);
const STATUS: Record<string, { label: string; tone: 'ok' | 'neutral' | 'warn' | 'bad' | 'accent' }> = {
  update: { label: 'αλλαγές', tone: 'accent' }, new: { label: 'νέο → αποθήκη', tone: 'warn' }, ambiguous: { label: 'αμφίσημο', tone: 'bad' },
  invalid: { label: 'λάθος', tone: 'bad' }, duplicate: { label: 'διπλό', tone: 'neutral' },
};

interface Parsed { jobId: number; format: string; headers: string[]; mapping: Record<string, string>; itemPath: string | null; itemPaths: { path: string; count: number }[]; total: number; sample: Record<string, string>[]; warnings: string[] }
interface Preview { summary: Record<string, number>; rows: { row: number; sku: string; status: string; title?: string; changes: { field: string; from: string | null; to: string | null }[]; errors: string[]; warnings: string[] }[] }

function MappingEditor({ headers, mapping, onChange }: { headers: string[]; mapping: Record<string, string>; onChange: (m: Record<string, string>) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {FIELD_ORDER.map((f) => (
        <Field key={f} label={LABEL[f]}>
          <Select value={mapping[f] ?? ''} onChange={(e) => { const m = { ...mapping }; if (e.target.value) m[f] = e.target.value; else delete m[f]; onChange(m); }}>
            <option value="">—</option>
            {headers.map((h) => <option key={h} value={h}>{h}</option>)}
          </Select>
        </Field>
      ))}
    </div>
  );
}

function FileImport() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [imagesMode, setImagesMode] = useState<'add' | 'replace' | 'skip'>('add');
  const [error, setError] = useState<unknown>(null);
  const upload = useMutation({
    mutationFn: async ({ f, itemPath }: { f: File; itemPath?: string }) => {
      if (f.size > 25 * 1024 * 1024) throw new Error('Το αρχείο είναι μεγαλύτερο από 25 MB');
      return api.upload<Parsed>(`/api/admin/imports/upload?name=${encodeURIComponent(f.name)}${itemPath ? `&itemPath=${encodeURIComponent(itemPath)}` : ''}`, f);
    },
    onSuccess: (p) => { setParsed(p); setMapping(p.mapping); setPreview(null); setError(null); },
    onError: setError,
  });
  const options = { images: imagesMode };
  const doPreview = useMutation({ mutationFn: () => api.post<Preview>(`/api/admin/imports/${parsed!.jobId}/preview`, { mapping, options }), onSuccess: setPreview, onError: setError });
  const commit = useMutation({
    mutationFn: () => api.post<Record<string, number>>(`/api/admin/imports/${parsed!.jobId}/commit`, { mapping, options }),
    onSuccess: (s) => {
      toast.success(`Ενημερώθηκαν ${s.updated} προϊόντα · ${s.staged} για την αποθήκη · ${s.imagesQueued} φωτογραφίες σε λήψη`);
      setParsed(null); setPreview(null); setFile(null);
      qc.invalidateQueries({ queryKey: ['imports'] });
      qc.invalidateQueries({ queryKey: ['staged'] });
      qc.invalidateQueries({ queryKey: ['products'] });
    },
    onError: setError,
  });
  return (
    <Card title="Εισαγωγή αρχείου (Excel, CSV, XML)">
      <p className="mb-4 text-sm text-fg-2">Ενημερώνει τίτλους, περιγραφές, κατηγορίες, μάρκες, φωτογραφίες, τιμές καταστήματος και δημοσίευση. Το απόθεμα αλλάζει μόνο από την αποθήκη: προϊόντα που δεν έχει η αποθήκη μπαίνουν σε αναμονή, για να τα περάσετε εκεί.</p>
      <input ref={fileRef} type="file" hidden accept=".xlsx,.xls,.csv,.txt,.xml" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); upload.mutate({ f }); } e.target.value = ''; }} />
      <Button variant="primary" icon={<FileUp className="size-4" />} loading={upload.isPending} onClick={() => fileRef.current?.click()}>Επιλογή αρχείου</Button>
      <ErrorBox error={error} />
      {parsed && (
        <div className="mt-5 space-y-5">
          <p className="text-sm">{file?.name} · {parsed.format.toUpperCase()} · <strong>{parsed.total}</strong> γραμμές</p>
          {parsed.warnings.map((w) => <p key={w} className="text-sm text-warn">{w}</p>)}
          {parsed.format === 'xml' && parsed.itemPaths.length > 1 && (
            <Field label="Στοιχείο προϊόντος στο XML">
              <Select value={parsed.itemPath ?? ''} onChange={(e) => file && upload.mutate({ f: file, itemPath: e.target.value })}>
                {parsed.itemPaths.map((p) => <option key={p.path} value={p.path}>{p.path} ({p.count})</option>)}
              </Select>
            </Field>
          )}
          <MappingEditor headers={parsed.headers} mapping={mapping} onChange={(m) => { setMapping(m); setPreview(null); }} />
          <Field label="Φωτογραφίες">
            <Select value={imagesMode} onChange={(e) => { setImagesMode(e.target.value as typeof imagesMode); setPreview(null); }}>
              <option value="add">Προσθήκη νέων</option>
              <option value="replace">Αντικατάσταση όσων ήρθαν από εισαγωγή (οι δικές σας μένουν)</option>
              <option value="skip">Καμία αλλαγή</option>
            </Select>
          </Field>
          <Button onClick={() => doPreview.mutate()} loading={doPreview.isPending} disabled={!mapping.sku && !mapping.barcode}>Προεπισκόπηση</Button>
          {preview && (
            <>
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge tone="accent">{preview.summary.update} με αλλαγές</Badge>
                <Badge>{preview.summary.unchanged} χωρίς αλλαγή</Badge>
                <Badge tone="warn">{preview.summary.new} νέα για την αποθήκη</Badge>
                {!!preview.summary.ambiguous && <Badge tone="bad">{preview.summary.ambiguous} αμφίσημα</Badge>}
                {!!preview.summary.invalid && <Badge tone="bad">{preview.summary.invalid} με λάθη</Badge>}
                {!!preview.summary.duplicate && <Badge>{preview.summary.duplicate} διπλά</Badge>}
                {!!preview.summary.images && <Badge tone="accent">{preview.summary.images} φωτογραφίες</Badge>}
              </div>
              <Table head={<tr><Th>Γραμμή</Th><Th>Προϊόν</Th><Th>Αποτέλεσμα</Th></tr>}>
                {preview.rows.map((r) => (
                  <tr key={r.row}>
                    <Td className="tabular text-fg-2">{r.row}</Td>
                    <Td>{r.sku || '—'}<div className="text-xs text-muted">{r.title}</div></Td>
                    <Td>
                      <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label ?? r.status}</Badge>
                      {r.changes.map((c) => <div key={c.field} className="text-xs"><span className="text-fg-2">{LABEL[c.field] ?? c.field}:</span> {c.from ?? '—'} → <strong>{c.to}</strong></div>)}
                      {r.errors.map((e) => <div key={e} className="text-xs text-bad">{e}</div>)}
                      {r.warnings.map((w) => <div key={w} className="text-xs text-warn">{w}</div>)}
                    </Td>
                  </tr>
                ))}
              </Table>
              <Button variant="primary" loading={commit.isPending} onClick={() => commit.mutate()}>Εφαρμογή</Button>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function Staged() {
  const qc = useQueryClient();
  const staged = useQuery({ queryKey: ['staged'], queryFn: () => api.get<{ id: number; sku: string; barcode: string | null; name: string | null; quantity: string | null; selling_price: string | null; source: string }[]>('/api/admin/staged') });
  const dismiss = useMutation({ mutationFn: (ids: number[]) => api.post('/api/admin/staged/dismiss', { ids }), onSuccess: () => qc.invalidateQueries({ queryKey: ['staged'] }) });
  return (
    <Card title="Νέα προϊόντα για την αποθήκη" actions={!!staged.data?.length && <a href="/api/admin/staged.xlsx"><Button icon={<Download className="size-4" />}>Excel για την αποθήκη</Button></a>}>
      <p className="mb-3 text-sm text-fg-2">Το αρχείο έχει την κλασική μορφή της αποθήκης (SKU, Barcode, Ποσότητα, Τιμή αγοράς, Τιμή πώλησης). Μόλις η αποθήκη τα στείλει, φεύγουν μόνα τους από εδώ.</p>
      {!staged.data?.length ? <Empty title="Τίποτα σε αναμονή" /> : (
        <Table head={<tr><Th>SKU</Th><Th>Barcode</Th><Th>Όνομα</Th><Th className="text-right">Ποσ.</Th><Th>Από</Th><Th /></tr>}>
          {staged.data.map((s) => (
            <tr key={s.id}>
              <Td>{s.sku}</Td><Td>{s.barcode ?? '—'}</Td><Td>{s.name ?? '—'}</Td><Td className="text-right tabular">{qty(s.quantity)}</Td><Td className="text-xs text-fg-2">{s.source}</Td>
              <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => dismiss.mutate([s.id])}>Αγνόηση</Button></Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function History() {
  const jobs = useQuery({ queryKey: ['imports'], queryFn: () => api.get<{ id: number; kind: string; source: string; format: string; status: string; summary: Record<string, number> | null; errors: number; created_at: string; user_email: string | null }[]>('/api/admin/imports') });
  return (
    <Card title="Ιστορικό εισαγωγών">
      {!jobs.data?.length ? <Empty title="Καμία εισαγωγή" /> : (
        <Table head={<tr><Th>Πότε</Th><Th>Πηγή</Th><Th>Αποτέλεσμα</Th><Th /></tr>}>
          {jobs.data.map((j) => (
            <tr key={j.id}>
              <Td className="text-fg-2">{when(j.created_at)}</Td>
              <Td>{j.source}<div className="text-xs text-muted">{j.kind === 'feed' ? 'feed' : j.user_email} · {j.format}</div></Td>
              <Td className="text-sm">{j.status === 'parsed' ? <Badge>δεν εφαρμόστηκε</Badge> : j.summary ? `${j.summary.updated ?? 0} ενημερώθηκαν · ${j.summary.staged ?? 0} για αποθήκη` : j.status}{j.errors > 0 && <> · <Badge tone="bad">{j.errors} λάθη</Badge></>}</Td>
              <Td className="text-right">{j.status === 'done' && <a className="text-sm text-accent hover:underline" href={`/api/admin/imports/${j.id}/issues.csv`}>Αναφορά</a>}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

interface Feed { id: number; name: string; url: string; format: 'xml' | 'csv'; itemPath: string | null; mapping: Record<string, string>; mode: 'incremental' | 'snapshot'; intervalMinutes: number; hasAuth: boolean; authHeader: string | null; enabled: boolean; paused: boolean; lastRunAt: string | null; nextRunAt: string | null; lastStatus: string | null; lastError: string | null; products: number }
const INTERVALS: [number, string][] = [[5, 'Κάθε 5 λεπτά'], [15, 'Κάθε 15 λεπτά'], [30, 'Κάθε 30 λεπτά'], [60, 'Κάθε ώρα'], [360, 'Κάθε 6 ώρες'], [1440, 'Μία φορά τη μέρα']];
const RUN_TONE: Record<string, 'ok' | 'neutral' | 'warn' | 'bad'> = { ok: 'ok', unchanged: 'neutral', held: 'warn', failed: 'bad', running: 'neutral' };

function Feeds() {
  const can = useCan();
  const qc = useQueryClient();
  const feeds = useQuery({ queryKey: ['feeds'], queryFn: () => api.get<Feed[]>('/api/admin/feeds'), refetchInterval: 30_000 });
  const [edit, setEdit] = useState<{ name: string; url: string; format: 'xml' | 'csv'; itemPath: string; mode: 'incremental' | 'snapshot'; intervalMinutes: number; authHeader: string; authValue: string; mapping: Record<string, string>; headers: string[]; itemPaths: { path: string; count: number }[] } | null>(null);
  const [runsOf, setRunsOf] = useState<Feed | null>(null);
  const [error, setError] = useState<unknown>(null);
  const done = () => qc.invalidateQueries({ queryKey: ['feeds'] });
  const err = (e: unknown) => toast.error((e as Error).message);
  const test = useMutation({
    mutationFn: () => api.post<{ headers: string[]; mapping: Record<string, string>; itemPath: string | null; itemPaths: { path: string; count: number }[]; total: number }>('/api/admin/feeds/test', { url: edit!.url, format: edit!.format, itemPath: edit!.itemPath || null, authHeader: edit!.authHeader || null, authValue: edit!.authValue || null }),
    onSuccess: (r) => { setEdit({ ...edit!, headers: r.headers, mapping: Object.keys(edit!.mapping).length ? edit!.mapping : r.mapping, itemPath: r.itemPath ?? '', itemPaths: r.itemPaths }); toast.success(`${r.total} προϊόντα στο feed`); setError(null); },
    onError: setError,
  });
  const save = useMutation({
    mutationFn: () => api.post('/api/admin/feeds', { name: edit!.name, url: edit!.url, format: edit!.format, itemPath: edit!.itemPath || null, mapping: edit!.mapping, mode: edit!.mode, intervalMinutes: edit!.intervalMinutes, authHeader: edit!.authHeader || null, authValue: edit!.authValue || null, enabled: true }),
    onSuccess: () => { setEdit(null); done(); },
    onError: setError,
  });
  const run = useMutation({ mutationFn: (id: number) => api.post<{ status: string; error?: string }>(`/api/admin/feeds/${id}/run`), onSuccess: (r) => { (r.status === 'failed' ? toast.error : toast.success)(r.error ?? `Αποτέλεσμα: ${r.status}`); done(); }, onError: err });
  const patch = useMutation({ mutationFn: ({ id, body }: { id: number; body: unknown }) => api.patch(`/api/admin/feeds/${id}`, body), onSuccess: done, onError: err });
  const runs = useQuery({ queryKey: ['feed-runs', runsOf?.id], queryFn: () => api.get<{ id: number; started_at: string; status: string; items: number | null; updated: number | null; staged: number | null; unpublished: number | null; message: string | null }[]>(`/api/admin/feeds/${runsOf!.id}/runs`), enabled: !!runsOf });
  return (
    <Card title="Αυτόματα feeds (XML / CSV)" actions={can('feeds.manage') && <Button variant="primary" onClick={() => { setError(null); setEdit({ name: '', url: '', format: 'xml', itemPath: '', mode: 'incremental', intervalMinutes: 60, authHeader: '', authValue: '', mapping: {}, headers: [], itemPaths: [] }); }}>Νέο feed</Button>}>
      {!feeds.data?.length ? <Empty title="Κανένα feed">Ένα feed προμηθευτή ενημερώνει αυτόματα περιγραφές, φωτογραφίες και τιμές καταστήματος.</Empty> : (
        <Table head={<tr><Th>Feed</Th><Th>Συχνότητα</Th><Th>Τελευταία εκτέλεση</Th><Th /></tr>}>
          {feeds.data.map((f) => (
            <tr key={f.id}>
              <Td>{f.name} {f.paused && <Badge tone="warn">σε παύση</Badge>}<div className="max-w-xs truncate text-xs text-muted">{f.url}</div><div className="text-xs text-muted">{f.mode === 'snapshot' ? 'πλήρης λίστα' : 'μόνο αλλαγές'} · {f.products} προϊόντα</div></Td>
              <Td className="text-sm">{INTERVALS.find(([m]) => m === f.intervalMinutes)?.[1]}</Td>
              <Td className="text-sm">{when(f.lastRunAt)} {f.lastStatus && <Badge tone={RUN_TONE[f.lastStatus]}>{f.lastStatus}</Badge>}{f.lastError && <div className="max-w-xs text-xs text-bad">{f.lastError}</div>}</Td>
              <Td className="text-right whitespace-nowrap">
                <Button size="sm" variant="ghost" onClick={() => setRunsOf(f)}>Ιστορικό</Button>
                {can('feeds.manage') && (
                  <>
                    <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3" />} loading={run.isPending && run.variables === f.id} onClick={() => run.mutate(f.id)}>Τώρα</Button>
                    <Button size="sm" variant="ghost" icon={f.paused ? <Play className="size-3" /> : <Pause className="size-3" />} onClick={() => patch.mutate({ id: f.id, body: { paused: !f.paused } })}>{f.paused ? 'Συνέχεια' : 'Παύση'}</Button>
                  </>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <Modal wide open={!!edit} title="Νέο feed" onClose={() => setEdit(null)} footer={<><Button onClick={() => test.mutate()} loading={test.isPending} disabled={!edit?.url}>Δοκιμή διεύθυνσης</Button><Button variant="primary" loading={save.isPending} disabled={!edit?.headers.length || !edit?.name} onClick={() => save.mutate()}>Αποθήκευση</Button></>}>
        {edit && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Όνομα"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Προμηθευτής Χ" /></Field>
              <Field label="Διεύθυνση (URL)"><Input value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="https://…/feed.xml" /></Field>
              <Field label="Μορφή"><Select value={edit.format} onChange={(e) => setEdit({ ...edit, format: e.target.value as 'xml' | 'csv' })}><option value="xml">XML</option><option value="csv">CSV</option></Select></Field>
              <Field label="Συχνότητα"><Select value={edit.intervalMinutes} onChange={(e) => setEdit({ ...edit, intervalMinutes: Number(e.target.value) })}>{INTERVALS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</Select></Field>
              <Field label="Το feed είναι" hint="«Πλήρης λίστα»: όσα προϊόντα του feed λείπουν αποσύρονται (ποτέ διαγραφή), μέσα στο όριο ασφαλείας."><Select value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value as 'incremental' | 'snapshot' })}><option value="incremental">Μόνο αλλαγές</option><option value="snapshot">Πλήρης λίστα</option></Select></Field>
              <Field label="Κεφαλίδα πιστοποίησης (προαιρετικά)"><div className="flex gap-2"><Input placeholder="X-Api-Key" value={edit.authHeader} onChange={(e) => setEdit({ ...edit, authHeader: e.target.value })} /><Input type="password" placeholder="τιμή" value={edit.authValue} onChange={(e) => setEdit({ ...edit, authValue: e.target.value })} /></div></Field>
            </div>
            {edit.itemPaths.length > 1 && (
              <Field label="Στοιχείο προϊόντος"><Select value={edit.itemPath} onChange={(e) => setEdit({ ...edit, itemPath: e.target.value, headers: [] })}>{edit.itemPaths.map((p) => <option key={p.path} value={p.path}>{p.path} ({p.count})</option>)}</Select></Field>
            )}
            {edit.headers.length > 0 && <MappingEditor headers={edit.headers} mapping={edit.mapping} onChange={(m) => setEdit({ ...edit, mapping: m })} />}
            <ErrorBox error={error} />
          </div>
        )}
      </Modal>
      <Modal wide open={!!runsOf} title={`Ιστορικό: ${runsOf?.name ?? ''}`} onClose={() => setRunsOf(null)}>
        <Table head={<tr><Th>Πότε</Th><Th>Αποτέλεσμα</Th><Th className="text-right">Προϊόντα</Th><Th className="text-right">Ενημ.</Th><Th className="text-right">Αποθήκη</Th><Th className="text-right">Αποσύρθηκαν</Th></tr>}>
          {runs.data?.map((r) => (
            <tr key={r.id}><Td className="text-fg-2">{when(r.started_at)}</Td><Td><Badge tone={RUN_TONE[r.status]}>{r.status}</Badge>{r.message && <div className="text-xs text-fg-2">{r.message}</div>}</Td><Td className="text-right tabular">{r.items ?? '—'}</Td><Td className="text-right tabular">{r.updated ?? '—'}</Td><Td className="text-right tabular">{r.staged ?? '—'}</Td><Td className="text-right tabular">{r.unpublished ?? '—'}</Td></tr>
          ))}
        </Table>
      </Modal>
    </Card>
  );
}

export function Imports() {
  return (
    <>
      <PageTitle title="Εισαγωγές & feeds" />
      <div className="space-y-6">
        <FileImport />
        <Staged />
        <Feeds />
        <History />
      </div>
    </>
  );
}

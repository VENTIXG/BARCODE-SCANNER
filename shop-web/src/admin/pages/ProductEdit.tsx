import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ExternalLink, ImagePlus, Star, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { money, parseAmount, qty, when } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, Field, Input, Select, Spinner, Table, Td, Textarea, Th } from '../../lib/ui';
import { useCan } from '../session';
import { REVIEW, STATUS, type AdminProduct } from './Products';

interface Detail extends AdminProduct {
  shortDescription: string | null;
  description: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  brandId: number | null;
  categoryId: number | null;
  priceOverride: string | null;
  discountPrice: string | null;
  taxClass: string;
  archivedByWarehouse: boolean;
  warehouse: AdminProduct['warehouse'] & { description: string | null; category: string | null; supplier: string | null; unit: string; sellingPrice: string | null; lastSyncedAt: string | null };
}
interface Img { id: number; sort: number; is_main: boolean; alt: string | null; bytes: number }
interface Named { id: number; name: string; parent_id?: number | null }

export function ProductEdit() {
  const id = Number(useParams().id);
  const can = useCan();
  const qc = useQueryClient();
  const p = useQuery({ queryKey: ['product', id], queryFn: () => api.get<Detail>(`/api/admin/products/${id}`) });
  const images = useQuery({ queryKey: ['product', id, 'images'], queryFn: () => api.get<Img[]>(`/api/admin/products/${id}/images`) });
  const brands = useQuery({ queryKey: ['brands'], queryFn: () => api.get<Named[]>('/api/admin/brands') });
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Named[]>('/api/admin/categories') });
  const taxes = useQuery({ queryKey: ['tax-rates'], queryFn: () => api.get<{ taxClass: string; name: string }[]>('/api/admin/tax-rates') });
  const stock = useQuery({ queryKey: ['product', id, 'stock'], queryFn: () => api.get<{ id: number; type: string; before: string; after: string; source: string; created_at: string }[]>(`/api/admin/products/${id}/stock-history`), enabled: can('inventory.view') });
  const prices = useQuery({ queryKey: ['product', id, 'prices'], queryFn: () => api.get<{ id: number; field: string; old_value: string | null; new_value: string | null; source: string; created_at: string }[]>(`/api/admin/products/${id}/price-history`) });

  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!p.data) return;
    const d = p.data;
    setForm({
      title: d.title ?? '',
      slug: d.slug,
      shortDescription: d.shortDescription ?? '',
      description: d.description ?? '',
      seoTitle: d.seoTitle ?? '',
      seoDescription: d.seoDescription ?? '',
      brandId: d.brandId ? String(d.brandId) : '',
      categoryId: d.categoryId ? String(d.categoryId) : '',
      priceOverride: d.priceOverride?.replace('.', ',') ?? '',
      discountPrice: d.discountPrice?.replace('.', ',') ?? '',
      taxClass: d.taxClass,
    });
  }, [p.data]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['product', id] });

  const save = useMutation({
    mutationFn: () => {
      const amount = (s: string, label: string) => {
        if (!s.trim()) return null;
        const a = parseAmount(s);
        if (!a) throw new Error(`${label}: γράψτε ποσό, π.χ. 19,90`);
        return a;
      };
      const t = (s: string) => (s.trim() ? s.trim() : null);
      return api.patch(`/api/admin/products/${id}`, {
        title: t(form.title),
        slug: form.slug.trim(),
        shortDescription: t(form.shortDescription),
        description: t(form.description),
        seoTitle: t(form.seoTitle),
        seoDescription: t(form.seoDescription),
        brandId: form.brandId ? Number(form.brandId) : null,
        categoryId: form.categoryId ? Number(form.categoryId) : null,
        priceOverride: amount(form.priceOverride, 'Τιμή καταστήματος'),
        discountPrice: amount(form.discountPrice, 'Τιμή προσφοράς'),
        taxClass: form.taxClass,
      });
    },
    onSuccess: () => {
      toast.success('Αποθηκεύτηκε');
      refresh();
      qc.invalidateQueries({ queryKey: ['products'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const action = useMutation({
    mutationFn: (a: string) => api.post(`/api/admin/products/${id}/${a}`),
    onSuccess: () => {
      refresh();
      qc.invalidateQueries({ queryKey: ['products'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: async (files: FileList) => {
      for (const f of Array.from(files)) {
        if (f.size > 8 * 1024 * 1024) throw new Error(`${f.name}: μεγαλύτερο από 8 MB`);
        await api.upload(`/api/admin/products/${id}/images?alt=${encodeURIComponent(p.data?.displayTitle ?? '')}`, f);
      }
    },
    onSuccess: () => refresh(),
    onError: (e) => toast.error((e as Error).message),
  });
  const image = useMutation({
    mutationFn: ({ imageId, op, body }: { imageId: number; op: 'patch' | 'del'; body?: unknown }) =>
      op === 'del' ? api.del(`/api/admin/images/${imageId}`) : api.patch(`/api/admin/images/${imageId}`, body),
    onSuccess: () => refresh(),
    onError: (e) => toast.error((e as Error).message),
  });

  if (p.isLoading) return <Spinner />;
  if (p.error) return <ErrorBox error={p.error} />;
  const d = p.data!;
  const edit = can('products.edit');
  const f = (k: string) => ({ value: form[k] ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value }), disabled: !edit });

  return (
    <>
      <Link to="/products" className="mb-4 inline-flex items-center gap-1 text-sm text-fg-2 hover:text-fg"><ArrowLeft className="size-4" /> Προϊόντα</Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[30px] leading-[1.08] font-light tracking-[-0.02em] sm:text-[36px]">{d.displayTitle}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-2">
            <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
            <span>{d.sku}</span>
            {d.status === 'PUBLISHED' && (
              <a href={`/p/${d.slug}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">Στο κατάστημα <ExternalLink className="size-3" /></a>
            )}
          </div>
          {d.review.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{d.review.map((r) => <Badge key={r} tone="warn">{REVIEW[r] ?? r}</Badge>)}</div>}
        </div>
        <div className="flex flex-wrap gap-2">
          {can('products.publish') && d.status === 'DRAFT' && <Button variant="primary" loading={action.isPending} onClick={() => action.mutate('publish')}>Δημοσίευση</Button>}
          {can('products.publish') && d.status === 'PUBLISHED' && <Button loading={action.isPending} onClick={() => action.mutate('unpublish')}>Απόσυρση</Button>}
          {edit && d.status !== 'ARCHIVED' && <Button variant="ghost" onClick={() => confirm('Αρχειοθέτηση; Το προϊόν φεύγει από το κατάστημα, το ιστορικό μένει.') && action.mutate('archive')}>Αρχειοθέτηση</Button>}
          {edit && d.status === 'ARCHIVED' && d.warehouse.status !== 'DELETED' && <Button onClick={() => action.mutate('restore')}>Επαναφορά</Button>}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card title="Στο κατάστημα" actions={edit && <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Αποθήκευση</Button>}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Τίτλος" hint={`Κενό: «${d.warehouse.name}» από την αποθήκη`} className="sm:col-span-2"><Input {...f('title')} maxLength={300} /></Field>
              <Field label="Διεύθυνση (slug)" hint={`/p/${form.slug}`}><Input {...f('slug')} /></Field>
              <Field label="Μάρκα">
                <Select {...f('brandId')}><option value="">—</option>{brands.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
              </Field>
              <Field label="Κατηγορία">
                <Select {...f('categoryId')}><option value="">—</option>{categories.data?.map((c) => <option key={c.id} value={c.id}>{c.parent_id ? '— ' : ''}{c.name}</option>)}</Select>
              </Field>
              <Field label="ΦΠΑ">
                <Select {...f('taxClass')}>{taxes.data?.map((t) => <option key={t.taxClass} value={t.taxClass}>{t.name}</option>)}</Select>
              </Field>
              <Field label="Σύντομη περιγραφή" className="sm:col-span-2"><Textarea {...f('shortDescription')} maxLength={1000} className="min-h-16" /></Field>
              <Field label="Περιγραφή" hint="Κενό: εμφανίζεται η περιγραφή της αποθήκης" className="sm:col-span-2"><Textarea {...f('description')} className="min-h-40" /></Field>
            </div>
          </Card>
          <Card title="Τιμή">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="text-sm">
                <div className="text-fg-2">Από την αποθήκη</div>
                <div className="mt-1 text-lg font-semibold tabular">{money(d.warehouse.sellingPrice)}</div>
                {d.purchasePrice !== undefined && <div className="text-xs text-muted">Αγορά {money(d.purchasePrice)}</div>}
              </div>
              <Field label="Τιμή καταστήματος" hint="Κενό: η τιμή της αποθήκης"><Input {...f('priceOverride')} inputMode="decimal" placeholder="π.χ. 29,90" /></Field>
              <Field label="Τιμή προσφοράς" hint="Ισχύει όταν είναι χαμηλότερη"><Input {...f('discountPrice')} inputMode="decimal" /></Field>
            </div>
            <p className="mt-3 text-sm">Τελική τιμή: <strong className="tabular">{money(d.price)}</strong></p>
          </Card>
          <Card title="SEO">
            <div className="grid gap-4">
              <Field label="Τίτλος σελίδας" hint={`${form.seoTitle?.length ?? 0}/60 προτεινόμενα`}><Input {...f('seoTitle')} maxLength={200} /></Field>
              <Field label="Περιγραφή σελίδας" hint={`${form.seoDescription?.length ?? 0}/160 προτεινόμενα`}><Textarea {...f('seoDescription')} maxLength={400} className="min-h-16" /></Field>
            </div>
          </Card>
          <Card
            title="Φωτογραφίες"
            actions={edit && (
              <>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onChange={(e) => e.target.files?.length && upload.mutate(e.target.files)} />
                <Button icon={<ImagePlus className="size-4" />} loading={upload.isPending} onClick={() => fileRef.current?.click()}>Προσθήκη</Button>
              </>
            )}
          >
            {!images.data?.length ? (
              <p className="text-sm text-muted">Καμία φωτογραφία. JPEG, PNG ή WebP έως 8 MB.</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {images.data.map((im) => (
                  <li key={im.id} className="overflow-hidden rounded-md border border-line">
                    <img src={`/api/admin/images/${im.id}/file`} alt={im.alt ?? ''} className="aspect-square w-full bg-surface-2 object-cover" />
                    <div className="flex items-center justify-between p-1.5">
                      <button disabled={!edit || im.is_main} className="rounded p-1 text-muted hover:text-fg disabled:opacity-100" title={im.is_main ? 'Κύρια' : 'Ορισμός ως κύρια'} onClick={() => image.mutate({ imageId: im.id, op: 'patch', body: { isMain: true } })}>
                        <Star className={`size-4 ${im.is_main ? 'fill-current text-warn' : ''}`} />
                      </button>
                      {edit && (
                        <button className="rounded p-1 text-muted hover:text-bad" title="Διαγραφή" onClick={() => confirm('Διαγραφή φωτογραφίας;') && image.mutate({ imageId: im.id, op: 'del' })}>
                          <Trash2 className="size-4" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Απόθεμα">
            <dl className="grid grid-cols-3 gap-2 text-center">
              <div><dt className="text-xs text-muted">Αποθήκη</dt><dd className="text-lg font-semibold tabular">{qty(d.stock.physical)}</dd></div>
              <div><dt className="text-xs text-muted">Δεσμευμένα</dt><dd className="text-lg font-semibold tabular">{qty(d.stock.reserved)}</dd></div>
              <div><dt className="text-xs text-muted">Διαθέσιμα</dt><dd className={`text-lg font-semibold tabular ${d.stock.available <= 0 ? 'text-bad' : 'text-ok'}`}>{qty(d.stock.available)}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-muted">Το απόθεμα αλλάζει μόνο από την αποθήκη. Οι παραγγελίες το δεσμεύουν μέχρι να βγει από την αποθήκη.</p>
          </Card>
          <Card title="Από την αποθήκη (μόνο ανάγνωση)">
            <dl className="space-y-1.5 text-sm">
              {[
                ['Κωδικός', d.sku],
                ['Barcode', d.warehouse.barcode],
                ['Όνομα', d.warehouse.name],
                ['Κατηγορία', d.warehouse.category],
                ['Προμηθευτής', d.warehouse.supplier],
                ['Μέγεθος', d.warehouse.size],
                ['Κατάσταση', d.warehouse.status],
                ['Τελευταία ενημέρωση', when(d.warehouse.lastSyncedAt)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3"><dt className="text-fg-2">{k}</dt><dd className="text-right">{v || '—'}</dd></div>
              ))}
            </dl>
            {d.warehouse.description && <p className="mt-3 border-t border-line pt-3 text-sm whitespace-pre-line text-fg-2">{d.warehouse.description}</p>}
          </Card>
          {can('inventory.view') && (
            <Card title="Κινήσεις αποθέματος">
              <Table head={<tr><Th>Πότε</Th><Th>Είδος</Th><Th className="text-right">Από → Σε</Th></tr>}>
                {stock.data?.slice(0, 20).map((m) => (
                  <tr key={m.id}><Td className="text-xs text-fg-2">{when(m.created_at)}</Td><Td className="text-xs">{m.type}</Td><Td className="text-right tabular">{qty(m.before)} → {qty(m.after)}</Td></tr>
                ))}
              </Table>
            </Card>
          )}
          <Card title="Ιστορικό τιμών">
            <Table head={<tr><Th>Πότε</Th><Th>Τιμή</Th><Th className="text-right">Από → Σε</Th></tr>}>
              {prices.data?.slice(0, 20).map((h) => (
                <tr key={h.id}>
                  <Td className="text-xs text-fg-2">{when(h.created_at)}</Td>
                  <Td className="text-xs">{{ selling_price: 'Πώληση', purchase_price: 'Αγορά', price_override: 'Καταστήματος', discount_price: 'Προσφορά' }[h.field] ?? h.field}</Td>
                  <Td className="text-right tabular">{money(h.old_value)} → {money(h.new_value)}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
      </div>
    </>
  );
}

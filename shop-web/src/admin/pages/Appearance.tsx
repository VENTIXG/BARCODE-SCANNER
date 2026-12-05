import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { toast } from 'sonner';
import { ArrowUpRight, ImageUp, Monitor, Moon, Search, ShoppingBag, Sun, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { Badge, Button, Card, Field, Input, Spinner, Textarea } from '../../lib/ui';
import { contrastOn } from '../../store/theme';
import { PageTitle, useStoreLook } from '../App';
import { useCan } from '../session';

interface Look {
  accent: string;
  headline: string;
  subheadline: string;
  cta: string;
  announcement: string;
  theme: 'light' | 'dark' | 'system';
  template: 'atelier' | 'boutique';
  instagram: string;
  facebook: string;
  tiktok: string;
}
interface SiteImage {
  url: string;
  width: number;
  height: number;
  widths: number[];
}
interface Data {
  appearance: Look;
  images: { logo: SiteImage | null; hero: SiteImage | null };
}

/** Colours that suit a shop, as a start. */
const PRESETS = ['#1f5c4b', '#1d3a5f', '#6b2d5c', '#5a0b0b', '#b4532a', '#8a6d1e', '#2f2f2f', '#0f766e', '#be123c'];

/** The storefront's designs, each with a small sketch of its home page. */
const TEMPLATES: { value: Look['template']; label: string; text: string }[] = [
  { value: 'atelier', label: 'Atelier', text: 'Ήρεμο και editorial: στρογγυλές γωνίες, μεγάλα serif γράμματα, το χρώμα σας στις λεπτομέρειες.' },
  { value: 'boutique', label: 'Boutique', text: 'Μόδα: κρεμ φόντο, το χρώμα σας σε κάθε κουμπί, serif κεφαλαία, φωτογραφίες σε όλο το πλάτος, τετράγωνες γωνίες.' },
];

function Sketch({ template, accent }: { template: Look['template']; accent: string }) {
  if (template === 'boutique')
    return (
      <div className="flex h-24 flex-col overflow-hidden bg-[#fbf8f3]" aria-hidden>
        <div className="flex h-4 items-center justify-center text-[6px] tracking-[0.3em] text-[#1f1715]">BOUTIQUE</div>
        <div className="h-1.5 bg-[#f1c9a6]" />
        <div className="flex flex-1 items-end justify-center bg-[linear-gradient(135deg,#8c6f5f,#3b2a24)] pb-2">
          <span className="h-1.5 w-12 bg-[#f8ead3]" />
        </div>
        <div className="h-3" style={{ background: accent }} />
        <div className="grid grid-cols-4 gap-px bg-[#fbf8f3]">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className="h-3 bg-[#d8c7b8]" />
          ))}
        </div>
      </div>
    );
  return (
    <div className="flex h-24 flex-col overflow-hidden bg-[#f7f6f2] p-2" aria-hidden>
      <div className="h-1.5 rounded-full" style={{ background: accent }} />
      <div className="mt-2 grid flex-1 grid-cols-[1fr_0.8fr] items-center gap-2">
        <div className="space-y-1">
          <span className="block h-2 w-14 rounded-full bg-[#15130f]" />
          <span className="block h-2 w-10 rounded-full bg-[#15130f]/70" />
          <span className="mt-2 block h-2.5 w-9 rounded-full bg-[#15130f]" />
        </div>
        <span className="h-full rounded-lg bg-[#d9d2c4]" />
      </div>
    </div>
  );
}
const THEMES: { value: Look['theme']; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'Όπως η συσκευή', icon: Monitor },
  { value: 'light', label: 'Φωτεινό', icon: Sun },
  { value: 'dark', label: 'Σκοτεινό', icon: Moon },
];

/** A picture of the shop: shown, replaced or removed. */
function Picture({ kind, title, hint, image, canEdit, wide }: { kind: 'logo' | 'hero'; title: string; hint: ReactNode; image: SiteImage | null; canEdit: boolean; wide?: boolean }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['appearance'] });
    void qc.invalidateQueries({ queryKey: ['store-look'] });
  };
  const upload = useMutation({
    mutationFn: (file: File) => api.upload<SiteImage>(`/api/admin/site-images/${kind}`, file),
    onSuccess: () => {
      toast.success(kind === 'logo' ? 'Το λογότυπο ανέβηκε' : 'Η εικόνα ανέβηκε');
      done();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/admin/site-images/${kind}`),
    onSuccess: () => {
      toast.success('Αφαιρέθηκε');
      done();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <div>
      <p className="mb-1.5 text-[13px] font-medium">{title}</p>
      <div
        className={clsx(
          'relative flex items-center justify-center overflow-hidden rounded-xl border border-dashed border-line-strong bg-[repeating-conic-gradient(var(--color-surface-2)_0%_25%,var(--color-surface)_0%_50%)] bg-[length:16px_16px]',
          wide ? 'aspect-[16/7]' : 'h-28',
        )}
      >
        {image ? (
          <img src={kind === 'hero' ? `${image.url}&w=1024` : image.url} alt={title} className={clsx(wide ? 'size-full object-cover' : 'max-h-16 max-w-[80%] object-contain')} />
        ) : (
          <span className="mx-4 rounded-lg bg-surface/90 px-3 py-1.5 text-center text-[13px] text-fg-2">{kind === 'logo' ? 'Χωρίς λογότυπο: φαίνεται το όνομα του καταστήματος' : 'Χωρίς εικόνα: η αρχική δείχνει τα νεότερα προϊόντα'}</span>
        )}
        {(upload.isPending || remove.isPending) && (
          <span className="absolute inset-0 flex items-center justify-center bg-surface/70">
            <Spinner label="Επεξεργασία…" />
          </span>
        )}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted">
        {hint}
        {image && (
          <>
            {' '}
            Τώρα: {image.width}×{image.height}.
          </>
        )}
      </p>
      {canEdit && (
        <div className="mt-3 flex gap-2">
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            aria-label={`Αρχείο: ${title}`}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload.mutate(f);
              e.target.value = '';
            }}
          />
          <Button size="sm" icon={<ImageUp className="size-4" />} onClick={() => input.current?.click()} loading={upload.isPending}>
            {image ? 'Αλλαγή' : 'Ανέβασμα'}
          </Button>
          {image && (
            <Button size="sm" variant="ghost-danger" icon={<Trash2 className="size-4" />} onClick={() => remove.mutate()} loading={remove.isPending}>
              Αφαίρεση
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** A small picture of the home page's top, with the colour and words being edited. */
function Preview({ f, name, hero, logo }: { f: Look; name: string; hero: SiteImage | null; logo: SiteImage | null }) {
  if (f.template === 'boutique') return <BoutiquePreview f={f} name={name} hero={hero} logo={logo} />;
  const headline = f.headline || 'Νέα σεζόν, νέες αφίξεις';
  const words = headline.trim().split(/\s+/);
  const last = words.length > 1 ? words.pop() : null;
  const dark = f.theme === 'dark';
  return (
    <div className={clsx('overflow-hidden rounded-xl border border-line text-left shadow-[0_20px_50px_-30px_rgb(0_0_0/0.4)]', dark ? 'bg-[#0f0e0c] text-[#f2eee6]' : 'bg-[#f7f6f2] text-[#15130f]')}>
      <div className="truncate px-3 py-1.5 text-center text-[10px] font-medium" style={{ background: f.accent, color: contrastOn(f.accent) }}>
        {f.announcement || 'Δωρεάν αποστολή για αγορές άνω των …'}
      </div>
      <div className="flex items-center justify-between px-4 py-2.5 text-[10px] opacity-80">
        <span>Όλα · Κατηγορίες</span>
        {logo ? <img src={logo.url} alt="" className={clsx('h-4 w-auto', dark && 'brightness-0 invert')} /> : <span className="font-display text-sm">{name}</span>}
        <span className="flex gap-1.5" aria-hidden>
          <Search className="size-3" />
          <ShoppingBag className="size-3" />
        </span>
      </div>
      <div className="relative">
        {hero && <img src={`${hero.url}&w=640`} alt="" className="absolute inset-0 size-full object-cover" />}
        {hero && <div className="absolute inset-0 bg-black/40" />}
        <div className={clsx('relative px-5 pt-6 pb-7', hero && 'text-white')}>
          <p className="font-display text-[26px] leading-[0.95] font-light tracking-[-0.02em]">
            {words.join(' ')} {last && <em className="font-normal italic">{last}</em>}
          </p>
          <p className="mt-2 line-clamp-2 max-w-[85%] text-[10.5px] opacity-75">{f.subheadline || 'Επιλεγμένα κομμάτια, καλές τιμές και γρήγορη αποστολή σε όλη την Ελλάδα.'}</p>
          <div className="mt-4 flex gap-2">
            <span className={clsx('rounded-full px-3 py-1.5 text-[10px] font-medium', hero ? 'bg-white text-[#15130f]' : dark ? 'bg-[#f2eee6] text-[#0f0e0c]' : 'bg-[#15130f] text-white')}>{f.cta || 'Δείτε τα προϊόντα'} →</span>
            <span className="rounded-full px-3 py-1.5 text-[10px] font-medium" style={{ background: f.accent, color: contrastOn(f.accent) }}>
              −20%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function BoutiquePreview({ f, name, hero, logo }: { f: Look; name: string; hero: SiteImage | null; logo: SiteImage | null }) {
  const dark = f.theme === 'dark';
  return (
    <div className={clsx('overflow-hidden border border-line text-left shadow-[0_20px_50px_-30px_rgb(0_0_0/0.4)]', dark ? 'bg-[#120c0b] text-[#f5ece2]' : 'bg-[#fbf8f3] text-[#1f1715]')}>
      <div className="flex items-center justify-between px-4 py-2.5 text-[10px]">
        <Search className="size-3 opacity-70" aria-hidden />
        {logo ? <img src={logo.url} alt="" className={clsx('h-4 w-auto', dark && 'brightness-0 invert')} /> : <span className="font-display text-[13px] tracking-[0.3em] uppercase">{name}</span>}
        <ShoppingBag className="size-3 opacity-70" aria-hidden />
      </div>
      <div className={clsx('truncate px-3 py-1 text-center text-[9px] font-medium tracking-[0.12em] uppercase', dark ? 'bg-[#4d2d23]' : 'bg-[#f1c9a6]')}>Δωρεάν αποστολή για αγορές άνω των …</div>
      <div className="relative bg-[linear-gradient(135deg,#8c6f5f,#3b2a24)] text-[#f8ead3]">
        {hero && <img src={`${hero.url}&w=640`} alt="" className="absolute inset-0 size-full object-cover" />}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_30%,rgb(0_0_0/0.55))]" />
        <div className="relative px-5 pt-16 pb-6 text-center">
          <p className="font-display text-[22px] leading-none tracking-[0.04em] uppercase">{f.headline || 'Νέα σεζόν, νέες αφίξεις'}</p>
          <div className="mt-4 flex justify-center gap-2">
            <span className="bg-[#f8ead3] px-3 py-1.5 text-[9px] font-medium tracking-[0.14em] text-[#1f1715] uppercase">{f.cta || 'Δείτε τα προϊόντα'}</span>
            <span className="border border-[#f8ead3]/70 px-3 py-1.5 text-[9px] font-medium tracking-[0.14em] uppercase">Προσφορές</span>
          </div>
        </div>
      </div>
      <div className="px-4 py-3 text-center text-[9px] tracking-[0.16em] uppercase" style={{ background: f.accent, color: contrastOn(f.accent) }}>
        {f.announcement || 'Δωρεάν αποστολή'}
      </div>
    </div>
  );
}

export function AppearancePage() {
  const qc = useQueryClient();
  const can = useCan();
  const edit = can('settings.manage');
  const look = useStoreLook();
  const data = useQuery({ queryKey: ['appearance'], queryFn: () => api.get<Data>('/api/admin/appearance') });
  const [f, setF] = useState<Look | null>(null);
  useEffect(() => setF(data.data?.appearance ?? null), [data.data]);
  const save = useMutation({
    mutationFn: () => api.put<Look>('/api/admin/appearance', f),
    onSuccess: () => {
      toast.success('Αποθηκεύτηκε: το κατάστημα έχει ήδη τη νέα εμφάνιση');
      void qc.invalidateQueries({ queryKey: ['appearance'] });
      void qc.invalidateQueries({ queryKey: ['store-look'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!f || !data.data) return <Spinner />;
  const set = <K extends keyof Look>(k: K, v: Look[K]) => setF({ ...f, [k]: v });
  const validHex = /^#[0-9a-f]{6}$/i.test(f.accent);
  const changed = JSON.stringify(f) !== JSON.stringify(data.data.appearance);
  return (
    <>
      <PageTitle
        title="Εμφάνιση"
        subtitle="Το λογότυπο, η εικόνα και τα λόγια της αρχικής, το χρώμα και οι σύνδεσμοι στα κοινωνικά δίκτυα. Οι αλλαγές φαίνονται στο κατάστημα αμέσως μόλις αποθηκευτούν."
        actions={
          <>
            <a href="/" target="_blank" rel="noreferrer">
              <Button icon={<ArrowUpRight className="size-4" />}>Άνοιγμα καταστήματος</Button>
            </a>
            {edit && (
              <Button variant="primary" loading={save.isPending} disabled={!changed || !validHex} onClick={() => save.mutate()}>
                Αποθήκευση
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_400px]">
        <div className="space-y-6">
          <Card title="Σχέδιο καταστήματος">
            <fieldset disabled={!edit} className="grid gap-3 sm:grid-cols-2">
              <legend className="sr-only">Σχέδιο καταστήματος</legend>
              {TEMPLATES.map((x) => (
                <label key={x.value} className={clsx('cursor-pointer overflow-hidden rounded-xl border transition-colors', f.template === x.value ? 'border-fg ring-1 ring-fg' : 'border-line-strong hover:border-fg/40')}>
                  <input type="radio" name="template" className="sr-only" checked={f.template === x.value} onChange={() => set('template', x.value)} />
                  <Sketch template={x.value} accent={validHex ? f.accent : '#1f5c4b'} />
                  <span className="block border-t border-line p-3.5">
                    <span className="flex items-center gap-2 text-sm font-semibold">
                      {x.label}
                      {data.data!.appearance.template === x.value && <Badge>τώρα</Badge>}
                    </span>
                    <span className="mt-1 block text-[13px] leading-relaxed text-fg-2">{x.text}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {f.template === 'boutique' && (
              <p className="mt-4 text-[13px] text-fg-2">
                Ταιριάζει ένα βαθύ χρώμα, π.χ. μπορντό{' '}
                <button type="button" className="font-medium text-fg underline underline-offset-4" onClick={() => set('accent', '#5a0b0b')} disabled={!edit}>
                  #5a0b0b
                </button>
                , και μια φωτογραφία αρχικής σε όλο το πλάτος.
              </p>
            )}
          </Card>
          <Card title="Λογότυπο & εικόνα αρχικής">
            <div className="grid gap-6 md:grid-cols-[1fr_1.4fr]">
              <Picture kind="logo" title="Λογότυπο" hint="PNG με διάφανο φόντο ή WebP. Μπαίνει έως 800×200, χωρίς να μεγεθυνθεί." image={data.data.images.logo} canEdit={edit} />
              <Picture kind="hero" title="Εικόνα αρχικής" hint="Οριζόντια φωτογραφία, τουλάχιστον 1600 pixel πλάτος για μεγάλες οθόνες." image={data.data.images.hero} canEdit={edit} wide />
            </div>
          </Card>
          <Card title="Χρώμα & θέμα">
            <fieldset disabled={!edit} className="space-y-5">
              <div>
                <p className="mb-2 text-[13px] font-medium">Χρώμα του καταστήματος</p>
                <div className="flex flex-wrap items-center gap-2">
                  {PRESETS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => set('accent', c)}
                      className={clsx('size-8 rounded-full ring-offset-2 ring-offset-surface transition-transform hover:scale-110', f.accent.toLowerCase() === c && 'ring-2 ring-fg')}
                      style={{ background: c }}
                      aria-label={`Χρώμα ${c}`}
                      aria-pressed={f.accent.toLowerCase() === c}
                    />
                  ))}
                  <label className="ml-2 flex items-center gap-2">
                    <input type="color" value={validHex ? f.accent : '#000000'} onChange={(e) => set('accent', e.target.value)} className="size-9 cursor-pointer rounded-lg border border-line-strong bg-surface p-1" aria-label="Επιλογή χρώματος" />
                    <Input value={f.accent} onChange={(e) => set('accent', e.target.value.trim())} className={clsx('w-28 font-mono', !validHex && 'border-bad')} aria-label="Κωδικός χρώματος" maxLength={7} />
                  </label>
                </div>
                <p className="mt-2 text-xs text-muted">Για κουμπιά, συνδέσμους, τη λωρίδα ανακοινώσεων και τις ετικέτες. Τα γράμματα πάνω του γίνονται μόνα τους λευκά ή μαύρα, για να διαβάζονται.</p>
              </div>
              <div>
                <p className="mb-2 text-[13px] font-medium">Θέμα</p>
                <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Θέμα">
                  {THEMES.map((th) => (
                    <label key={th.value} className={clsx('flex cursor-pointer items-center gap-2.5 rounded-xl border p-3 text-sm transition-colors', f.theme === th.value ? 'border-fg bg-fg/[0.04]' : 'border-line-strong hover:border-fg/40')}>
                      <input type="radio" name="theme" className="sr-only" checked={f.theme === th.value} onChange={() => set('theme', th.value)} />
                      <th.icon className="size-4 text-fg-2" aria-hidden />
                      {th.label}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted">Ο επισκέπτης μπορεί πάντα να αλλάξει σε φωτεινό ή σκοτεινό από το κάτω μέρος της σελίδας.</p>
              </div>
            </fieldset>
          </Card>
          <Card title="Λόγια της αρχικής">
            <fieldset disabled={!edit} className="space-y-4">
              <Field label="Μεγάλος τίτλος" hint="Κενό: «Νέα σεζόν, νέες αφίξεις». Στο Atelier η τελευταία λέξη γράφεται με πλάγια γράμματα· στο Boutique όλος ο τίτλος με κεφαλαία.">
                <Input value={f.headline} maxLength={120} onChange={(e) => set('headline', e.target.value)} placeholder="Νέα σεζόν, νέες αφίξεις" />
              </Field>
              <Field label="Κείμενο κάτω από τον τίτλο">
                <Textarea value={f.subheadline} maxLength={300} onChange={(e) => set('subheadline', e.target.value)} className="min-h-20" placeholder="Επιλεγμένα κομμάτια, καλές τιμές και γρήγορη αποστολή σε όλη την Ελλάδα." />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Κουμπί">
                  <Input value={f.cta} maxLength={40} onChange={(e) => set('cta', e.target.value)} placeholder="Δείτε τα προϊόντα" />
                </Field>
                <Field label="Ανακοίνωση πάνω από το μενού" hint="Π.χ. μια προσφορά. Εναλλάσσεται με τη δωρεάν αποστολή.">
                  <Input value={f.announcement} maxLength={160} onChange={(e) => set('announcement', e.target.value)} placeholder="−20% σε όλα τα καλοκαιρινά" />
                </Field>
              </div>
            </fieldset>
          </Card>
          <Card title="Κοινωνικά δίκτυα">
            <fieldset disabled={!edit} className="grid gap-4 sm:grid-cols-3">
              <Field label="Instagram">
                <Input type="url" value={f.instagram} onChange={(e) => set('instagram', e.target.value.trim())} placeholder="https://www.instagram.com/…" />
              </Field>
              <Field label="Facebook">
                <Input type="url" value={f.facebook} onChange={(e) => set('facebook', e.target.value.trim())} placeholder="https://www.facebook.com/…" />
              </Field>
              <Field label="TikTok">
                <Input type="url" value={f.tiktok} onChange={(e) => set('tiktok', e.target.value.trim())} placeholder="https://www.tiktok.com/@…" />
              </Field>
            </fieldset>
          </Card>
        </div>
        <div className="xl:sticky xl:top-10 xl:self-start">
          <p className="mb-2 flex items-center justify-between text-[13px] font-medium">
            Προεπισκόπηση {changed && <Badge tone="warn">δεν έχει αποθηκευτεί</Badge>}
          </p>
          <Preview f={validHex ? f : { ...f, accent: data.data.appearance.accent }} name={look.data?.storeName ?? 'E-shop'} hero={data.data.images.hero} logo={data.data.images.logo} />
          <p className="mt-3 text-xs leading-relaxed text-muted">Μια μικρή εικόνα της κορυφής της αρχικής. Για ολόκληρο το κατάστημα, αποθηκεύστε και πατήστε «Άνοιγμα καταστήματος».</p>
        </div>
      </div>
    </>
  );
}

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '../../lib/api';
import { money, parseAmount, when } from '../../lib/format';
import { Badge, Button, Card, Field, Input, Modal, Select, Table, Td, Th } from '../../lib/ui';
import { PageTitle } from '../App';
import { useCan } from '../session';

interface Ship { id: number; code: string; name: string; kind: string; price: string; freeOver: string | null; countries: string; codAllowed: boolean; codFee: string; active: boolean; sort: number; carrier: string | null; trackingUrl: string | null }
interface Disc { id: number; code: string; kind: string; value: string; minSubtotal: string | null; endsAt: string | null; maxUses: number | null; used: number; active: boolean }

const emptyShip = { code: '', name: '', kind: 'flat', price: '0', freeOver: '', countries: 'GR', codAllowed: true, codFee: '0', active: true, sort: 0, carrier: '', trackingUrl: '' };

export function Commerce() {
  const can = useCan();
  const qc = useQueryClient();
  const manage = can('commerce.manage');
  const ships = useQuery({ queryKey: ['shipping'], queryFn: () => api.get<Ship[]>('/api/admin/shipping-methods') });
  const discs = useQuery({ queryKey: ['discounts'], queryFn: () => api.get<Disc[]>('/api/admin/discounts') });
  const taxes = useQuery({ queryKey: ['tax-rates'], queryFn: () => api.get<{ taxClass: string; name: string; rate: string }[]>('/api/admin/tax-rates') });
  const [ship, setShip] = useState<(typeof emptyShip & { id?: number }) | null>(null);
  const [disc, setDisc] = useState<{ code: string; kind: string; value: string; minSubtotal: string; maxUses: string; endsAt: string } | null>(null);
  const err = (e: unknown) => toast.error((e as Error).message);
  const saveShip = useMutation({
    mutationFn: () => {
      const s = ship!;
      const a = (v: string, l: string) => { const x = parseAmount(v || '0'); if (!x) throw new Error(`${l}: μη έγκυρο ποσό`); return x; };
      const body = { code: s.code, name: s.name, kind: s.kind, price: a(s.price, 'Κόστος'), freeOver: s.freeOver ? a(s.freeOver, 'Δωρεάν από') : null, countries: s.countries.toUpperCase().replace(/\s/g, ''), codAllowed: s.codAllowed, codFee: a(s.codFee, 'Αντικαταβολή'), active: s.active, sort: Number(s.sort) || 0, carrier: s.carrier.trim() || null, trackingUrl: s.trackingUrl.trim() || null };
      return s.id ? api.patch(`/api/admin/shipping-methods/${s.id}`, body) : api.post('/api/admin/shipping-methods', body);
    },
    onSuccess: () => { setShip(null); qc.invalidateQueries({ queryKey: ['shipping'] }); },
    onError: err,
  });
  const saveDisc = useMutation({
    mutationFn: () => {
      const d = disc!;
      return api.post('/api/admin/discounts', {
        code: d.code.trim(), kind: d.kind, value: d.kind === 'free_shipping' ? '0' : parseAmount(d.value) ?? 'x',
        minSubtotal: d.minSubtotal ? parseAmount(d.minSubtotal) : null, startsAt: null,
        endsAt: d.endsAt ? new Date(`${d.endsAt}T23:59:59`).toISOString() : null, maxUses: d.maxUses ? Number(d.maxUses) : null, active: true,
      });
    },
    onSuccess: () => { setDisc(null); qc.invalidateQueries({ queryKey: ['discounts'] }); },
    onError: err,
  });
  const toggle = useMutation({ mutationFn: (d: Disc) => api.patch(`/api/admin/discounts/${d.id}`, { active: !d.active }), onSuccess: () => qc.invalidateQueries({ queryKey: ['discounts'] }), onError: err });
  const setTax = useMutation({ mutationFn: (t: { taxClass: string; name: string; rate: string }) => api.put(`/api/admin/tax-rates/${t.taxClass}`, { name: t.name, rate: t.rate }), onSuccess: () => qc.invalidateQueries({ queryKey: ['tax-rates'] }), onError: err });

  return (
    <>
      <PageTitle title="Αποστολή, ΦΠΑ, κουπόνια" />
      <div className="space-y-6">
        <Card title="Τρόποι αποστολής" actions={manage && <Button variant="primary" onClick={() => setShip({ ...emptyShip })}>Νέος τρόπος</Button>}>
          <Table head={<tr><Th>Όνομα</Th><Th className="text-right">Κόστος</Th><Th className="text-right">Δωρεάν από</Th><Th>Χώρες</Th><Th>Αντικαταβολή</Th><Th /></tr>}>
            {ships.data?.map((s) => (
              <tr key={s.id}>
                <Td>{s.name} {!s.active && <Badge>ανενεργός</Badge>}<div className="text-xs text-muted">{s.code} · {s.kind === 'pickup' ? 'παραλαβή από το κατάστημα' : 'σταθερό κόστος'}</div></Td>
                <Td className="text-right tabular">{money(s.price)}</Td>
                <Td className="text-right tabular">{money(s.freeOver)}</Td>
                <Td>{s.countries}</Td>
                <Td>{s.codAllowed ? `ναι (+${money(s.codFee)})` : 'όχι'}</Td>
                <Td className="text-right">{manage && <Button size="sm" variant="ghost" onClick={() => setShip({ ...s, freeOver: s.freeOver ?? '', price: s.price.replace('.', ','), codFee: s.codFee.replace('.', ','), carrier: s.carrier ?? '', trackingUrl: s.trackingUrl ?? '' })}>Αλλαγή</Button>}</Td>
              </tr>
            ))}
          </Table>
          {!ships.data?.length && <p className="text-sm text-warn">Χωρίς ενεργό τρόπο αποστολής δεν μπορεί να γίνει παραγγελία.</p>}
        </Card>

        <Card title="Κουπόνια έκπτωσης" actions={manage && <Button variant="primary" onClick={() => setDisc({ code: '', kind: 'percent', value: '', minSubtotal: '', maxUses: '', endsAt: '' })}>Νέο κουπόνι</Button>}>
          <Table head={<tr><Th>Κωδικός</Th><Th>Έκπτωση</Th><Th>Ελάχιστη αγορά</Th><Th>Χρήσεις</Th><Th>Λήξη</Th><Th /></tr>}>
            {discs.data?.map((d) => (
              <tr key={d.id}>
                <Td className="font-mono">{d.code} {!d.active && <Badge>ανενεργό</Badge>}</Td>
                <Td>{d.kind === 'percent' ? `${Number(d.value)}%` : d.kind === 'fixed' ? money(d.value) : 'Δωρεάν μεταφορικά'}</Td>
                <Td>{money(d.minSubtotal)}</Td>
                <Td className="tabular">{d.used}{d.maxUses ? ` / ${d.maxUses}` : ''}</Td>
                <Td>{when(d.endsAt)}</Td>
                <Td className="text-right">{manage && <Button size="sm" variant="ghost" onClick={() => toggle.mutate(d)}>{d.active ? 'Απενεργοποίηση' : 'Ενεργοποίηση'}</Button>}</Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Συντελεστές ΦΠΑ">
          <p className="mb-3 text-sm text-warn">Επιβεβαιώστε τους συντελεστές με τον λογιστή σας πριν ανοίξει το κατάστημα.</p>
          <Table head={<tr><Th>Κατηγορία</Th><Th>Όνομα</Th><Th className="text-right">Συντελεστής %</Th></tr>}>
            {taxes.data?.map((t) => (
              <tr key={t.taxClass}>
                <Td className="font-mono text-xs">{t.taxClass}</Td>
                <Td>{t.name}</Td>
                <Td className="text-right">
                  {manage ? <input className="w-20 rounded border border-line bg-surface px-2 py-1 text-right" defaultValue={Number(t.rate)} aria-label={`Συντελεστής ${t.name}`} onBlur={(e) => /^\d{1,2}([.,]\d{1,2})?$/.test(e.target.value) && Number(e.target.value.replace(',', '.')) !== Number(t.rate) && setTax.mutate({ ...t, rate: e.target.value.replace(',', '.') })} /> : `${Number(t.rate)}%`}
                </Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>

      <Modal open={!!ship} title={ship?.id ? 'Τρόπος αποστολής' : 'Νέος τρόπος αποστολής'} onClose={() => setShip(null)} footer={<Button variant="primary" loading={saveShip.isPending} onClick={() => saveShip.mutate()}>Αποθήκευση</Button>}>
        {ship && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Όνομα"><Input value={ship.name} onChange={(e) => setShip({ ...ship, name: e.target.value })} placeholder="Courier σε 1-3 ημέρες" /></Field>
            <Field label="Κωδικός" hint="λατινικά, π.χ. courier"><Input value={ship.code} onChange={(e) => setShip({ ...ship, code: e.target.value })} /></Field>
            <Field label="Είδος"><Select value={ship.kind} onChange={(e) => setShip({ ...ship, kind: e.target.value })}><option value="flat">Αποστολή</option><option value="pickup">Παραλαβή από το κατάστημα</option></Select></Field>
            <Field label="Κόστος €"><Input inputMode="decimal" value={ship.price} onChange={(e) => setShip({ ...ship, price: e.target.value })} /></Field>
            <Field label="Δωρεάν από €" hint="κενό: ποτέ"><Input inputMode="decimal" value={ship.freeOver} onChange={(e) => setShip({ ...ship, freeOver: e.target.value })} /></Field>
            <Field label="Χώρες" hint="π.χ. GR,CY"><Input value={ship.countries} onChange={(e) => setShip({ ...ship, countries: e.target.value })} /></Field>
            <Field label="Χρέωση αντικαταβολής €"><Input inputMode="decimal" value={ship.codFee} onChange={(e) => setShip({ ...ship, codFee: e.target.value })} /></Field>
            <Field label="Courier" hint="συμπληρώνεται μόνο του στην αποστολή"><Input value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })} placeholder="ACS, ΕΛΤΑ Courier, Geniki…" /></Field>
            <Field
              label="Σελίδα παρακολούθησης"
              hint="Αντιγράψτε από τη σελίδα του courier τη διεύθυνση αναζήτησης μιας αποστολής και βάλτε {tracking} στη θέση του αριθμού. Μόνο https."
              className="sm:col-span-2"
            >
              <Input value={ship.trackingUrl} onChange={(e) => setShip({ ...ship, trackingUrl: e.target.value })} placeholder="https://…{tracking}" spellCheck={false} />
            </Field>
            <div className="space-y-2 pt-6 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={ship.codAllowed} onChange={(e) => setShip({ ...ship, codAllowed: e.target.checked })} /> Δέχεται αντικαταβολή</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={ship.active} onChange={(e) => setShip({ ...ship, active: e.target.checked })} /> Ενεργός</label>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!disc} title="Νέο κουπόνι" onClose={() => setDisc(null)} footer={<Button variant="primary" loading={saveDisc.isPending} onClick={() => saveDisc.mutate()}>Δημιουργία</Button>}>
        {disc && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Κωδικός"><Input value={disc.code} onChange={(e) => setDisc({ ...disc, code: e.target.value.toUpperCase() })} placeholder="WELCOME10" /></Field>
            <Field label="Είδος"><Select value={disc.kind} onChange={(e) => setDisc({ ...disc, kind: e.target.value })}><option value="percent">Ποσοστό %</option><option value="fixed">Ποσό €</option><option value="free_shipping">Δωρεάν μεταφορικά</option></Select></Field>
            {disc.kind !== 'free_shipping' && <Field label={disc.kind === 'percent' ? 'Ποσοστό' : 'Ποσό €'}><Input inputMode="decimal" value={disc.value} onChange={(e) => setDisc({ ...disc, value: e.target.value })} /></Field>}
            <Field label="Ελάχιστη αγορά €"><Input inputMode="decimal" value={disc.minSubtotal} onChange={(e) => setDisc({ ...disc, minSubtotal: e.target.value })} /></Field>
            <Field label="Μέγιστες χρήσεις"><Input type="number" min={1} value={disc.maxUses} onChange={(e) => setDisc({ ...disc, maxUses: e.target.value })} /></Field>
            <Field label="Λήγει"><Input type="date" value={disc.endsAt} onChange={(e) => setDisc({ ...disc, endsAt: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}

import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError } from '../../lib/api';
import { greekMessage } from '../../lib/errors';
import { Button, Field, Input, Modal, Select } from '../../lib/ui';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** The previous calendar month: what the accountant usually asks for. */
function lastMonth() {
  const now = new Date();
  return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) };
}

/** Orders → "Για τον λογιστή": an Excel file of a period's orders, VAT per rate, lines and refunds. */
export function AccountantExport() {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ ...lastMonth(), basis: 'created', scope: 'sales' });
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/reports/orders.xlsx?${new URLSearchParams(f).toString()}`, { credentials: 'same-origin' });
      if (!res.ok) {
        const e = ((await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string; details?: unknown } }).error;
        throw new ApiError(res.status, greekMessage(res.status, e?.code, e?.message ?? `HTTP ${res.status}`, e?.details), e?.code);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `paraggelies_${f.from}_${f.to}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setOpen(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <FileSpreadsheet className="size-4" /> Για τον λογιστή
      </Button>
      <Modal
        open={open}
        title="Παραγγελίες για τον λογιστή"
        onClose={() => setOpen(false)}
        footer={
          <Button variant="primary" loading={busy} onClick={download}>
            Λήψη Excel
          </Button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Από">
            <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          </Field>
          <Field label="Έως">
            <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          </Field>
          <Field label="Ημερομηνία" hint="ποια ημερομηνία βάζει μια παραγγελία στο διάστημα">
            <Select value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}>
              <option value="created">της παραγγελίας</option>
              <option value="paid">της πληρωμής</option>
              <option value="shipped">της αποστολής</option>
            </Select>
          </Field>
          <Field label="Παραγγελίες" hint="πωλήσεις: οι επιβεβαιωμένες">
            <Select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>
              <option value="sales">Πωλήσεις</option>
              <option value="all">Όλες, με ακυρωμένες</option>
            </Select>
          </Field>
        </div>
        <p className="mt-4 text-xs text-muted">
          Τέσσερα φύλλα: οι παραγγελίες με απόδειξη ή τιμολόγιο (ΑΦΜ, ΔΟΥ), ο ΦΠΑ ανά συντελεστή, οι γραμμές και οι επιστροφές χρημάτων. Ώρα Ελλάδας. Περιέχει
          προσωπικά δεδομένα πελατών: στείλτε το μόνο στον λογιστή σας.
        </p>
      </Modal>
    </>
  );
}

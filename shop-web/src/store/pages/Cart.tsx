import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { money } from '../../lib/format';
import { Button, Spinner } from '../../lib/ui';
import { PROBLEM, useCart, type Quote } from '../data';

export function CartPage() {
  const qc = useQueryClient();
  const cart = useCart();
  useEffect(() => { document.title = 'Καλάθι'; }, []);
  const change = useMutation({
    mutationFn: ({ productId, quantity }: { productId: number; quantity: number }) => api.patch<Quote>(`/api/v1/store/cart/items/${productId}`, { quantity }),
    onSuccess: (data) => qc.setQueryData(['cart'], data),
    onError: (e) => toast.error((e as Error).message),
  });
  if (cart.isLoading) return <Spinner />;
  const c = cart.data!;
  const problems = new Map(c.problems.map((p) => [p.productId, p]));
  return (
    <>
      <h1 className="mb-8 font-display text-3xl">Καλάθι</h1>
      {!c.lines.length && !c.problems.length ? (
        <div className="py-16 text-center"><p>Το καλάθι σας είναι άδειο.</p><Link to="/shop" className="mt-4 inline-block text-accent hover:underline">Συνεχίστε τις αγορές</Link></div>
      ) : (
        <div className="grid gap-10 lg:grid-cols-[1fr_340px]">
          <ul className="divide-y divide-line border-y border-line">
            {c.lines.map((l) => {
              const problem = problems.get(l.productId);
              return (
                <li key={l.productId} className="flex flex-wrap items-center gap-4 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{l.title}</div>
                    <div className="text-xs text-muted">{l.sku} · {money(l.unitPrice)} / τεμ.</div>
                    {problem && <div className="mt-1 text-sm text-bad">{PROBLEM[problem.code]}{problem.available != null && ` (διαθέσιμα: ${problem.available})`}</div>}
                  </div>
                  <select value={l.quantity} onChange={(e) => change.mutate({ productId: l.productId, quantity: Number(e.target.value) })} className="h-9 rounded-md border border-line-strong bg-surface px-2" aria-label={`Ποσότητα ${l.title}`}>
                    {Array.from({ length: Math.max(l.quantity, Math.min(20, Math.max(1, l.available))) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                  <div className="w-24 text-right font-medium tabular">{money(l.total)}</div>
                  <button className="p-1 text-muted hover:text-bad" onClick={() => change.mutate({ productId: l.productId, quantity: 0 })} aria-label={`Αφαίρεση ${l.title}`}><Trash2 className="size-4" /></button>
                </li>
              );
            })}
            {c.problems.filter((p) => !c.lines.some((l) => l.productId === p.productId)).map((p) => (
              <li key={p.productId} className="flex items-center justify-between py-4 text-sm text-bad">
                <span>Ένα προϊόν {PROBLEM[p.code].toLowerCase()}.</span>
                <button className="text-fg-2 hover:text-fg" onClick={() => change.mutate({ productId: p.productId, quantity: 0 })}>Αφαίρεση</button>
              </li>
            ))}
          </ul>
          <aside className="h-fit rounded-lg border border-line bg-surface p-5">
            <div className="flex justify-between text-sm"><span>Υποσύνολο</span><span className="tabular">{money(c.subtotal)}</span></div>
            <p className="mt-1 text-xs text-muted">Τα μεταφορικά υπολογίζονται στο επόμενο βήμα. Οι τιμές περιλαμβάνουν ΦΠΑ.</p>
            <Link to="/checkout" aria-disabled={c.problems.length > 0} onClick={(e) => c.problems.length && e.preventDefault()}>
              <Button variant="primary" size="lg" className="mt-5 w-full" disabled={c.problems.length > 0}>Ολοκλήρωση αγοράς</Button>
            </Link>
          </aside>
        </div>
      )}
    </>
  );
}

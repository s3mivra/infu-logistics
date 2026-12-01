// What was voided out of A/R (superadmin), to put back a misclick.
import { useEffect, useState } from 'react';
import * as ui from '../../shared/ui';
import { formatDate, formatDateTime } from '../../shared/dates.js';
import { formatPeso } from '../../shared/money.js';

const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';

export default function VoidedReceivables({ apiFetch, onChanged, onSearched }) {
  const [data, setData] = useState(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async (page = 1) => {
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/finance/ar-voided?page=${page}&q=${encodeURIComponent(q.trim())}`)).json();
      if (d.success) { setData(d); onSearched?.(q.trim()); } else ui.alert(d.error || 'Could not load.');
    } catch { ui.alert('Network error.'); } finally { setBusy(false); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const undo = async (o) => {
    const does = o.opening ? 'It goes back on the A/R list. Nothing is posted.'
      : `The sale goes back in the books today${o.paidAtSale ? ', with its money back in the account it was paid into (so it will not be on the A/R list)' : ' and back on what they owe'}. Any stock the void returned comes off the shelf again.`;
    if (!(await ui.confirm({ title: `Put back ${o.orderNumber} - ${formatPeso(o.total)}?`, message: `${o.customerName || 'Walk-in'} · ${formatDate(o.createdAt)} · ${o.paymentMethod}\n\n${does}`, confirmLabel: 'Put it back' }))) return;
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/orders/${o._id}/unvoid`, { method: 'POST', body: '{}' })).json();
      if (!d.success) return ui.alert(d.error || 'Could not undo it.');
      ui.toast(`${o.orderNumber} is back.`, { tone: 'success' });
      onChanged?.();
      await load(data?.page || 1);
    } catch { ui.alert('Network error - refresh and check before trying again.'); } finally { setBusy(false); }
  };

  return (
    <section aria-label="Voided" className="space-y-3">
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); load(); }}>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer or sale no." aria-label="Search voided" className="flex-1 min-w-[180px] bg-surface border border-white/10 rounded-lg px-3 py-2 text-xs text-fg" />
        <button type="submit" className={btn} disabled={busy}>{busy ? 'Loading…' : 'Search'}</button>
      </form>
      {data && data.rows.length === 0 && <p className="py-8 text-center text-fg/70 text-sm">Nothing voided{q ? ' matches' : ''}.</p>}
      <div className="divide-y divide-white/10">
        {(data?.rows || []).map((o) => (
          <div key={o._id} className="flex flex-wrap items-center gap-3 py-2">
            <div className="flex-1 min-w-[200px] text-xs">
              <p className="text-fg font-bold">{o.customerName || 'Walk-in'} · {o.billingNumber || o.orderNumber}{o.opening ? ' · opening balance' : ''}</p>
              <p className="text-fg/75">{formatDate(o.createdAt)} · {o.paymentMethod}{o.reason ? ` · ${o.reason}` : ''}</p>
              <p className="text-fg/65">Voided{o.voidedAt ? ` ${formatDateTime(o.voidedAt)}` : ''}{o.voidedBy ? ` by ${o.voidedBy}` : ''}</p>
            </div>
            <span className="font-black text-fg tabular-nums">{formatPeso(o.total)}</span>
            <button type="button" className={btn} disabled={busy} onClick={() => undo(o)}>Undo void</button>
          </div>
        ))}
      </div>
      {data?.pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-xs text-fg/75">
          <button type="button" className={btn} disabled={busy || data.page <= 1} onClick={() => load(data.page - 1)}>Previous</button>
          Page {data.page} of {data.pages} ({data.total})
          <button type="button" className={btn} disabled={busy || data.page >= data.pages} onClick={() => load(data.page + 1)}>Next</button>
        </div>
      )}
    </section>
  );
}

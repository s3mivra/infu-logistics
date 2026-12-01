// Orders finished in batches whose balance is in the books but not right on the A/R
// list (superadmin). Shown only when there are any; each is put right one at a time.
import { useEffect, useState } from 'react';
import * as ui from '../../shared/ui';
import { formatDate } from '../../shared/dates.js';
import { formatPeso } from '../../shared/money.js';

const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';

export default function BatchReceivables({ apiFetch, onChanged }) {
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { const d = await (await apiFetch('/api/finance/batch-receivables')).json(); if (d.success) setRows(d.rows); } catch { /* shown next time */ } };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const fix = async (r) => {
    const paid = r.parts.map((p) => `${p.method} ${formatPeso(p.amount)}`).join(' + ');
    if (!(await ui.confirm({ title: `Correct ${r.orderNumber}?`, confirmLabel: 'Correct it',
      message: `${r.customerName || 'Walk-in'}, ${formatPeso(r.total)}\n\nIts payment will read: ${paid}\nOn the A/R list: ${formatPeso(r.shown)} now, ${formatPeso(r.owed)} after.\n\nNothing is posted: this is what its own entries already say. If the balance was already paid or written off with a journal entry, do not correct it here.` }))) return;
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/finance/batch-receivables/${r._id}`, { method: 'POST', body: '{}' })).json();
      if (!d.success) return ui.alert(d.error || 'Could not correct it.');
      ui.toast(`${r.orderNumber} corrected.`, { tone: 'success' });
      onChanged?.();
      await load();
    } catch { ui.alert('Network error - refresh and check before trying again.'); } finally { setBusy(false); }
  };
  if (!rows.length) return null;
  return (
    <section className="rounded-xl border border-amber-500/30 p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-xs font-bold text-warning">{rows.length} order{rows.length === 1 ? '' : 's'} paid in parts {rows.length === 1 ? 'does' : 'do'} not match the books on this list.</p>
        <button type="button" className={btn} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Review'}</button>
      </div>
      {open && rows.map((r) => (
        <div key={r._id} className="flex flex-wrap items-center gap-2 text-xs text-fg/85">
          <span className="flex-1 min-w-[200px]"><b className="text-fg">{r.orderNumber}</b> · {r.customerName || 'Walk-in'} · {formatDate(r.date)} · says {r.method}<br />On the list {formatPeso(r.shown)}, in the books {formatPeso(r.owed)}: {r.parts.map((p) => `${p.method} ${formatPeso(p.amount)}`).join(' + ')}</span>
          <button type="button" className={btn} disabled={busy} onClick={() => fix(r)}>Correct it</button>
        </div>
      ))}
    </section>
  );
}

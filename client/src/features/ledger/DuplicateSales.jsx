// The duplicate sales check (superadmin): what may be in twice, how much that
// would be, and each one side by side. Nothing is voided without a person
// choosing that one sale and confirming it.
import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import * as ui from '../../shared/ui';
import { formatDate, formatDateTime } from '../../shared/dates.js';
import { formatPeso } from '../../shared/money.js';
import RangePresets from '../../shared/RangePresets';
import { loadXlsx } from '../../shared/xlsx';
import { duplicateRows, DUPLICATE_COLUMNS, LEVELS } from './duplicateRows.js';

const input = 'bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg';
const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';
const PAGE = 30;

export default function DuplicateSales({ apiFetch, range: startRange, onClose, onChanged, loadPdfLibs, bizName }) {
  const [range, setRange] = useState(startRange);
  const [data, setData] = useState(null);
  const [level, setLevel] = useState('certain');
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [marked, setMarked] = useState([]);   // pairs just marked, so it can be undone

  const load = async () => {
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/sales/duplicates?start=${range.start}&end=${range.end}`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not check.');
      setData(d); setLimit(PAGE);
      setLevel((l) => (l !== 'certain' && d.groups.some((g) => g.level === l) ? l : LEVELS.map(([k]) => k).find((k) => d.groups.some((g) => g.level === k)) || 'certain'));
    } catch { ui.alert('Network error.'); } finally { setBusy(false); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (what, pairs) => {
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/sales/duplicates/${what}`, { method: 'POST', body: JSON.stringify({ pairs }) })).json();
      if (!d.success) { ui.alert(d.error || 'Could not save.'); return false; }
      return true;
    } catch { ui.alert('Network error.'); return false; } finally { setBusy(false); }
  };
  const dismiss = async (g) => { if (await send('dismiss', g.pairs)) { setMarked(g.pairs); await load(); } };
  const undo = async () => { if (await send('restore', marked)) { setMarked([]); await load(); } };

  // Voids ONE sale, by the void that fits it: a receivable shows what it will do
  // first; anything else is the ordinary void.
  const voidOne = async (g, s) => {
    const left = g.sales.filter((x) => x._id !== s._id);
    if (s.collected > 0 || s.settled) return ui.alert(`${s.orderNumber} has a payment collected on it. Reverse that first, or void the other copy.`);
    const opening = s.status !== 'Completed';
    let effect = opening ? 'It is taken off the receivables list; nothing is posted.' : 'The sale is reversed in the books today.';
    setBusy(true);
    try {
      let plan = null;
      if (opening || s.owed > 0) {
        plan = await (await apiFetch(`/api/orders/${s._id}/void-receivable`)).json();
        if (!plan.success) return ui.alert(plan.error || 'It cannot be voided.');
        if (plan.kind === 'paid') effect = `Its ${formatPeso(s.total)} comes back out of ${plan.accounts.map((a) => a.name).join(', ')}.`;
      }
      if (s.tookStock) effect += ' The stock it took goes back on the shelf.';
      if (!(await ui.confirm({ title: `Void ${s.orderNumber} - ${formatPeso(s.total)}?`, confirmLabel: 'Void this one',
        message: `${s.customer} · ${formatDate(s.date)} · ${s.paymentMethod}\n\n${effect}\n\nKept: ${left.map((x) => `${x.orderNumber} (${formatPeso(x.total)})`).join(', ')}` }))) return;
      const reason = `Duplicate of ${left[0].orderNumber}`;
      const d = plan
        ? await (await apiFetch(`/api/orders/${s._id}/void-receivable`, { method: 'POST', body: JSON.stringify({ reason, confirmPaid: plan.kind === 'paid' }) })).json()
        : await (await apiFetch(`/api/orders/${s._id}/void`, { method: 'POST', body: JSON.stringify({ reason: 'Restock' }) })).json();
      if (!d.success) return ui.alert(d.error || 'Could not void it.');
      ui.toast(`${s.orderNumber} voided.`, { tone: 'success' });
      onChanged?.();
      await load();
    } catch { ui.alert('Network error - check whether it was voided before trying again.'); } finally { setBusy(false); }
  };

  const exportExcel = async () => {
    const XLSX = await loadXlsx(); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Duplicate sales check'], [`${data.start} to ${data.end}`], [`${data.checked} sales checked, ${data.salesTotal}`], [],
      ['Level', 'Groups', 'Extra copies', 'Amount', 'Of which still owed'], ...['certain', 'likely', 'possible'].map((k) => { const t = data.totals[k]; return [k, t.groups, t.sales, t.amount, t.owed]; })]), 'Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([DUPLICATE_COLUMNS, ...duplicateRows(data)]), 'Sales');
    XLSX.writeFile(wb, `Duplicate-sales_${data.start}_to_${data.end}.xlsx`);
  };
  const exportPdf = async () => {
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    doc.setFontSize(16); doc.text(`${bizName || ''} - Duplicate Sales Check`, 14, 14);
    doc.setFontSize(9); doc.text(`${data.start} to ${data.end}  ·  ${data.checked} sales checked`, 14, 20);
    autoTable(doc, { startY: 24, tableWidth: 150, head: [['Level', 'Groups', 'Extra copies', 'Amount', 'Still owed']], body: ['certain', 'likely', 'possible'].map((k) => { const t = data.totals[k]; return [k, t.groups, t.sales, t.amount.toFixed(2), t.owed.toFixed(2)]; }), styles: { fontSize: 8 } });
    autoTable(doc, { startY: doc.lastAutoTable.finalY + 6, head: [DUPLICATE_COLUMNS], body: duplicateRows(data).map((r) => r.map((v) => (typeof v === 'number' ? v.toLocaleString('en-PH') : v))), styles: { fontSize: 6, cellPadding: 1 }, rowPageBreak: 'avoid' });
    doc.save(`Duplicate-sales_${data.start}_to_${data.end}.pdf`);
  };

  const groups = !data ? [] : level === 'regular' ? data.regular : data.groups.filter((g) => g.level === level);
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex justify-center items-stretch sm:p-4" role="dialog" aria-modal="true" aria-label="Duplicate sales check">
      <div className="bg-surface w-full max-w-6xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden">
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 min-w-0 space-y-2">
            <h3 className="text-lg font-black text-fg">Duplicate sales check</h3>
            <div className="flex flex-wrap gap-2 items-center">
              <RangePresets value={range} onChange={(r) => setRange((p) => ({ ...p, ...r }))} onRun={load} />
              <input type="date" aria-label="From" className={input} value={range.start} max={range.end} onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
              <input type="date" aria-label="To" className={input} value={range.end} min={range.start} onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
              <button type="button" className={btn} onClick={load} disabled={busy}>{busy ? 'Checking…' : 'Check'}</button>
              {data && <><button type="button" className={btn} onClick={exportPdf}><Download size={12} className="inline mr-1" />PDF</button><button type="button" className={btn} onClick={exportExcel}><Download size={12} className="inline mr-1" />Excel</button></>}
              {marked.length > 0 && <button type="button" className={btn} onClick={undo} disabled={busy}>Undo &quot;not a duplicate&quot;</button>}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-3">
          {!data && <p className="text-fg/70 text-sm">{busy ? 'Checking…' : 'Pick a range and press Check.'}</p>}
          {data && (<>
            <p className="text-xs text-fg/75">{data.checked} sales checked, {formatPeso(data.salesTotal)} in all. Amounts below are the extra copies: what would be counted twice if they are duplicates.</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {LEVELS.map(([k, label, hint]) => {
                const t = data.totals[k];
                return (
                  <button key={k} type="button" title={hint} aria-pressed={level === k} onClick={() => { setLevel(k); setLimit(PAGE); }}
                    className={`text-left rounded-xl border p-3 ${level === k ? 'border-brand bg-brand/10' : 'border-white/10 bg-white/5'}`}>
                    <span className="block text-[11px] font-black uppercase text-fg/75">{label}</span>
                    <span className="block text-base font-black text-fg tabular-nums">{t ? formatPeso(t.amount) : data.regular.length}</span>
                    <span className="block text-[11px] text-fg/65">{t ? `${t.sales} extra in ${t.groups} group${t.groups === 1 ? '' : 's'} · ${formatPeso(t.owed)} still owed` : 'repeat orders, not counted'}</span>
                  </button>
                );
              })}
            </div>
            {groups.length === 0 && <p className="text-sm text-fg/75">None.</p>}
            {groups.slice(0, limit).map((g) => (
              <section key={g.pairs.join()} className="rounded-xl border border-white/10 p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex-1 text-xs text-fg/80">{g.why} · <b className="text-fg">{formatPeso(g.extra)}</b> extra</p>
                  <button type="button" className={btn} disabled={busy} onClick={() => dismiss(g)}>Not a duplicate</button>
                </div>
                <div className="grid sm:grid-cols-2 gap-2">
                  {g.sales.map((s) => (
                    <div key={s._id} className={`rounded-lg border p-2 text-xs space-y-1 ${s._id === g.keep ? 'border-green-500/40' : 'border-white/10'}`}>
                      <p className="flex justify-between gap-2"><b className="text-fg">{s.orderNumber}</b><b className="text-fg tabular-nums">{formatPeso(s.total)}</b></p>
                      <p className="text-fg/80">{s.customer} · {formatDate(s.date)} · {s.paymentMethod}{s.importRef ? ` · ref ${s.importRef}` : ''}</p>
                      <p className="text-fg/65">{s.source}, entered {formatDateTime(s.enteredAt)}{s.enteredBy ? ` by ${s.enteredBy}` : ''}{s.client ? '' : ' · no client account'}</p>
                      <p className="text-fg/75">{s.items.length ? s.items.join(', ') : 'No items'}</p>
                      <p className="text-fg/75">{s.tookStock ? 'Took stock' : 'Took no stock'}{s.collected > 0 ? ` · ${formatPeso(s.collected)} collected` : ''}{s.refunded > 0 ? ` · ${formatPeso(s.refunded)} refunded` : ''}{s.owed > 0 ? ` · ${formatPeso(s.owed)} owed` : ''}</p>
                      <div className="flex items-center justify-between">
                        <span className="text-success font-bold">{s._id === g.keep ? 'Suggested to keep' : ''}</span>
                        <button type="button" disabled={busy} onClick={() => voidOne(g, s)} className="px-3 py-1.5 rounded-lg bg-red-500/10 text-danger font-bold disabled:opacity-40">Void this one</button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            {groups.length > limit && <button type="button" className={btn} onClick={() => setLimit((n) => n + PAGE)}>Show more ({groups.length - limit})</button>}
          </>)}
        </div>
      </div>
    </div>
  );
}

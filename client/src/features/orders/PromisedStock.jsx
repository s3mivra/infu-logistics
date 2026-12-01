// The open orders keeping stock from clients, item by item.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import * as ui from '../../shared/ui';
import { formatDateTime } from '../../shared/dates.js';
import { formatPeso } from '../../shared/money.js';
import { todayStr } from '../../shared/businessDay.js';
import { loadXlsx } from '../../shared/xlsx';
import { arWorkbook } from '../ledger/arExcel.js';
import { promisedPdf } from './promisedPdf.js';
import { promisedShown, promisedSheets, STATES } from './promised.js';

const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';
const PAGE = 40;

export default function PromisedStock({ apiFetch, onClose, onOpenOrder, loadPdfLibs, bizName }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [show, setShow] = useState('unpaid');
  const [limit, setLimit] = useState(PAGE);
  const load = async () => {
    setBusy(true);
    try { const d = await (await apiFetch('/api/stock/promised')).json(); if (d.success) setData(d); else ui.alert(d.error || 'Could not load.'); }
    catch { ui.alert('Network error.'); } finally { setBusy(false); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = promisedShown(data?.items, { q, show });
  const exportPdf = async () => {
    if (!rows.length) return ui.alert('Nothing to print.');
    try {
      const today = todayStr();
      promisedPdf(await loadPdfLibs(), rows, { q, show }, { today, bizName }).save(`Blocking-stock-${today}.pdf`);
    } catch { ui.alert('Could not make the PDF.'); }
  };
  const exportExcel = async () => {
    if (!rows.length) return ui.alert('Nothing to export.');
    try {
      const XLSX = await loadXlsx(); const today = todayStr();
      XLSX.writeFile(arWorkbook(XLSX, promisedSheets(rows, { q, show }, today)), `Blocking-stock-${today}.xlsx`);
    } catch { ui.alert('Could not export.'); }
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex justify-center items-stretch sm:p-4" role="dialog" aria-modal="true" aria-label="Orders blocking stock">
      <div className="bg-surface w-full max-w-4xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden">
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 min-w-0 space-y-2">
            <h3 className="text-lg font-black text-fg">Orders blocking stock</h3>
            <p className="text-xs text-fg/75">What clients cannot order because it is promised here. Not paid yet is let go when it is cancelled, or {data?.hours || 24} hours after it was placed.</p>
            <div className="flex flex-wrap gap-2">
              <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Item, order or customer" aria-label="Search" className="flex-1 min-w-[160px] bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg" />
              <select value={show} onChange={(e) => { setShow(e.target.value); setLimit(PAGE); }} aria-label="Show" className="bg-surface border border-white/10 rounded-lg px-2 py-2 text-xs text-fg font-bold">
                <option value="unpaid">All unpaid</option><option value="sent unpaid">Sent, not fully paid</option><option value="all">All, paid too</option>
              </select>
              <button type="button" className={btn} onClick={load} disabled={busy}>{busy ? 'Loading…' : 'Refresh'}</button>
              <button type="button" className={btn} onClick={exportPdf} disabled={busy || !data}>PDF</button>
              <button type="button" className={btn} onClick={exportExcel} disabled={busy || !data}>Excel</button>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-3">
          {data && rows.length === 0 && <p className="py-8 text-center text-sm text-fg/75">{q ? 'Nothing matches.' : 'No open orders like this are blocking stock.'}</p>}
          {rows.slice(0, limit).map((i) => (
            <section key={i.invId} className="rounded-xl border border-white/10 p-3 space-y-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <p className="flex-1 min-w-[180px] text-sm font-black text-fg">{i.itemName}</p>
                <p className="text-xs text-fg/75 tabular-nums">{i.stock} in stock{i.held > 0 ? ` · ${i.held} reserved` : ''} · {i.promised} promised{i.shown !== i.promised ? ` (${i.shown} shown)` : ''} · <b className={i.left > 0 ? 'text-fg' : 'text-danger'}>clients can order {i.left}</b></p>
              </div>
              <div className="divide-y divide-white/5">
                {i.orders.map((o) => (
                  <div key={o._id} className="flex flex-wrap items-center gap-2 py-1.5 text-xs text-fg/85">
                    <b className="w-14 text-right tabular-nums text-fg">{o.qty}</b>
                    <span className="flex-1 min-w-[180px]">{o.billingNumber || o.orderNumber} · {o.customerName}{o.byClient ? ' (client order)' : ''}<br />
                      <span className="text-fg/65">{o.status} · {formatDateTime(o.createdAt)} · {o.paymentMethod} {formatPeso(o.total)}{o.freesAt ? ` · let go ${formatDateTime(o.freesAt)} at the latest` : ''}</span></span>
                    <span className={`font-bold ${o.state === 'paid' ? 'text-success' : 'text-warning'}`}>{STATES[o.state] || o.state}</span>
                    <button type="button" className={btn} onClick={() => onOpenOrder(o.orderNumber)}>Open</button>
                  </div>
                ))}
              </div>
            </section>
          ))}
          {rows.length > limit && <button type="button" className={btn} onClick={() => setLimit((n) => n + PAGE)}>Show more ({rows.length - limit})</button>}
        </div>
      </div>
    </div>
  );
}

import React from 'react';
import { formatDate } from '../../shared/dates.js';
import { Download, RefreshCw, ChevronDown, ChevronRight } from 'lucide-react';
import RangePresets from '../../shared/RangePresets';

import PagedRows from '../../shared/PagedRows';
import { refundedOf, netOf } from '../../shared/salesSummaryTable.js';
import { channelsShown, groupCollections, collectionSums } from './salesLayout.js';
// Sales, by order and by day.
// Moved out of LedgerTab.jsx as it was; it reads everything it needs from its props.
// Sold on account: owed, not paid. An older server counted it under E-Wallet
// (it has no `credit` field), so take it back out of E-Wallet there.
const creditOf = (r) => ['On Account', 'Credit', 'Charge', 'A/R'].reduce((t, m) => t + (Number(r?.methods?.[m]) || 0), 0);
// Checks: the server counts them under Cash; this report shows them apart.
export const checkOf = (r) => ['Check', 'Cheque'].reduce((t, m) => t + (Number(r?.methods?.[m]) || 0), 0);
export const creditPart = (r) => (r?.credit === undefined ? creditOf(r) : Number(r?.credit) || 0);
export const cashOnly = (r) => Math.max(0, (Number(r?.cash) || 0) - checkOf(r));
export const ewalletOnly = (r) => (r?.credit === undefined ? Math.max(0, (Number(r?.ewallet) || 0) - creditOf(r)) : Number(r?.ewallet) || 0);

// The payment columns, in order. One with nothing in it in the rows shown is
// left out (salesLayout.js), so a range of cash and credit reads as two columns.
const CHANNELS = [
  { key: 'cash', label: 'Cash', of: cashOnly },
  { key: 'check', label: 'Check', of: checkOf },
  { key: 'ewallet', label: 'E-Wallet', of: ewalletOnly },
  { key: 'bank', label: 'Bank', of: (r) => Number(r?.bank) || 0 },
  { key: 'delivery', label: 'Delivery', of: (r) => Number(r?.delivery) || 0 },
  { key: 'credit', label: 'Credit', of: creditOf, tone: 'text-warning', hint: 'Sold on account: owed, not yet paid' },
];
const btn = 'inline-flex items-center gap-1.5 bg-white/5 text-fg/85 hover:text-fg hover:bg-white/10 px-3 py-2 rounded-xl font-bold text-xs transition';
const field = 'bg-white/5 border border-white/10 rounded-xl px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand';

// Search by customer name, ID, order number or product: filters the orders,
// then (per-day view) rolls them up again, and the totals follow the filter.
const NUM = ['cash', 'ewallet', 'bank', 'delivery', 'credit', 'subtotal', 'total', 'refunded'];
const sumRows = (rows, base = {}) => rows.reduce((t, r) => {
  for (const k of NUM) t[k] = (t[k] || 0) + (Number(r[k]) || 0);
  for (const [m, a] of Object.entries(r.methods || {})) t.methods[m] = (t.methods[m] || 0) + a;
  t.count = (t.count || 0) + 1;
  return t;
}, { ...base, methods: {} });

// A long list a page at a time (PagedRows is for table bodies).
function PagedList({ items, render, size = 15 }) {
  const [n, setN] = React.useState(size);
  return (
    <>
      {items.slice(0, n).map(render)}
      {items.length > n && (
        <div className="px-3 py-2">
          <button type="button" onClick={() => setN(x => x + size)} className="text-xs font-bold text-brand-text hover:underline">
            Show {Math.min(size, items.length - n)} more of {items.length - n}
          </button>
        </div>
      )}
    </>
  );
}

export default function SalesByOrderTab({
  ledgerSubTab, salesView, salesViewTabs, sssRange, setSssRange, fetchSalesSummary, salesSourceSelect, salesSummary: fullSummary,
  exportSalesSummaryPDF, exportSssExcel, sssRows: allRows, money2, q, setQ, exportInventorySold, exportRange, openDuplicates,
}) {
  const needle = q.trim().toLowerCase();
  const { sssRows, salesSummary } = React.useMemo(() => {
    if (!needle || !fullSummary) return { sssRows: allRows, salesSummary: fullSummary };
    const hits = (fullSummary.rows || []).filter(r => [r.customerName, r.customerId, r.orderNumber, ...(r.items || [])]
      .some(v => String(v || '').toLowerCase().includes(needle)));
    let rows = hits;
    if (salesView === 'day') {
      const byDay = {};
      for (const r of hits) (byDay[new Date(r.date).toLocaleDateString('en-CA')] ||= []).push(r);
      rows = Object.values(byDay).map(g => sumRows(g, { date: g[0].date, orderNumber: null }))
        .sort((a, b) => new Date(a.date) - new Date(b.date));
    }
    return { sssRows: rows, salesSummary: { ...fullSummary, totals: sumRows(hits) } };
  }, [needle, fullSummary, allRows, salesView]);
  const hasRefunds = refundedOf(salesSummary?.totals) > 0.004;
  const t = salesSummary?.totals;
  const cols = channelsShown(sssRows || [], t, CHANNELS);
  const groups = React.useMemo(() => groupCollections(salesSummary?.collections || [], q), [salesSummary, q]);
  const sums = collectionSums(groups);
  const [open, setOpen] = React.useState(() => new Set());
  const toggle = (k) => setOpen((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  const credit = t ? creditOf(t) : 0;
  const cards = t ? [
    [hasRefunds ? 'Net sales' : 'Sales', hasRefunds ? netOf(t) : t.total, `${(sssRows || []).length} ${salesView === 'day' ? 'day(s)' : 'order(s)'}${needle ? ' matching' : ''}`, 'text-brand-text'],
    ['Paid at the sale', Math.max(0, (Number(t.total) || 0) - credit), 'Cash, check, e-wallet, bank, delivery', 'text-fg'],
    ['Sold on credit', credit, 'Owed, not yet paid', 'text-warning'],
    ['Collected on A/R', sums.total, `${sums.count} payment(s)${sums.onHand > 0 ? ` · ${money2(sums.onHand)} in checks on hand` : ''}`, 'text-success'],
  ] : [];
  return (
    <>
    {ledgerSubTab === 'salessummary' && (salesView === 'order' || salesView === 'day') && (
      <div className="bg-surface border border-white/10 rounded-2xl p-4 sm:p-5">
        <div className="mb-3">
          <h3 className="text-lg font-black text-fg">Sales</h3>
          <p className="text-fg/65 text-xs">{salesView === 'day' ? 'Completed sales per day, by how they were paid.' : 'Completed sales per order, by how they were paid.'}</p>
          {salesViewTabs()}
        </div>

        {/* What to show, then what to do with it. */}
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <RangePresets value={sssRange} onChange={r => setSssRange(p => ({ ...p, ...r }))} onRun={fetchSalesSummary} />
          <input type="date" aria-label="From" value={sssRange.start} max={sssRange.end || undefined} onChange={e => setSssRange(r => ({ ...r, start: e.target.value }))} className={field} />
          <span className="text-fg/70 text-xs font-bold">to</span>
          <input type="date" aria-label="To" value={sssRange.end} min={sssRange.start || undefined} onChange={e => setSssRange(r => ({ ...r, end: e.target.value }))} className={field} />
          {salesSourceSelect(fetchSalesSummary)}
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search customer, order or product…" aria-label="Search sales" className={`${field} flex-1 min-w-[180px]`} />
          <button onClick={fetchSalesSummary} className={btn}><RefreshCw size={12} /> Refresh</button>
        </div>
        <div className="flex flex-wrap items-center gap-2 mb-4">
          {salesSummary && <button onClick={() => exportSalesSummaryPDF(needle ? { summary: salesSummary, rows: sssRows, search: q.trim() } : undefined)} className={btn}><Download size={12} /> PDF</button>}
          {salesSummary && <button onClick={() => exportSssExcel(needle ? { summary: salesSummary, rows: sssRows, search: q.trim() } : undefined)} className={btn}><Download size={12} /> Excel</button>}
          <button onClick={exportInventorySold} title="The stock sold in this range, with its cost and SRP" className={btn}><Download size={12} /> Inventory sold</button>
          {openDuplicates && <button onClick={openDuplicates} title="Sales that may be entered twice in this range" className={btn}>Check duplicates</button>}
          {exportRange && ['pdf', 'excel'].map(kind => (
            <button key={kind} onClick={() => exportRange(kind)} title="Sales, inventory sold, collections, A/R, A/P, expenses and purchases for this range, in one file. All sales - the search does not apply."
              className="inline-flex items-center gap-1.5 bg-brand/10 text-brand-text hover:bg-brand/20 px-3 py-2 rounded-xl font-bold text-xs transition"><Download size={12} /> Gross Sales Profit Summary {kind === 'pdf' ? 'PDF' : 'Excel'}</button>
          ))}
        </div>

        {/* The figures that matter, before any table. */}
        {cards.length > 0 && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mb-4" data-testid="sales-cards">
            {cards.map(([label, value, hint, tone]) => (
              <div key={label} className="rounded-xl border border-white/10 bg-white/[0.03] p-3 min-w-0">
                <p className="text-[10px] font-black uppercase tracking-wider text-fg/70">{label}</p>
                <p className={`text-base sm:text-xl font-black tabular-nums break-all leading-tight ${tone}`}>{money2(value || 0)}</p>
                <p className="text-[11px] text-fg/65 leading-snug">{hint}</p>
              </div>
            ))}
          </div>
        )}

        {!sssRows || sssRows.length === 0 ? (
          <p className="text-fg/80 text-sm">{needle ? `No sales match "${q.trim()}".` : 'No completed sales in range. Press Refresh.'}</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-sm">
              <thead className="bg-white/[0.04]">
                <tr className="text-fg/75 text-[10px] font-black uppercase tracking-wider text-left">
                  <th className="py-2.5 px-3 whitespace-nowrap">Date</th>
                  <th className="py-2.5 px-3">{salesView === 'day' ? 'Orders' : 'Customer / order'}</th>
                  {cols.map(c => <th key={c.key} title={c.hint} className="py-2.5 px-3 text-right whitespace-nowrap">{c.label}</th>)}
                  <th className="py-2.5 px-3 text-right whitespace-nowrap" title="Before discount and delivery fee">Gross</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap" title="What was charged: after discount, with any delivery fee">After discount</th>
                  {hasRefunds && <><th className="py-2.5 px-3 text-right whitespace-nowrap" title="Refunded on these sales, whenever the refund was made">Refunded</th><th className="py-2.5 px-3 text-right whitespace-nowrap">Net</th></>}
                </tr>
              </thead>
              <tbody className="text-fg/85">
                <PagedRows items={sssRows} label="orders" render={(row, i) => {
                  const isDayRow = row.orderNumber == null;
                  return (
                  <tr key={i} className="border-t border-white/5 odd:bg-white/[0.015] hover:bg-white/[0.04]">
                    <td className="py-2 px-3 text-xs whitespace-nowrap text-fg/75">{row.date ? formatDate(row.date) : ''}</td>
                    {isDayRow ? <td className="py-2 px-3 text-xs tabular-nums">{row.count}</td> : (
                      <td className="py-2 px-3 min-w-[180px]">
                        <span className="block text-xs font-bold text-fg leading-tight">{row.customerName || 'Guest'}</span>
                        <span className="block text-[11px] font-mono text-fg/60 whitespace-nowrap">{row.orderNumber}</span>
                        {row.customerId && <span className="block text-[10px] font-mono text-fg/50 whitespace-nowrap">{row.customerId}</span>}
                      </td>
                    )}
                    {cols.map(c => { const v = c.of(row); return <td key={c.key} className={`py-2 px-3 text-right font-mono text-xs whitespace-nowrap ${c.tone || ''}`}>{v ? money2(v) : <span className="text-fg/25">-</span>}</td>; })}
                    <td className="py-2 px-3 text-right font-mono text-xs text-fg/65 whitespace-nowrap">{money2(row.subtotal || 0)}</td>
                    <td className="py-2 px-3 text-right font-mono text-xs font-bold text-fg whitespace-nowrap">{money2(row.total)}</td>
                    {hasRefunds && <><td className="py-2 px-3 text-right font-mono text-xs text-danger whitespace-nowrap">{refundedOf(row) ? `-${money2(refundedOf(row))}` : ''}</td><td className="py-2 px-3 text-right font-mono text-xs font-bold whitespace-nowrap">{money2(netOf(row))}</td></>}
                  </tr>
                  );
                }} />
              </tbody>
              {t && (
                <tfoot className="bg-white/[0.04]">
                  <tr className="font-black text-fg border-t-2 border-white/20 text-xs">
                    <td className="py-2.5 px-3" colSpan={2}>Totals</td>
                    {cols.map(c => <td key={c.key} className={`py-2.5 px-3 text-right font-mono whitespace-nowrap ${c.tone || ''}`}>{money2(c.of(t))}</td>)}
                    <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap">{money2(t.subtotal || 0)}</td>
                    <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap text-brand-text">{money2(t.total)}</td>
                    {hasRefunds && <><td className="py-2.5 px-3 text-right font-mono text-danger whitespace-nowrap">-{money2(refundedOf(t))}</td><td className="py-2.5 px-3 text-right font-mono text-brand-text whitespace-nowrap">{money2(netOf(t))}</td></>}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}

        {/* A/R collected in the same range, whatever day the sale was made:
            a sale on account shows above on its own day, the money for it here
            on the day it came in. One line per customer; open it for the payments. */}
        {salesSummary?.collections && (
          <section className="mt-6" aria-label="Collected on account">
            <div className="flex flex-wrap items-end justify-between gap-2 mb-2">
              <div className="min-w-0">
                <h4 className="text-sm font-black text-fg">Collected on account (A/R) in this range</h4>
                <p className="text-[11px] text-fg/65">Money that came in for sales made on credit, whatever day the sale was. Tap a customer to see the payments.</p>
              </div>
              {groups.length > 1 && (
                <div className="flex gap-2">
                  <button type="button" className={btn} onClick={() => setOpen(new Set(groups.map(g => g.customer)))}>Open all</button>
                  <button type="button" className={btn} onClick={() => setOpen(new Set())}>Close all</button>
                </div>
              )}
            </div>
            {sums.methods.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-3">
                {sums.methods.map(([m, a]) => <span key={m} className="text-[11px] font-bold rounded-full bg-white/5 border border-white/10 px-2.5 py-1 text-fg/85">{m} <span className="font-mono">{money2(a)}</span></span>)}
                {sums.onHand > 0 && <span className="text-[11px] font-bold rounded-full bg-amber-500/15 text-warning px-2.5 py-1">Checks on hand, not deposited <span className="font-mono">{money2(sums.onHand)}</span></span>}
              </div>
            )}
            {groups.length === 0 ? (
              <p className="text-xs text-fg/65">{needle ? `No collections match "${q.trim()}".` : 'No A/R payments were collected in this range.'}</p>
            ) : (
              <div className="rounded-xl border border-white/10 divide-y divide-white/10 overflow-hidden">
                <PagedList items={groups} render={(g) => {
                  const isOpen = open.has(g.customer);
                  return (
                    <div key={g.customer}>
                      <button type="button" onClick={() => toggle(g.customer)} aria-expanded={isOpen}
                        className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-white/[0.04]">
                        {isOpen ? <ChevronDown size={14} className="text-fg/60 shrink-0" /> : <ChevronRight size={14} className="text-fg/60 shrink-0" />}
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm font-bold text-fg truncate">{g.customer}</span>
                          <span className="block text-[11px] text-fg/60 truncate">{g.count} payment{g.count === 1 ? '' : 's'} · {g.methods.join(', ')}{g.onHand > 0 ? ` · ${money2(g.onHand)} check on hand` : ''}</span>
                        </span>
                        <span className="font-mono font-black text-sm text-fg tabular-nums whitespace-nowrap">{money2(g.amount)}</span>
                      </button>
                      {isOpen && (
                        <div className="overflow-x-auto bg-black/10">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-left text-[10px] uppercase tracking-wider text-fg/60">
                                <th className="py-1.5 px-3 pl-9">Collected</th><th className="py-1.5 px-3">Order</th><th className="py-1.5 px-3">Sale date</th><th className="py-1.5 px-3 text-right" title="Days from the sale to the payment">Days</th>
                                <th className="py-1.5 px-3">Paid by</th><th className="py-1.5 px-3">Check / reference</th><th className="py-1.5 px-3">Status</th><th className="py-1.5 px-3 text-right">Amount</th>
                              </tr>
                            </thead>
                            <tbody>
                              {g.payments.map((c, i) => {
                                const ref = c.checkNumber
                                  ? [`#${c.checkNumber}`, c.checkBank, c.checkDate ? `dated ${formatDate(c.checkDate)}` : ''].filter(Boolean).join(' · ')
                                  : (c.reference || '-');
                                return (
                                  <tr key={`${c.orderNumber}-${i}`} className="border-t border-white/5">
                                    <td className="py-1.5 px-3 pl-9 whitespace-nowrap">{formatDate(c.date)}</td>
                                    <td className="py-1.5 px-3 font-mono whitespace-nowrap">{c.orderNumber}</td>
                                    <td className="py-1.5 px-3 text-fg/70 whitespace-nowrap">{formatDate(c.saleDate)}</td>
                                    <td className="py-1.5 px-3 text-right text-fg/70 tabular-nums">{c.daysToPay == null ? '-' : c.daysToPay}</td>
                                    <td className="py-1.5 px-3 whitespace-nowrap">{c.method}</td>
                                    <td className="py-1.5 px-3 text-fg/70 min-w-[140px]">{ref}</td>
                                    <td className="py-1.5 px-3">{c.status && <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${c.undeposited ? 'bg-amber-500/15 text-warning' : 'bg-green-500/15 text-success'}`}>{c.status}</span>}</td>
                                    <td className="py-1.5 px-3 text-right font-mono font-bold whitespace-nowrap">{money2(c.amount)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                }} />
                <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-white/[0.04] font-black text-sm">
                  <span>Total collected{needle ? ' (matching)' : ''}</span>
                  <span className="font-mono text-brand-text tabular-nums">{money2(sums.total)}</span>
                </div>
              </div>
            )}
          </section>
        )}
        {/* Sales by market segment: the client's price tier; no account = walk-in. */}
        {salesSummary?.bySegment?.length > 0 && (
          <section className="mt-6" aria-label="Sales by market segment">
            <h4 className="text-sm font-black text-fg">Sales by market segment</h4>
            <p className="text-[11px] text-fg/65 mb-2">Each sale is counted under its client's price tier. Sales with no client account are Walk-in.</p>
            <div className="rounded-xl border border-white/10 overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-[10px] uppercase tracking-wider text-fg/60">
                  <th className="py-1.5 px-3">Segment</th><th className="py-1.5 px-3 text-right">Sales</th><th className="py-1.5 px-3 text-right">Total</th><th className="py-1.5 px-3 text-right">Share</th><th className="py-1.5 px-3 w-1/3"></th>
                </tr></thead>
                <tbody>
                  {salesSummary.bySegment.map((g) => (
                    <tr key={g.segment} className="border-t border-white/5">
                      <td className="py-1.5 px-3 font-bold">{g.segment}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{g.count}</td>
                      <td className="py-1.5 px-3 text-right font-mono font-bold whitespace-nowrap">{money2(g.total)}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{g.share}%</td>
                      <td className="py-1.5 px-3"><div className="h-2 rounded bg-white/10"><div className="h-2 rounded bg-brand" style={{ width: `${Math.min(100, g.share)}%` }} /></div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {/* Paid by Stock Transfer: stock sent to a branch. Not a sale, so it is
            kept out of the sales and totals above and listed here. */}
        {salesSummary?.transfers?.length > 0 && (
          <section className="mt-6" aria-label="Stock transfers">
            <h4 className="text-sm font-black text-fg">Stock transfers (not sales)</h4>
            <p className="text-[11px] text-fg/65 mb-2">Stock sent to branches: hub transfers (at cost) and sales paid by Stock Transfer. Not counted in the sales above.</p>
            <div className="rounded-xl border border-white/10 overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-[10px] uppercase tracking-wider text-fg/60">
                  <th className="py-1.5 px-3">Date</th><th className="py-1.5 px-3">Order / transfer</th><th className="py-1.5 px-3">Branch / customer</th><th className="py-1.5 px-3">Paid by</th><th className="py-1.5 px-3 text-right">At SRP</th><th className="py-1.5 px-3 text-right">At cost</th>
                </tr></thead>
                <tbody>
                  {salesSummary.transfers.map((t, i) => (
                    <tr key={`${t.orderNumber}-${i}`} className="border-t border-white/5">
                      <td className="py-1.5 px-3 whitespace-nowrap">{formatDate(t.date)}</td>
                      <td className="py-1.5 px-3 font-mono whitespace-nowrap">{t.orderNumber}</td>
                      <td className="py-1.5 px-3">{t.customerName}</td>
                      <td className="py-1.5 px-3 whitespace-nowrap">{t.method}</td>
                      <td className="py-1.5 px-3 text-right font-mono font-bold whitespace-nowrap">{t.srp == null ? '-' : money2(t.srp)}</td>
                      <td className="py-1.5 px-3 text-right font-mono whitespace-nowrap">{t.cost == null ? '-' : money2(t.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-white/[0.04] font-black text-sm">
                <span>Total stock transfers</span>
                <span className="font-mono tabular-nums text-right">At SRP {money2(salesSummary.transferTotals?.srp ?? salesSummary.transferTotals?.total ?? 0)} · At cost {money2(salesSummary.transferTotals?.cost || 0)}</span>
              </div>
            </div>
          </section>
        )}
      </div>
    )}
    </>
  );
}

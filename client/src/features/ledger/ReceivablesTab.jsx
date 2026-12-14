import BulkSettle from './BulkSettle.jsx';
import { formatDate } from '../../shared/dates.js';
import { Download } from 'lucide-react';
import { formatPeso } from '../../shared/money.js';
import RecordLink from '../../shared/RecordLink';
import Pager from '../../shared/Pager';
import { dateStr, todayStr } from '../../shared/businessDay.js';
import { useState } from 'react';
import CollectFromClient from './CollectFromClient';
import VoidedReceivables from './VoidedReceivables';
import LinkToClient from './LinkToClient';
import BatchReceivables from './BatchReceivables';
import { unpaidSheets, voidedSheets, arWorkbook } from './arExcel.js';
import { loadXlsx } from '../../shared/xlsx';
import { clientKey } from '../../shared/clientLink.js';

import * as ui from '../../shared/ui';
import PagedRows from '../../shared/PagedRows';
// Accounts receivable: what clients owe, and settling it.
// Moved out of LedgerTab.jsx as it was; it reads everything it needs from its props.
export default function ReceivablesTab({
  isSuperAdmin, clientAccounts = [], arShown = [], arFilters = [], ledgerSubTab, arOutstanding, exportArPDF, agingBuckets, arAgeing, can, apiFetch, fetchArOutstanding,
  fetchArAgeing, fetchERPData, arPage, openArHistory, setSettleModal, setSettleForm, todayLocal, openClientCredit,
  clientCreditModal, setClientCreditModal, peso, submitClientCredit,
  arSort = 'oldest', setArSort, arMethod = '', setArMethod, arMethods = [], arShownCount, arShownDue = 0,
  arQuery = '', setArQuery, arCustomer = '', setArCustomer, arCustomers = [],
}) {
  const [voidedTab, setVoidedTab] = useState(false);
  const [voidedQ, setVoidedQ] = useState('');   // the search the Voided list is showing
  const [openRows, setOpenRows] = useState(() => new Set());
  const showVoided = isSuperAdmin && voidedTab;
  const [bulkOpen, setBulkOpen] = useState(false);
  // The voided list, as searched: the same rows as its Excel, on A4 landscape.
  const exportVoidedPdf = async () => {
    try {
      const d = await (await apiFetch(`/api/finance/ar-voided?all=1&q=${encodeURIComponent(voidedQ)}`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not load the voided list.');
      if (!d.rows.length) return ui.alert('Nothing to export: nothing voided matches.');
      const [[, aoa]] = voidedSheets(d.rows, d.total, voidedQ, todayStr());
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
      const m = (n) => (typeof n === 'number' ? `P${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : String(n ?? ''));
      doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text('Voided receivables (not owed)', 10, 15);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.text(`As of ${todayStr()} - ${aoa[1][0]}`, 10, 21);
      const body = aoa.slice(4, -1).map((r) => r.map(m));
      autoTable(doc, { startY: 25, head: [aoa[3]], body, foot: [aoa[aoa.length - 1].map(m)],
        styles: { fontSize: 6.5 }, columnStyles: { 12: { halign: 'right' } }, margin: { left: 10, right: 10 } });
      doc.save(`Voided-receivables-${todayStr()}.pdf`);
    } catch { ui.alert('Could not make the PDF.'); }
  };
  // The unpaid list on screen, as filtered, on A4 landscape.
  const exportArPdf = async () => {
    if (showVoided) return exportVoidedPdf();
    if (!arShown.length) return ui.alert('Nothing to export: no unpaid sales match what you picked.');
    try {
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
      const m = (n) => `P${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const day = (x) => (x ? new Date(x).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
      const owed = arShown.reduce((t, o) => t + (Number(o.balance ?? o.total) || 0), 0);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text('Accounts Receivable', 14, 15);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      doc.text(`As of ${todayStr()} - ${arShown.length} unpaid sale(s)${arShown.length < arOutstanding.orders.length ? ` (filtered from ${arOutstanding.orders.length})` : ''} - still owed ${m(owed)}`, 14, 21);
      autoTable(doc, {
        startY: 25,
        head: [['Order', 'BIL no.', 'Date', 'Age', 'Client', 'Account', 'Payment', 'Due', 'Invoiced', 'Still owed']],
        body: arShown.map((o) => [o.orderNumber, o.billingNumber && o.billingNumber !== o.orderNumber ? o.billingNumber : '', day(o.createdAt),
          `${Math.floor((Date.now() - new Date(o.createdAt).getTime()) / 86400000)}d`, o.customerName || 'Walk-in',
          o.account ? `${o.account.name}${o.account.clientCode ? ` (${o.account.clientCode})` : ''}` : 'Not linked', o.paymentLabel || o.paymentMethod || '',
          o.arDueDate ? `${day(o.arDueDate)}${o.overdue ? ' OVERDUE' : ''}` : '', m(o.total), m(o.balance ?? o.total)]),
        foot: [['', '', '', '', '', '', '', '', 'Total', m(owed)]],
        styles: { fontSize: 7.5 }, columnStyles: { 8: { halign: 'right' }, 9: { halign: 'right' } }, margin: { left: 10, right: 10 },
      });
      doc.save(`Accounts-receivable-${todayStr()}.pdf`);
    } catch { ui.alert('Could not make the PDF.'); }
  };
  // The Excel of whichever list is on screen, as filtered.
  const exportArExcel = async () => {
    try {
      const today = todayStr();
      let sheets;
      if (showVoided) {
        const d = await (await apiFetch(`/api/finance/ar-voided?all=1&q=${encodeURIComponent(voidedQ)}`)).json();
        if (!d.success) return ui.alert(d.error || 'Could not load the voided list.');
        if (!d.rows.length) return ui.alert('Nothing to export: nothing voided matches.');
        sheets = voidedSheets(d.rows, d.total, voidedQ, today);
      } else {
        if (!arShown.length) return ui.alert('Nothing to export: no unpaid sales match what you picked.');
        sheets = unpaidSheets({ orders: arShown, filters: arFilters }, arOutstanding.orders.length, today);
      }
      const XLSX = await loadXlsx();
      XLSX.writeFile(arWorkbook(XLSX, sheets), `AR-${showVoided ? 'Voided' : 'Outstanding'}-${today}.xlsx`);
    } catch { ui.alert('Could not export.'); }
  };
  // Void a receivable: read what the row is, say what voiding it will do, ask
  // for a reason, then do it.
  const voidReceivable = async (o) => {
    try {
      const url = `/api/orders/${o._id}/void-receivable`;
      const plan = await (await apiFetch(url)).json();
      if (!plan.success) return ui.alert(plan.error || 'It cannot be voided.');
      const twins = plan.twins.length
        ? `Same customer and amount: ${plan.twins.map(t => `${t.orderNumber} (${formatDate(t.date)}${t.settled ? ', settled' : ''})`).join(', ')}.`
        : 'No other record has this customer and amount - check that it really is a duplicate.';
      const does = plan.kind === 'opening'
        ? 'A carried-in opening balance. It is taken off the list; nothing is posted, because the opening Accounts Receivable holds the total. If that total counted this twice too, correct it with a journal entry.'
        : plan.kind === 'paid'
          ? `NOT OWED: its money already went into ${plan.accounts.map(a => `${a.name} ${formatPeso(a.amount)}`).join(', ')}. Voiding takes it back out of there. Do this only if the SALE is a duplicate - do not void it just to clear this list.`
          : 'The sale is reversed in the books and the receivable goes with it.';
      const stock = plan.kind !== 'opening' && plan.stockBack ? ' Its stock goes back on the shelf.' : '';
      if (!(await ui.confirm({ title: `Void ${plan.orderNumber} - ${formatPeso(plan.total)}?`, message: `${plan.customer} · ${formatDate(plan.date)}\n\n${does}${stock}\n\n${twins}`, confirmLabel: 'Continue' }))) return;
      const reason = window.prompt(`Why is ${plan.orderNumber} being voided? (kept in the audit log)`, plan.twins.length ? `Duplicate of ${plan.twins[0].orderNumber}` : '');
      if (reason === null) return;
      if (!reason.trim()) return ui.alert('A reason is required.');
      const d = await (await apiFetch(url, { method: 'POST', body: JSON.stringify({ reason: reason.trim(), confirmPaid: plan.kind === 'paid' }) })).json();
      if (!d.success) return ui.alert(d.error || 'Could not void it.');
      ui.toast(`${plan.orderNumber} voided.`, { tone: 'success' });
      fetchArOutstanding(); fetchArAgeing?.(); fetchERPData?.();
    } catch { ui.alert('Network error - refresh and check before trying again.'); }
  };
  return (
    <>
    {(ledgerSubTab === 'ar' || ledgerSubTab === 'araap') && (
      <div className="bg-surface border border-white/10 rounded-2xl p-6 space-y-4 animate-fade-in">
        <div className="flex flex-wrap justify-between items-end gap-3 border-b border-white/10 pb-4">
          <div className="min-w-0">
            <h3 className="text-xl sm:text-2xl font-black text-fg">Accounts Receivable</h3>
            <p className="text-fg/65 text-xs font-bold uppercase tracking-widest mt-1">Non-Cash sales awaiting settlement (E-Wallet · Bank · Delivery)</p>
          </div>
          <div className="flex items-end gap-3 flex-wrap">
            <div className="text-right">
              <p className="text-fg/65 text-[10px] font-bold uppercase whitespace-nowrap">Total Outstanding</p>
              <p className="text-2xl sm:text-3xl text-brand-text font-black tabular-nums whitespace-nowrap">₱{arOutstanding.totalOutstanding.toFixed(2)}</p>
              {/* Related businesses apart from outside customers, when there are any. */}
              {arOutstanding.affiliateOutstanding > 0 && (
                <p className="text-[10px] text-fg/70 font-bold whitespace-nowrap mt-0.5">
                  Customers ₱{Number(arOutstanding.tradeOutstanding || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })} · Affiliates ₱{Number(arOutstanding.affiliateOutstanding).toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                </p>
              )}
            </div>
            {(showVoided || arOutstanding.orders.length > 0) && <button onClick={() => exportArPDF(showVoided ? { voided: true, q: voidedQ } : { orders: arShown, filters: arFilters })} className="flex items-center gap-2 bg-white/5 hover:bg-white/10 text-fg/65 hover:text-fg px-3 py-2 rounded-xl font-bold text-xs uppercase tracking-wider transition shrink-0"><Download size={12} /> PDF</button>}
            {isSuperAdmin && !showVoided && arOutstanding.orders.length > 0 && <button type="button" onClick={() => setBulkOpen(true)} title="Export the unpaid sales, fill in the payments, import and post them" className="flex items-center gap-2 bg-info/20 hover:bg-info/30 text-info px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition shrink-0">Settle from sheet</button>}
            {bulkOpen && <BulkSettle mode="ar" rows={arOutstanding.orders.filter(o => !o.stockTransfer)} apiFetch={apiFetch} onClose={() => setBulkOpen(false)} onDone={() => fetchArOutstanding()} />}
            {(showVoided || arOutstanding.orders.length > 0) && <button type="button" onClick={exportArExcel} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition shrink-0 shadow"><Download size={14} /> Export Excel</button>}
            {(showVoided || arOutstanding.orders.length > 0) && <button type="button" onClick={exportArPdf} className="flex items-center gap-2 bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition shrink-0 shadow"><Download size={14} /> Export PDF</button>}
          </div>
        </div>

        {/* Due from Affiliates / Branches: what each related business owes, stock transfers at cost. */}
        {!showVoided && arOutstanding.orders.some(o => o.affiliate) && (() => {
          const by = new Map();
          for (const o of arOutstanding.orders.filter(x => x.affiliate)) {
            const name = o.account?.name || o.customerName || 'Unnamed branch';
            const g = by.get(name) || { name, owed: 0, orders: [], transfers: 0, oldest: o.createdAt };
            g.owed += Number(o.balance ?? o.total) || 0; g.orders.push(o.orderNumber);
            if (o.stockTransfer) g.transfers++;
            if (new Date(o.createdAt) < new Date(g.oldest)) g.oldest = o.createdAt;
            by.set(name, g);
          }
          const groups = [...by.values()].sort((a, b) => b.owed - a.owed);
          const peso = (n) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          return (
            <div className="rounded-xl border border-info/30 bg-info/5 p-3">
              <div className="flex justify-between items-baseline gap-2 mb-2">
                <p className="text-xs font-black uppercase tracking-widest text-info">Due from Affiliates / Branches</p>
                <p className="text-sm font-black text-fg tabular-nums">{peso(groups.reduce((t, g) => t + g.owed, 0))}</p>
              </div>
              <div className="divide-y divide-white/5">
                {groups.map(g => (
                  <div key={g.name} className="flex justify-between items-start gap-3 py-1.5 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-fg break-words"><RecordLink kind="client" value={g.name} /></p>
                      <p className="text-fg/60 break-words">{g.orders.length} order(s){g.transfers ? ` · ${g.transfers} stock transfer(s), at cost` : ''} · oldest {Math.floor((Date.now() - new Date(g.oldest).getTime()) / 86400000)}d · {g.orders.join(', ')}</p>
                    </div>
                    <p className="font-black text-fg tabular-nums whitespace-nowrap">{peso(g.owed)}</p>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {/* AR Aging Summary */}
        {arOutstanding.orders.length > 0 && (() => {
          // Age on the unpaid remainder - a partly collected invoice
          // must not keep sitting in a bucket at its original value.
          const ab = agingBuckets(arOutstanding.orders, o => o.createdAt, o => (o.balance ?? o.total));
          const buckets = [
            { label: 'Current', sub: '0-30 days', amt: ab.c,    color: 'text-success',  bg: 'bg-green-500/10 border-green-500/20' },
            { label: '31-60',   sub: 'days',       amt: ab.d60,  color: 'text-warning', bg: 'bg-yellow-500/10 border-yellow-500/20' },
            { label: '61-90',   sub: 'days',       amt: ab.d90,  color: 'text-warning', bg: 'bg-orange-500/10 border-orange-500/20' },
            { label: '91+',     sub: 'days',       amt: ab.over, color: 'text-danger',    bg: 'bg-red-500/10 border-red-500/20' },
          ];
          return (
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))]">
              {buckets.map(b => (
                <div key={b.label} className={`rounded-xl border px-4 py-3 ${b.bg}`}>
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">{b.label} <span className="normal-case font-normal">{b.sub}</span></p>
                  <p className={`text-lg sm:text-xl font-black tabular-nums mt-1 whitespace-nowrap ${b.amt > 0 ? b.color : 'text-fg/65'}`}>₱{b.amt.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
                </div>
              ))}
            </div>
          );
        })()}

        {/* Per-client ageing - answers "who owes me, how old is it, and are
            they over their limit?" without leaving the tab. Server-computed
            so these buckets and the order-time credit gate share one rule set. */}
        {arAgeing?.clients?.length > 0 && (
          <div className="bg-surface border border-white/10 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <p className="text-[11px] font-black uppercase tracking-widest text-fg/65">Ageing by Client</p>
              {arAgeing.mode !== 'off' && (
                <span className="text-[10px] font-black uppercase tracking-widest bg-brand/15 border border-brand/30 text-brand-text px-2 py-1 rounded-full">
                  Limits: {arAgeing.mode.replace('_', ' ')}
                </span>
              )}
            </div>
            <table className="w-full text-sm block">

              <tbody className="block">
                <PagedRows items={arAgeing.clients} label="clients" render={row => {
                  const p2 = formatPeso;
                  // Only the ages that hold something, newest first.
                  const ages = [['Current', row.current, 'text-fg/70'], ['31-60 days', row.d31_60, 'text-warning'], ['61-90 days', row.d61_90, 'text-caution'], ['91+ days', row.d90_plus, 'text-red-500/80']].filter(([, v]) => v);
                  return (
                  <tr key={row.client} className={`flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-2.5 border-b border-white/5 ${row.overLimit ? 'bg-red-500/5' : ''}`}>
                    <td className="block flex-1 basis-[9rem] min-w-0 font-bold text-fg break-words">
                      <RecordLink kind="client" value={row.client} />
                      {row.overLimit && <span className="ml-2 text-[10px] font-black bg-red-700 text-white px-1.5 py-0.5 rounded uppercase">Over</span>}
                    </td>
                    <td className="block ml-auto text-right tabular-nums text-xs">
                      {ages.length === 0 ? <span className="text-fg/65">-</span> : ages.map(([label, v, tone]) => (
                        <span key={label} className={`block whitespace-nowrap ${tone}`}><span className="text-fg/65">{label}</span> {p2(v)}</span>
                      ))}
                    </td>
                    <td className="block ml-auto text-right whitespace-nowrap tabular-nums font-black text-fg"><span className="block text-[10px] font-black uppercase tracking-widest text-fg/65">Total</span>{p2(row.total)}</td>
                    <td className="block ml-auto text-right tabular-nums text-xs">
                      <span className="block text-[10px] font-black uppercase tracking-widest text-fg/65" title="Everything on account including orders still in flight - what the credit limit spends">Committed</span>
                      <span className="block whitespace-nowrap text-brand-text">{row.exposure ? p2(row.exposure) : '-'}</span>
                      {row.creditLimit === null || row.creditLimit === undefined ? (
                        <span className="block text-fg/65">No limit</span>
                      ) : (
                        <span className={`block whitespace-nowrap ${row.overLimit ? 'text-danger font-bold' : 'text-fg/65'}`}>
                          limit ₱{row.creditLimit.toLocaleString('en-PH')} · ₱{(row.available ?? 0).toLocaleString('en-PH')} left
                        </span>
                      )}
                    </td>
                  </tr>
                  );
                }} />
              </tbody>
            </table>
          </div>
        )}

        {can('ar.collect') && (
          <CollectFromClient apiFetch={apiFetch} orders={arOutstanding.orders}
            onDone={() => { fetchArOutstanding?.(); fetchArAgeing?.(); fetchERPData?.(); }} />
        )}
        {isSuperAdmin && <BatchReceivables apiFetch={apiFetch} onChanged={() => { fetchArOutstanding?.(); fetchArAgeing?.(); fetchERPData?.(); }} />}
        {isSuperAdmin && (
          <div className="flex gap-2" role="group" aria-label="Receivables list">
            {[[false, 'Unpaid'], [true, 'Voided']].map(([v, label]) => (
              <button key={label} type="button" aria-pressed={voidedTab === v} onClick={() => setVoidedTab(v)}
                className={`px-4 py-2 rounded-lg text-xs font-bold ${voidedTab === v ? 'bg-brand text-white' : 'bg-white/8 text-fg/85 hover:bg-white/15'}`}>{label}</button>
            ))}
          </div>
        )}
        {showVoided ? (
          <>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={exportArExcel} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider shadow"><Download size={14} /> Export voided to Excel</button>
            <button type="button" onClick={exportArPdf} className="flex items-center gap-2 bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider shadow"><Download size={14} /> Export voided to PDF</button>
          </div>
          <VoidedReceivables apiFetch={apiFetch} onSearched={setVoidedQ} onChanged={() => { fetchArOutstanding?.(); fetchArAgeing?.(); fetchERPData?.(); }} />
          </>
        ) : arOutstanding.orders.length === 0 ? (
          <div className="py-16 text-center text-fg/65 font-bold uppercase tracking-widest text-sm">No outstanding A/R </div>
        ) : (
          <div>
            {/* Order and narrow the list: oldest first by default (overdue longest). */}
            {setArSort && (
              <div className="flex flex-wrap items-center gap-2 mb-3">
                {setArQuery && (
                  <input type="search" value={arQuery} onChange={e => setArQuery(e.target.value)} data-testid="ar-search"
                    placeholder="Search customer or sale no." aria-label="Search customer or sale number"
                    className="flex-1 min-w-[180px] bg-surface border border-white/10 rounded-lg px-3 py-2 text-xs text-fg outline-none focus:border-brand/60" />
                )}
                {setArCustomer && (
                  <select value={arCustomer} onChange={e => setArCustomer(e.target.value)} aria-label="Customer" data-testid="ar-customer"
                    className="max-w-full bg-surface border border-white/10 rounded-lg px-3 py-2 text-xs text-fg font-bold outline-none focus:border-brand/60">
                    <option value="">All customers ({arCustomers.length})</option>
                    {arCustomers.map(c => (
                      <option key={c.key} value={c.key}>
                        {c.name}{c.linked ? '' : ' (not linked)'} · {c.count} unpaid · ₱{c.due.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </option>
                    ))}
                  </select>
                )}
                <select value={arSort} onChange={e => setArSort(e.target.value)} aria-label="Sort"
                  className="bg-surface border border-white/10 rounded-lg px-3 py-2 text-xs text-fg font-bold outline-none focus:border-brand/60">
                  <option value="oldest">Oldest to newest</option>
                  <option value="newest">Newest to oldest</option>
                  <option value="largest">Largest balance first</option>
                  <option value="smallest">Smallest balance first</option>
                </select>
                <select value={arMethod} onChange={e => setArMethod(e.target.value)} aria-label="Payment type"
                  className="bg-surface border border-white/10 rounded-lg px-3 py-2 text-xs text-fg font-bold outline-none focus:border-brand/60">
                  <option value="">All payment types</option>
                  {arMethods.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                {(arMethod || arCustomer || String(arQuery || '').trim()) && (
                  <span className="text-[11px] text-fg/65" data-testid="ar-shown">
                    {arShownCount} of {arOutstanding.orders.length} · ₱{Number(arShownDue).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} due
                    <button onClick={() => { setArMethod(''); setArCustomer?.(''); setArQuery?.(''); }} className="ml-2 underline hover:text-fg">clear</button>
                  </span>
                )}
              </div>
            )}
            {arShownCount === 0 && <p className="py-8 text-center text-fg/65 text-sm">No unpaid sales match{String(arQuery || '').trim() ? ` "${String(arQuery).trim()}"` : ''}{arMethod ? ` paid by ${arMethod}` : ''}. Already collected or voided ones are not listed here.</p>}
            <table className="w-full text-sm block">

              <tbody className="block">
                {arPage.pageItems.map(o => {
                  const days = Math.floor((Date.now() - new Date(o.createdAt).getTime()) / 86400000);
                  const ageBadge = days <= 30
                    ? 'bg-green-400/15 text-success'
                    : days <= 60 ? 'bg-yellow-500/15 text-warning'
                    : days <= 90 ? 'bg-orange-500/15 text-warning'
                    : 'bg-red-500/15 text-danger';
                  return (
                    <tr key={o._id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 border-b border-white/5 hover:bg-white/5 transition">
                      {/* A set width, so the client name below starts in the same place on every row. */}
                      <td className="block flex-none w-[10.5rem] min-w-0">
                        <RecordLink kind="order" value={o.orderNumber} className="block text-fg font-bold whitespace-nowrap" />
                        {o.billingNumber && o.billingNumber !== o.orderNumber && <span className="block text-[11px] text-fg/70 tabular-nums whitespace-nowrap">{o.billingNumber}</span>}
                        <span className="flex items-center gap-1.5 mt-1 text-xs text-fg/75 whitespace-nowrap">
                          {formatDate(o.createdAt)}
                          <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${ageBadge}`}>{days}d</span>
                        </span>
                      </td>
                      <td className="block flex-1 basis-[9rem] min-w-0">
                        <span className="block text-fg/80 break-words"><RecordLink kind="client" value={o.customerName} />{o.affiliate && <span className="ml-1.5 text-[10px] font-black uppercase tracking-wider text-fg/70 bg-white/5 border border-white/10 rounded px-1 py-0.5 align-middle">Affiliate</span>}</span>
                        <span className="inline-block mt-1 text-[10px] font-black uppercase tracking-wider bg-brand/20 text-brand-text px-2 py-0.5 rounded ">{o.paymentLabel || o.paymentMethod}</span>
                        {/* Amber when the sale is under another name than the account it is on. */}
                        {o.account?.name && (
                          <span className={`block mt-1 text-[11px] break-words ${clientKey(o.account.name) === clientKey(o.customerName) ? 'text-fg/70' : 'font-bold text-warning'}`}>
                            Account: <RecordLink kind="client" value={o.account.name} />{o.account.clientCode ? ` (${o.account.clientCode})` : ''}{clientKey(o.account.name) === clientKey(o.customerName) ? '' : ' - different name'}
                          </span>
                        )}
                        {/* Absent on an older server: no claim is made either way. */}
                        {o.account === null && <span className="block mt-1 text-[11px] font-bold text-warning">Not linked to a client account</span>}
                        {o.account === null && isSuperAdmin && (
                          <LinkToClient order={o} clients={clientAccounts} apiFetch={apiFetch}
                            onDone={() => { fetchArOutstanding?.(); fetchArAgeing?.(); fetchERPData?.(); }} />
                        )}
                        {o.source && (
                          <button type="button" aria-expanded={openRows.has(o._id)} onClick={() => setOpenRows((s) => { const n = new Set(s); if (!n.delete(o._id)) n.add(o._id); return n; })}
                            className="block mt-1 py-1 text-[11px] text-fg/80 font-bold underline underline-offset-2">
                            {openRows.has(o._id) ? 'Hide details' : `What is this? ${(o.items || []).length} item${(o.items || []).length === 1 ? '' : 's'} · ${o.source}`}
                          </button>
                        )}
                        {o.source && openRows.has(o._id) && (
                          <div className="mt-1 space-y-1 text-xs text-fg/85 break-words">
                            <p>{o.source}{o.importRef ? ` · ref ${o.importRef}` : ''}{o.billingNumber ? ` · ${o.billingNumber}` : ''}{o.cashier ? ` · entered by ${o.cashier}` : ''}</p>
                            {o.account && <p>On the account of {o.account.name}{o.account.clientCode ? ` (${o.account.clientCode})` : ''}</p>}
                            {o.account?._id && isSuperAdmin && !(o.paid > 0) && (
                              <LinkToClient order={o} clients={clientAccounts} apiFetch={apiFetch} move
                                onDone={() => { fetchArOutstanding?.(); fetchArAgeing?.(); fetchERPData?.(); }} />
                            )}
                            {o.account?._id && isSuperAdmin && o.paid > 0 && <p className="text-fg/70">To move it to another client, delete its collection first.</p>}
                            {o.orderNotes && <p>Note: {o.orderNotes}</p>}
                            {(o.items || []).length === 0 ? <p>No items recorded, only the amount.</p>
                              : <ul>{o.items.map((i, k) => <li key={k} className="tabular-nums">{i.quantity} x {i.name} at {formatPeso(i.price)}</li>)}</ul>}
                          </div>
                        )}
                        {o.arDueDate && (
                          o.overdue
                            ? <span className="block mt-1 text-[10px] font-black text-danger whitespace-nowrap">OVERDUE · due {formatDate(o.arDueDate)}</span>
                            : <span className="block mt-1 text-[10px] text-fg/65 whitespace-nowrap">due {formatDate(o.arDueDate)}</span>
                        )}
                      </td>
                      {/* Balance is what is still owed; invoiced is the
                          face value and never moves. Both are shown: a
                          client asking "what do I owe on invoice X" needs
                          the first, reconciling against the sale needs
                          the second. */}
                      <td className="block ml-auto text-right tabular-nums">
                        <span className="block text-fg font-black whitespace-nowrap" title="Still owed">₱{(o.balance ?? o.total).toFixed(2)}</span>
                        <span className="block text-[11px] text-fg/70 whitespace-nowrap">of ₱{o.total.toFixed(2)} invoiced</span>
                        {o.paid > 0 && (
                          <button onClick={() => openArHistory(o)} className="block ml-auto text-[11px] text-success font-bold hover:underline whitespace-nowrap" title="View payment history">
                            ₱{o.paid.toFixed(2)} collected{o.paymentCount > 1 ? ` (${o.paymentCount})` : ''}
                          </button>
                        )}
                      </td>
                      <td className="block ml-auto text-right">
                        {/* Recording a collection, or spending a client's credit on it,
                            is the owner's (the server allows only the superadmin), so
                            nobody else is shown buttons that can only be refused. */}
                        {can('ar.collect') ? (<>
                        <button onClick={() => {
                          let defaultMethod = 'Cash on Hand';
                          if (o.paymentMethod === 'Bank Transfer') defaultMethod = 'Bank Transfer';
                          else if (o.paymentMethod === 'Check') defaultMethod = 'Check';
                          else if (['GCash','Maya','Maribank','E-Wallet','Other E-Wallet','QR'].includes(o.paymentMethod)) defaultMethod = o.paymentMethod === 'Other E-Wallet' ? 'GCash' : o.paymentMethod;
                          else if (['Grab Delivery','Foodpanda','Manual Delivery'].includes(o.paymentMethod)) defaultMethod = 'Bank Transfer';
                          setSettleModal({ order: o });
                          // Default to collecting the REMAINDER, not the
                          // invoice face value - on a partly paid invoice
                          // the face value would be rejected as an overpayment.
                          // A sale tendered by check already captured the
                          // check number and date - carry them into the
                          // register rather than making someone read them
                          // off the paper a second time (and risk a typo
                          // that breaks the match).
                          const wasCheck = o.paymentMethod === 'Check';
                          setSettleForm({
                            amount: (o.balance ?? o.total).toFixed(2), paymentMethod: defaultMethod,
                            note: '', referenceNumber: '', collectedBy: '',
                            collectionDate: todayLocal(), depositDate: todayLocal(),
                            checkNumber: wasCheck ? (o.paymentReference || '') : '',
                            checkDate: wasCheck && o.paymentCheckDate ? dateStr(o.paymentCheckDate) : '',
                            checkBank: '', checkDrawer: '',
                          });
                        }}
                          className="bg-brand text-on-brand px-3 py-2 rounded-lg font-bold text-[10px] uppercase tracking-wider hover:bg-brand/90 transition min-h-[40px]">
                          {o.paid > 0 ? 'Collect' : 'Settle'}
                        </button>
                        {isSuperAdmin && !(o.paid > 0) && (
                          <button type="button" onClick={() => voidReceivable(o)} title="Remove it - a duplicate, or entered by mistake. You see what it will do first."
                            className="ml-1 min-h-[36px] px-3 py-1.5 rounded-lg bg-red-500/10 text-danger hover:bg-red-500/20 text-[11px] font-black uppercase">Void</button>
                        )}
                        {/* Stored credit from a past overpayment draws the
                            invoice down with no cash collected, so it is a
                            separate action from Settle/Collect. Only shown
                            when this client actually has credit sitting on
                            their account. */}
                        {o.clientCredit > 0 && (
                          <button
                            onClick={() => openClientCredit(o, Math.min(o.clientCredit, o.balance ?? o.total))}
                            title={`₱${o.clientCredit.toFixed(2)} credit available`}
                            className="block w-full mt-1 border border-emerald-500/40 text-success px-3 py-1.5 rounded-lg font-bold text-[10px] uppercase tracking-wider hover:bg-emerald-500/10 transition">
                            Use ₱{Math.min(o.clientCredit, o.balance ?? o.total).toFixed(2)} Credit
                          </button>
                        )}
                        </>) : (
                          <span className="text-fg/65 text-[10px]" title="The owner records payments received">Owner records</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pager {...arPage} label="orders" />

            {/* Applying stored credit posts to the ledger just like a cash
                collection does, so it collects the same reference and
                remarks rather than firing on a bare confirm. */}
            {clientCreditModal && (
              <div className="fixed inset-0 z-50 flex justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={() => setClientCreditModal(null)}>
                <div className="bg-sidebar-bg border border-white/10 rounded-2xl shadow-2xl w-full max-w-sm p-6 my-auto" onClick={e => e.stopPropagation()}>
                  <h2 className="font-black text-fg text-lg mb-1">Apply client credit</h2>
                  <p className="text-xs text-fg/75 mb-4">
                    {clientCreditModal.order.orderNumber} · {clientCreditModal.order.customerName}
                  </p>
                  <div className="text-[11px] text-success bg-emerald-500/10 border border-emerald-500/25 rounded-lg p-2.5 mb-4">
                    {peso(clientCreditModal.order.clientCredit)} credit available ·
                    {' '}{peso(clientCreditModal.order.balance ?? clientCreditModal.order.total)} still due.
                    No cash is collected.
                  </div>

                  <label className="text-[10px] text-fg/70 uppercase tracking-widest font-bold block mb-1.5">Amount</label>
                  <input type="number" step="0.01" min="0" value={clientCreditModal.amount}
                    onChange={e => setClientCreditModal(m => ({ ...m, amount: e.target.value }))}
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-fg mb-4 outline-none focus:border-brand" />

                  <label className="text-[10px] text-fg/70 uppercase tracking-widest font-bold block mb-1.5">Reference No.</label>
                  <input type="text" value={clientCreditModal.referenceNumber}
                    onChange={e => setClientCreditModal(m => ({ ...m, referenceNumber: e.target.value }))}
                    placeholder="Credit memo no., OR no..."
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-fg mb-4 outline-none focus:border-brand" />

                  <label className="text-[10px] text-fg/70 uppercase tracking-widest font-bold block mb-1.5">Remarks</label>
                  <textarea value={clientCreditModal.note} rows={2}
                    onChange={e => setClientCreditModal(m => ({ ...m, note: e.target.value }))}
                    placeholder="Why this credit is being applied here"
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-fg mb-5 outline-none focus:border-brand" />

                  <div className="flex gap-3">
                    <button onClick={() => setClientCreditModal(null)} disabled={clientCreditModal.busy}
                      className="flex-1 bg-white/5 hover:bg-white/10 text-fg/75 hover:text-fg font-bold py-2.5 rounded-xl transition text-sm">
                      Cancel
                    </button>
                    <button onClick={submitClientCredit} disabled={clientCreditModal.busy}
                      className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-white font-bold py-2.5 rounded-xl transition text-sm disabled:opacity-50">
                      {clientCreditModal.busy ? 'Applying…' : 'Apply Credit'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )}
    </>
  );
}

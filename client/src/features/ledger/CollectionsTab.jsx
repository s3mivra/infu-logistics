import { formatDate } from '../../shared/dates.js';
import { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import * as ui from '../../shared/ui';
import RecordLink from '../../shared/RecordLink';
import RangePresets from '../../shared/RangePresets';

import PagedRows from '../../shared/PagedRows';
import CollectFromClient from './CollectFromClient';
// The collection report and the check register.
// Moved out of LedgerTab.jsx as it was; it reads everything it needs from its props.
export default function CollectionsTab({
  ledgerSubTab, checkFilter, setCheckFilter, fetchChecks, checkRegister, actOnCheck, collRange, setCollRange,
  fetchCollectionReport, collectionReport, isSuperAdmin = false, apiFetch,
  canCollect = false, arOrders = [], onCollected,
}) {
  // The owner correcting a collection's dates: { key, collected, deposited }.
  const [dateEdit, setDateEdit] = useState(null);
  const saveDates = async (r) => {
    const d = await (await apiFetch(`/api/orders/${r.orderId}/ar-payments/${r.paymentId}/dates`, {
      method: 'PATCH', body: JSON.stringify({ collectionDate: dateEdit.collected, depositDate: dateEdit.deposited || null }),
    })).json();
    if (!d.success) return ui.alert(d.error || 'The dates were not changed.');
    ui.toast('Dates changed.', { tone: 'success' });
    setDateEdit(null);
    fetchCollectionReport?.();
  };
  const deleteCollection = async (r) => {
    if (!(await ui.confirm(`Delete this collection of ₱${Number(r.amount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}? Invoice ${r.orderNumber} will owe it again.`))) return;
    const d = await (await apiFetch(`/api/orders/${r.orderId}/ar-payments/${r.paymentId}`, { method: 'DELETE' })).json();
    if (!d.success) return ui.alert(d.error || 'The collection was not deleted.');
    ui.toast('Collection deleted - the invoice is unsettled.', { tone: 'success' });
    fetchCollectionReport?.(); fetchChecks?.(checkFilter);
  };
  const ymd = (d) => (d ? new Date(d).toLocaleDateString('en-CA') : '');
  return (
    <>
    {ledgerSubTab === 'collections' && (
      <div className="space-y-4 animate-fade-in">
        {/* New collection: one payment (cash, transfer or a check) from a
            client, spread over the sales they owe on. */}
        {canCollect && <CollectFromClient apiFetch={apiFetch} orders={arOrders} onDone={onCollected} />}
        {/* ── CHECK REGISTER ──────────────────────────────────────────
            A check is a promise of money, and the gap between taking one
            in and the bank honouring it is where receivables go wrong.
            Every check lives here through On Hand → Deposited → Cleared,
            or Bounced - which reverses the collection and reopens the
            invoice. */}
        <div className="bg-surface border border-white/10 rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap justify-between items-end gap-3 border-b border-white/10 pb-4">
            <div>
              <h3 className="text-xl font-black text-fg">Check Register</h3>
              <p className="text-fg/65 text-xs font-bold uppercase tracking-widest mt-1">Checks received against receivables</p>
            </div>
            <div className="flex items-end gap-2">
              <select value={checkFilter} onChange={e => { setCheckFilter(e.target.value); fetchChecks(e.target.value); }}
                className="bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg font-bold outline-none focus:border-brand/60">
                <option value="">All statuses</option>
                <option value="On Hand">On Hand</option>
                <option value="Deposited">Deposited</option>
                <option value="Cleared">Cleared</option>
                <option value="Bounced">Bounced</option>
              </select>
              <button onClick={() => fetchChecks(checkFilter)}
                className="bg-white/5 hover:bg-white/10 text-fg/65 px-4 py-2 rounded-xl font-bold text-xs uppercase tracking-wider transition min-h-[40px]">
                Refresh
              </button>
              <button onClick={() => checkRegisterPdf(checkRegister, checkFilter)} disabled={!checkRegister?.checks?.length}
                className="bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition min-h-[40px] shadow disabled:opacity-40">
                Export PDF
              </button>
              <button onClick={() => checkRegisterExcel(checkRegister, checkFilter)} disabled={!checkRegister?.checks?.length}
                className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition min-h-[40px] shadow disabled:opacity-40">
                Export Excel
              </button>
            </div>
          </div>

          {!checkRegister ? (
            <div className="py-12 text-center text-fg/75 font-bold uppercase tracking-widest text-sm">Loading check register…</div>
          ) : (
            <>
              <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))]">
                {/* On-hand checks whose date has arrived: money sitting in
                    a drawer that could be in the bank today. */}
                <div className="rounded-xl border border-green-500/20 bg-green-500/10 px-4 py-3">
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">Ready to Deposit</p>
                  <p className="text-xl font-black tabular-nums text-success">₱{checkRegister.summary.readyToDepositTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
                  <p className="text-[10px] text-fg/70 mt-0.5">{checkRegister.summary.readyToDepositCount} check(s)</p>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">Post-Dated</p>
                  <p className="text-xl font-black tabular-nums text-fg/70">₱{checkRegister.summary.postDatedTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
                  <p className="text-[10px] text-fg/70 mt-0.5">Not bankable yet</p>
                </div>
                <div className="rounded-xl border border-yellow-500/20 bg-yellow-500/10 px-4 py-3">
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">In Clearing</p>
                  <p className="text-xl font-black tabular-nums text-warning">₱{checkRegister.summary.inClearingTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
                  <p className="text-[10px] text-fg/70 mt-0.5">{checkRegister.summary.inClearingCount} with the bank</p>
                </div>
                <div className={`rounded-xl border px-4 py-3 ${checkRegister.summary.bouncedCount > 0 ? 'border-red-500/25 bg-red-500/10' : 'border-white/10 bg-white/5'}`}>
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">Bounced</p>
                  <p className={`text-xl font-black tabular-nums ${checkRegister.summary.bouncedCount > 0 ? 'text-danger' : 'text-fg/65'}`}>₱{checkRegister.summary.bouncedTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
                  <p className="text-[10px] text-fg/70 mt-0.5">{checkRegister.summary.bouncedCount} reversed</p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-fg/75 text-[10px] uppercase tracking-widest border-b border-white/10">
                      <th className="text-left py-2.5">Check No.</th>
                      <th className="text-left py-2.5">Bank / Drawer</th>
                      <th className="text-left py-2.5">Client</th>
                      <th className="text-left py-2.5">Invoice</th>
                      <th className="text-left py-2.5">Check Date</th>
                      <th className="text-right py-2.5">Amount</th>
                      <th className="text-left py-2.5 pl-3">Status</th>
                      <th className="text-right py-2.5">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    <PagedRows items={checkRegister.checks} label="checks" render={c => (
                      <tr key={c.paymentId} className={`border-b border-white/5 hover:bg-white/5 transition ${c.status === 'Bounced' ? 'bg-red-500/5' : ''}`}>
                        <td className="py-2.5 font-black text-fg tabular-nums">{c.checkNumber}</td>
                        <td className="py-2.5 text-fg/65 text-xs">
                          {c.checkBank || <span className="text-fg/65">-</span>}
                          {c.checkDrawer && <span className="block text-[10px] text-fg/70">{c.checkDrawer}</span>}
                        </td>
                        <td className="py-2.5 text-fg/70 text-xs"><RecordLink kind="client" value={c.client} /></td>
                        <td className="py-2.5 text-fg/75 text-xs">{c.orderNumber}{c.groupSize > 1 && <span className="block text-[10px] text-fg/65" title="This check paid several sales. Depositing, clearing or bouncing it does so for all of them.">one check, {c.groupSize} sales</span>}</td>
                        <td className="py-2.5 text-xs">
                          {c.checkDate ? (
                            <span className={c.postDated ? 'text-warning font-bold' : 'text-fg/65'}>
                              {formatDate(c.checkDate)}
                            </span>
                          ) : <span className="text-fg/65">-</span>}
                          {c.postDated && <span className="block text-[10px] text-warning">post-dated</span>}
                          {/* A check sitting with the bank for a week+ is
                              worth chasing. */}
                          {c.daysInClearing > 6 && <span className="block text-[10px] text-warning">{c.daysInClearing}d in clearing</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums font-black text-fg">₱{c.amount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</td>
                        <td className="py-2.5 pl-3">
                          <span className={`text-[10px] font-black px-2 py-1 rounded ${
                            c.status === 'Cleared' ? 'bg-green-500/15 text-success'
                            : c.status === 'Bounced' ? 'bg-red-500/15 text-danger'
                            : c.status === 'Deposited' ? 'bg-yellow-500/15 text-warning'
                            : 'bg-white/10 text-fg/65'}`}>{c.status}</span>
                          {c.status === 'Bounced' && c.bounceReason && (
                            <span className="block text-[10px] text-danger italic mt-0.5 max-w-[160px]">{c.bounceReason}</span>
                          )}
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="flex gap-1 justify-end">
                            {c.status === 'On Hand' && (
                              <button
                                onClick={() => actOnCheck(c, 'deposit')}
                                disabled={c.postDated}
                                title={c.postDated ? `Cannot be deposited before ${formatDate(c.checkDate)}` : 'Mark as handed to the bank'}
                                className="text-[10px] font-bold uppercase px-2 py-1 rounded bg-white/8 text-fg/65 hover:bg-white/15 disabled:opacity-30 disabled:cursor-not-allowed min-h-[28px]">
                                Deposit
                              </button>
                            )}
                            {['On Hand', 'Deposited'].includes(c.status) && (
                              <>
                                <button onClick={() => actOnCheck(c, 'clear')} title="The bank honoured it"
                                  className="text-[10px] font-bold uppercase px-2 py-1 rounded bg-green-500/15 text-success hover:bg-green-500/25 min-h-[28px]">
                                  Clear
                                </button>
                                <button onClick={() => actOnCheck(c, 'bounce')} title="Reverses the collection - the invoice reopens"
                                  className="text-[10px] font-bold uppercase px-2 py-1 rounded bg-red-500/10 text-danger hover:bg-red-500/20 min-h-[28px]">
                                  Bounce
                                </button>
                              </>
                            )}
                            {c.status === 'Cleared' && (
                              <button onClick={() => actOnCheck(c, 'bounce')} title="Bank reversed a cleared check"
                                className="text-[10px] font-bold uppercase px-2 py-1 rounded bg-white/5 text-fg/70 hover:bg-red-500/15 hover:text-danger min-h-[28px]">
                                Reverse
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )} />
                  </tbody>
                </table>
                {!checkRegister.checks.length && (
                  <div className="py-12 text-center text-fg/75 font-bold uppercase tracking-widest text-sm">
                    {checkFilter ? `No ${checkFilter.toLowerCase()} checks` : 'No checks received yet'}
                  </div>
                )}
              </div>
            </>
          )}
        </div>


      <div className="bg-surface border border-white/10 rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap justify-between items-end gap-3 border-b border-white/10 pb-4">
          <div>
            <h3 className="text-2xl font-black text-fg">Collection Report</h3>
            <p className="text-fg/65 text-xs font-bold uppercase tracking-widest mt-1">Payments received against receivables</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <RangePresets value={collRange} onChange={r => setCollRange(p => ({ ...p, ...r }))} onRun={fetchCollectionReport} />
            <div>
              <label className="text-[10px] text-fg/70 font-bold uppercase block mb-1">From</label>
              <input type="date" value={collRange.start} onChange={e => setCollRange({ ...collRange, start: e.target.value })}
                className="bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg font-bold outline-none focus:border-brand/60" />
            </div>
            <div>
              <label className="text-[10px] text-fg/70 font-bold uppercase block mb-1">To</label>
              <input type="date" value={collRange.end} onChange={e => setCollRange({ ...collRange, end: e.target.value })}
                className="bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg font-bold outline-none focus:border-brand/60" />
            </div>
            {/* Which date the range is read on. Collection basis = what
                the collectors took in; deposit basis = what reached the
                bank, i.e. the figure that ties to a bank statement. */}
            <div>
              <label className="text-[10px] text-fg/70 font-bold uppercase block mb-1">Date Basis</label>
              <select value={collRange.basis} onChange={e => setCollRange({ ...collRange, basis: e.target.value })}
                className="bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg font-bold outline-none focus:border-brand/60">
                <option value="collection">Collection date</option>
                <option value="deposit">Deposit date</option>
              </select>
            </div>
            <button onClick={fetchCollectionReport}
              className="bg-brand text-on-brand px-4 py-2 rounded-xl font-bold text-xs uppercase tracking-wider hover:bg-brand/90 transition min-h-[40px]">
              Run
            </button>
            <button onClick={() => collectionPdf(collectionReport, collRange)} disabled={!collectionReport}
              className="bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition min-h-[40px] shadow disabled:opacity-40">
              Export PDF
            </button>
            <button onClick={() => collectionExcel(collectionReport, collRange)} disabled={!collectionReport}
              className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider transition min-h-[40px] shadow disabled:opacity-40">
              Export Excel
            </button>
          </div>
        </div>

        {!collectionReport ? (
          <div className="py-16 text-center text-fg/75 font-bold uppercase tracking-widest text-sm">Pick a range and run the report</div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-green-500/10 border border-green-500/20 rounded-xl px-4 py-3">
                <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">Total Collected</p>
                <p className="text-2xl font-black tabular-nums text-success">₱{collectionReport.totalCollected.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="bg-white/5 border border-white/10 rounded-xl px-4 py-3">
                <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">Collections</p>
                <p className="text-2xl font-black tabular-nums text-fg">{collectionReport.count}</p>
              </div>
              {/* Money taken in but not yet banked. This gap is exactly
                  where cash goes missing, so it gets its own tile. */}
              <div className={`rounded-xl px-4 py-3 border ${collectionReport.undepositedTotal > 0 ? 'bg-yellow-500/10 border-yellow-500/25' : 'bg-white/5 border-white/10'}`}>
                <p className="text-[10px] font-black uppercase tracking-widest text-fg/65">Not Yet Deposited</p>
                <p className={`text-2xl font-black tabular-nums ${collectionReport.undepositedTotal > 0 ? 'text-warning' : 'text-fg/65'}`}>₱{collectionReport.undepositedTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
              </div>
            </div>

            <div className="grid md:grid-cols-3 gap-3">
              {[
                ['By Client', collectionReport.byClient, 'client'],
                ['By Account', collectionReport.byMethod, 'method'],
                ['By Collector', collectionReport.byCollector, 'collector'],
              ].map(([label, list, key]) => (
                <div key={label} className="bg-page-bg/40 border border-white/10 rounded-xl overflow-hidden">
                  <p className="text-[11px] font-black uppercase tracking-widest text-fg/65 px-4 py-2.5 border-b border-white/10">{label}</p>
                  <table className="w-full text-sm">
                    <tbody>
                      {list.slice(0, 8).map(r => (
                        <tr key={r[key]} className="border-b border-white/5">
                          <td className="py-2 px-4 text-fg/70 truncate max-w-[140px]">{r[key]}</td>
                          <td className="py-2 px-4 text-right tabular-nums font-bold text-fg">₱{r.amount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</td>
                        </tr>
                      ))}
                      {!list.length && <tr><td className="py-4 px-4 text-fg/65 text-xs">None</td></tr>}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-fg/75 text-[10px] uppercase tracking-widest border-b border-white/10">
                    <th className="text-left py-2.5">Collected</th>
                    <th className="text-left py-2.5">Deposited</th>
                    <th className="text-left py-2.5">Invoice</th>
                    <th className="text-left py-2.5">Client</th>
                    <th className="text-left py-2.5">To</th>
                    <th className="text-left py-2.5">Reference</th>
                    <th className="text-right py-2.5">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <PagedRows items={collectionReport.collections} label="collections" render={(r, idx) => (
                    <tr key={`${r.orderId}-${idx}`} className="border-b border-white/5 hover:bg-white/5 transition">
                      {dateEdit?.key === `${r.orderId}-${r.paymentId}` ? (
                        <td className="py-2 text-xs" colSpan={2}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input type="date" value={dateEdit.collected} onChange={e => setDateEdit(x => ({ ...x, collected: e.target.value }))} aria-label="Collected on"
                              className="bg-page-bg border border-white/15 rounded px-2 py-1 text-xs text-fg" />
                            <input type="date" value={dateEdit.deposited} onChange={e => setDateEdit(x => ({ ...x, deposited: e.target.value }))} aria-label="Deposited on (blank = not yet)"
                              className="bg-page-bg border border-white/15 rounded px-2 py-1 text-xs text-fg" />
                            <button onClick={() => saveDates(r)} className="bg-brand text-on-brand px-2 py-1 rounded text-[10px] font-black uppercase">Save</button>
                            <button onClick={() => setDateEdit(null)} className="text-fg/65 text-[10px] underline">Cancel</button>
                          </div>
                        </td>
                      ) : (<>
                      <td className="py-2.5 text-fg/70 text-xs">
                        {formatDate(r.collectionDate)}
                        {isSuperAdmin && r.paymentId && (
                          <button onClick={() => setDateEdit({ key: `${r.orderId}-${r.paymentId}`, collected: ymd(r.collectionDate), deposited: ymd(r.depositDate) })}
                            title="Change the collected / deposited dates" aria-label="Edit dates" className="ml-1.5 text-fg/50 hover:text-fg align-middle"><Pencil size={11} /></button>
                        )}
                        {isSuperAdmin && r.paymentId && <button type="button" onClick={() => deleteCollection(r)} title="Delete this collection: the invoice owes it again" aria-label="Delete collection" className="ml-1.5 text-danger/70 hover:text-danger align-middle"><Trash2 size={11} /></button>}
                        {r.collectedBy && <span className="block text-[10px] text-fg/70">by {r.collectedBy}</span>}
                      </td>
                      <td className="py-2.5 text-xs">
                        {r.depositDate
                          ? <span className="text-fg/70">{formatDate(r.depositDate)}</span>
                          : <span className="text-[10px] font-black px-2 py-1 rounded bg-yellow-500/15 text-warning">IN TRANSIT</span>}
                        {r.floatDays > 0 && <span className="block text-[10px] text-warning">+{r.floatDays}d float</span>}
                      </td>
                      </>)}
                      <td className="py-2.5 text-fg font-bold"><RecordLink kind="order" value={r.orderNumber} />{r.billingNumber && r.billingNumber !== r.orderNumber && <span className="block text-[10px] font-normal text-fg/65">{r.billingNumber}</span>}</td>
                      <td className="py-2.5 text-fg/70"><RecordLink kind="client" value={r.client} /></td>
                      <td className="py-2.5"><span className="text-[10px] font-black uppercase tracking-wider bg-brand/15 text-brand-text px-2 py-1 rounded">{r.depositedTo || '-'}</span></td>
                      <td className="py-2.5 text-fg/75 text-xs">
                        {r.referenceNumber || <span className="text-fg/65">-</span>}
                        {r.note && <span className="block text-[10px] text-fg/65 italic">{r.note}</span>}
                      </td>
                      <td className="py-2.5 text-right tabular-nums font-black text-success">₱{r.amount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</td>
                    </tr>
                  )} />
                </tbody>
              </table>
              {!collectionReport.collections.length && <div className="py-16 text-center text-fg/75 font-bold uppercase tracking-widest text-sm">No collections in this range</div>}
            </div>
          </>
        )}
      </div>
      </div>
    )}
    </>
  );
}

// The report as run, on A4: totals, the three breakdowns and every collection.
async function collectionPdf(rep, range) {
  if (!rep) return;
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const m = (n) => `P${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const d = (x) => (x ? new Date(x).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text('Collection Report', 14, 16);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(`${range.start} to ${range.end} - by ${range.basis === 'deposit' ? 'deposit' : 'collection'} date`, 14, 22);
  doc.text(`Total collected ${m(rep.totalCollected)}   Collections ${rep.count}   Not yet deposited ${m(rep.undepositedTotal)}`, 14, 28);
  let y = 33;
  for (const [title, list, key] of [['By client', rep.byClient, 'client'], ['By account', rep.byMethod, 'method'], ['By collector', rep.byCollector, 'collector']]) {
    autoTable(doc, { startY: y, head: [[title, 'Amount']], body: (list || []).map((r) => [r[key] || '-', m(r.amount)]), styles: { fontSize: 8 }, columnStyles: { 1: { halign: 'right' } }, margin: { left: 14, right: 14 } });
    y = doc.lastAutoTable.finalY + 4;
  }
  autoTable(doc, {
    startY: y,
    head: [['Collected', 'Deposited', 'Invoice', 'Client', 'To', 'Reference', 'Amount']],
    body: (rep.collections || []).map((r) => [d(r.collectionDate), r.depositDate ? d(r.depositDate) : 'In transit', [r.orderNumber, r.billingNumber && r.billingNumber !== r.orderNumber ? r.billingNumber : ''].filter(Boolean).join(' / '), r.client || '', r.depositedTo || '-', r.referenceNumber || '-', m(r.amount)]),
    foot: [['', '', '', '', '', 'Total', m(rep.totalCollected)]],
    styles: { fontSize: 7.5 }, columnStyles: { 6: { halign: 'right' } }, margin: { left: 14, right: 14 },
  });
  doc.save(`Collection-report-${range.start}-to-${range.end}.pdf`);
}

// The same report as a workbook: every collection, then the three breakdowns.
async function collectionExcel(rep, range) {
  if (!rep) return;
  const XLSX = await import('xlsx');
  const d = (x) => (x ? new Date(x).toISOString().slice(0, 10) : '');
  const rows = (rep.collections || []).map((r) => ({
    Collected: d(r.collectionDate), Deposited: r.depositDate ? d(r.depositDate) : 'In transit',
    Invoice: r.orderNumber || '', 'BIL number': r.billingNumber && r.billingNumber !== r.orderNumber ? r.billingNumber : '',
    Client: r.client || '', To: r.depositedTo || '', Reference: r.referenceNumber || '', Note: r.note || '',
    'Collected by': r.collectedBy || '', Amount: Number(r.amount) || 0,
  }));
  rows.push({ Reference: 'Total', Amount: Number(rep.totalCollected) || 0 });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Collections');
  const sum = [
    { Item: 'Period', Value: `${range.start} to ${range.end}` },
    { Item: 'Date basis', Value: range.basis === 'deposit' ? 'Deposit date' : 'Collection date' },
    { Item: 'Total collected', Value: Number(rep.totalCollected) || 0 },
    { Item: 'Collections', Value: rep.count },
    { Item: 'Not yet deposited', Value: Number(rep.undepositedTotal) || 0 },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sum), 'Summary');
  for (const [name, list, key] of [['By client', rep.byClient, 'client'], ['By account', rep.byMethod, 'method'], ['By collector', rep.byCollector, 'collector']]) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((list || []).map((r) => ({ [name.slice(3)]: r[key] || '-', Amount: Number(r.amount) || 0 }))), name);
  }
  XLSX.writeFile(wb, `Collection-report-${range.start}-to-${range.end}.xlsx`);
}

// The check register as shown (with its status filter), on A4 landscape.
async function checkRegisterPdf(reg, filter) {
  if (!reg?.checks?.length) return;
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  const m = (n) => `P${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const d = (x) => (x ? new Date(x).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const today = new Date().toLocaleDateString('en-CA');
  const s = reg.summary || {};
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text('Check Register', 10, 15);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(`As of ${today} - ${filter || 'All statuses'} - ${reg.checks.length} check(s)`, 10, 21);
  doc.text(`Ready to deposit ${m(s.readyToDepositTotal)} (${s.readyToDepositCount || 0})   Post-dated ${m(s.postDatedTotal)}   In clearing ${m(s.inClearingTotal)} (${s.inClearingCount || 0})   Bounced ${m(s.bouncedTotal)} (${s.bouncedCount || 0})`, 10, 26);
  const total = reg.checks.reduce((t, c) => t + (Number(c.amount) || 0), 0);
  autoTable(doc, {
    startY: 30,
    head: [['Check no.', 'Bank', 'Drawer', 'Client', 'Invoice', 'Check date', 'Amount', 'Status', 'Note']],
    body: reg.checks.map((c) => [c.checkNumber || '', c.checkBank || '', c.checkDrawer || '', c.client || '',
      `${c.orderNumber || ''}${c.groupSize > 1 ? ` (one check, ${c.groupSize} sales)` : ''}`,
      `${d(c.checkDate)}${c.postDated ? ' post-dated' : ''}`, m(c.amount), c.status || '',
      c.status === 'Bounced' ? (c.bounceReason || '') : c.daysInClearing > 6 ? `${c.daysInClearing}d in clearing` : '']),
    foot: [['', '', '', '', '', 'Total', m(total), '', '']],
    styles: { fontSize: 7.5 }, columnStyles: { 6: { halign: 'right' } }, margin: { left: 10, right: 10 },
  });
  doc.save(`Check-register-${today}.pdf`);
}

// The check register as shown (with its status filter), as a workbook.
async function checkRegisterExcel(reg, filter) {
  if (!reg?.checks?.length) return;
  const XLSX = await import('xlsx');
  const d = (x) => (x ? new Date(x).toLocaleDateString('en-CA') : '');
  const today = new Date().toLocaleDateString('en-CA');
  const s = reg.summary || {};
  const total = reg.checks.reduce((t, c) => t + (Number(c.amount) || 0), 0);
  const aoa = [
    ['Check Register', today], [filter || 'All statuses', `${reg.checks.length} check(s)`],
    ['Ready to deposit', Number(s.readyToDepositTotal) || 0, 'Post-dated', Number(s.postDatedTotal) || 0, 'In clearing', Number(s.inClearingTotal) || 0, 'Bounced', Number(s.bouncedTotal) || 0],
    [],
    ['Check no.', 'Bank', 'Drawer', 'Client', 'Invoice', 'Sales on this check', 'Check date', 'Post-dated', 'Amount', 'Status', 'Days in clearing', 'Bounce reason'],
    ...reg.checks.map((c) => [c.checkNumber || '', c.checkBank || '', c.checkDrawer || '', c.client || '', c.orderNumber || '', c.groupSize || 1,
      d(c.checkDate), c.postDated ? 'Yes' : '', Number(c.amount) || 0, c.status || '', c.daysInClearing || '', c.bounceReason || '']),
    ['Total', '', '', '', '', '', '', '', total],
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Checks');
  XLSX.writeFile(wb, `Check-register-${today}.xlsx`);
}

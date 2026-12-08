// Where the A/R and A/P lists and the ledger part: the gap split by sale and
// bill, and by the kind of entry that moved the account. Reads only.
import { useEffect, useState } from 'react';
import { X, Download } from 'lucide-react';
import { formatDate } from '../../shared/dates.js';
import { loadXlsx } from '../../shared/xlsx';

const peso = (n) => `${Number(n) < 0 ? '-' : ''}₱${Math.abs(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const th = 'text-left py-1.5 pr-3 text-[10px] uppercase tracking-wider text-fg/60 font-black';
const td = 'py-1.5 pr-3 align-top';
const num = 'py-1.5 pr-3 text-right tabular-nums whitespace-nowrap align-top';

export default function BooksGap({ apiFetch, which = 'ar', onClose }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    apiFetch('/api/reports/books-gap').then((r) => r.json()).then((x) => setD(x.success ? x : { error: x.error || 'Could not load.' })).catch(() => setD({ error: 'Network error' }));
  }, [apiFetch]);

  const excel = async () => {
    const XLSX = await loadXlsx(); const wb = XLSX.utils.book_new();
    const add = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
    add('AR by source', [['Source', 'Sales off', 'Never posted', 'Gap'], ...d.ar.bySource.map((b) => [b.source, b.sales, b.neverPosted, b.gap])]);
    add('AR sales', [['Order', 'Customer', 'Date', 'Source', 'Paid by', 'List owes', 'Ledger holds', 'Gap', 'Entries'], ...d.ar.sales.map((x) => [x.orderNumber, x.customer, formatDate(x.date), x.source, x.method, x.list, x.ledger, x.gap, x.entries.join(', ')])]);
    add('AR other entries', [['Kind', 'Entries', 'Net in A/R', 'Example', 'Description'], ...d.ar.other.map((b) => [b.kind, b.entries, b.net, b.sample, b.description])]);
    add('AP not posted', [['Bill', 'Supplier', 'Date', 'Status', 'Unpaid', 'Entry'], ...d.ap.notPosted.map((b) => [b.billNumber, b.supplier, formatDate(b.date), b.status, b.unpaid, b.journalEntryRef])]);
    add('AP by kind', [['Kind', 'Entries', 'Net in A/P', 'Example', 'Description'], ...d.ap.byKind.map((b) => [b.kind, b.entries, b.net, b.sample, b.description])]);
    XLSX.writeFile(wb, 'Books-Gap.xlsx');
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Find the gap" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-5xl max-h-[90vh] flex flex-col">
        <div className="flex items-center gap-3 p-4 border-b border-white/10">
          <h3 className="flex-1 text-lg font-black text-fg">{which === 'ar' ? 'Receivables' : 'Payables'}: where the list and the ledger differ</h3>
          {d && !d.error && <button type="button" onClick={excel} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-2 rounded-xl font-black text-xs uppercase tracking-wider"><Download size={14} /> Excel</button>}
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-5 text-xs text-fg/85">
          {!d ? <p>Checking every sale and bill against the ledger…</p> : d.error ? <p className="text-danger">{d.error}</p> : which === 'ar' ? (
            <>
              <p>The open sales owe <b>{peso(d.ar.list)}</b>; the ledger holds <b>{peso(d.ar.ledgerOnSales)}</b> in A/R for those same sales. {d.ar.salesOff} sale(s) differ. "Never posted" means the sale has no entry in A/R at all, so it is on the list but not in the books.</p>
              <section>
                <p className="font-black text-fg mb-1">By where the sale came from</p>
                <table className="w-full"><thead><tr><th className={th}>Source</th><th className={th + ' text-right'}>Sales off</th><th className={th + ' text-right'}>Never posted</th><th className={th + ' text-right'}>Gap</th></tr></thead>
                  <tbody>{d.ar.bySource.map((b) => <tr key={b.source} className="border-t border-white/5"><td className={td}>{b.source}</td><td className={num}>{b.sales}</td><td className={num}>{b.neverPosted}</td><td className={num}>{peso(b.gap)}</td></tr>)}</tbody></table>
              </section>
              <section>
                <p className="font-black text-fg mb-1">Other entries in A/R, not tied to an open sale</p>
                <p className="text-fg/60 mb-1">Collections on sales already settled, opening balances, manual entries. A large negative here usually means collections or adjustments credited A/R for sales the books never debited.</p>
                <table className="w-full"><thead><tr><th className={th}>Kind</th><th className={th + ' text-right'}>Entries</th><th className={th + ' text-right'}>Net in A/R</th><th className={th}>Example</th></tr></thead>
                  <tbody>{d.ar.other.map((b) => <tr key={b.kind} className="border-t border-white/5"><td className={td}>{b.kind}</td><td className={num}>{b.entries}</td><td className={num}>{peso(b.net)}</td><td className={td}>{b.sample}<span className="block text-fg/55">{b.description}</span></td></tr>)}</tbody></table>
              </section>
              <section>
                <p className="font-black text-fg mb-1">Sales that differ, largest first{d.ar.salesOff > d.ar.sales.length ? ` (first ${d.ar.sales.length}; all in the Excel)` : ''}</p>
                <table className="w-full"><thead><tr><th className={th}>Order</th><th className={th}>Customer</th><th className={th}>Date</th><th className={th}>Source</th><th className={th + ' text-right'}>List owes</th><th className={th + ' text-right'}>Ledger holds</th><th className={th + ' text-right'}>Gap</th></tr></thead>
                  <tbody>{d.ar.sales.slice(0, 200).map((x) => <tr key={x.orderNumber} className="border-t border-white/5"><td className={td}>{x.orderNumber}</td><td className={td}>{x.customer}</td><td className={td}>{formatDate(x.date)}</td><td className={td}>{x.source}{!x.entries.length ? ' · never posted' : ''}</td><td className={num}>{peso(x.list)}</td><td className={num}>{peso(x.ledger)}</td><td className={num}>{peso(x.gap)}</td></tr>)}</tbody></table>
              </section>
            </>
          ) : (
            <>
              <section>
                <p className="font-black text-fg mb-1">Unpaid bills with no entry in A/P ({d.ap.notPosted.length})</p>
                <p className="text-fg/60 mb-1">On the bill list but never posted to the books.</p>
                <table className="w-full"><thead><tr><th className={th}>Bill</th><th className={th}>Supplier</th><th className={th}>Date</th><th className={th + ' text-right'}>Unpaid</th></tr></thead>
                  <tbody>{d.ap.notPosted.map((b) => <tr key={b.billNumber} className="border-t border-white/5"><td className={td}>{b.billNumber}</td><td className={td}>{b.supplier}</td><td className={td}>{formatDate(b.date)}</td><td className={num}>{peso(b.unpaid)}</td></tr>)}</tbody></table>
              </section>
              <section>
                <p className="font-black text-fg mb-1">What makes up A/P in the ledger, by kind of entry</p>
                <p className="text-fg/60 mb-1">A kind with a balance but no unpaid bills behind it - stock received on a PO with no bill, opening balances, manual entries - is A/P the bill list does not show.</p>
                <table className="w-full"><thead><tr><th className={th}>Kind</th><th className={th + ' text-right'}>Entries</th><th className={th + ' text-right'}>Net in A/P</th><th className={th}>Example</th></tr></thead>
                  <tbody>{d.ap.byKind.map((b) => <tr key={b.kind} className="border-t border-white/5"><td className={td}>{b.kind}</td><td className={num}>{b.entries}</td><td className={num}>{peso(b.net)}</td><td className={td}>{b.sample}<span className="block text-fg/55">{b.description}</span></td></tr>)}</tbody></table>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

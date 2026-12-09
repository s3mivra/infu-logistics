// Settle many receivables or bills at once from a sheet (superadmin).
// 1. Export: every unpaid sale / bill, with the payment columns left blank.
// 2. Fill in what was paid - amount, how, the reference, the date - and import.
// 3. Review: each filled row is checked against what is still owed today.
// 4. Post: each row is recorded the same way as one entered by hand, in turn.
import { useState } from 'react';
import { X, Download, Upload } from 'lucide-react';
import { loadXlsx } from '../../shared/xlsx';
import { formatPeso } from '../../shared/money.js';

const AR_METHODS = ['Cash on Hand', 'Bank Transfer', 'Check', 'QR', 'GCash', 'Maya', 'Maribank'];
const AP_FROM = { 'Cash on Hand': '111000', 'Cash in Bank': '112000', 'Bank Transfer': '112000', 'E-Wallet': '113000', 'GCash': '113000', 'Maya': '113000' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const ymd = (v) => {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 86400000)); return d.toISOString().slice(0, 10); }
  const s = String(v).trim(); const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) || s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  return s.includes('/') ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
};
const day = (d) => (d ? ymd(new Date(d)) : '');
const today = () => ymd(new Date());

const AR_HEAD = ['Order', 'Billing no.', 'Customer', 'Sale date', 'Invoiced', 'Outstanding', 'Amount paid', 'Method', 'Reference', 'Collection date', 'Deposit date', 'Check no.', 'Check bank'];
const SUP_HEAD = ['Supplier', 'Purchased', 'Paid', 'Balance', 'Amount paid', 'Pay from', 'Reference', 'Payment date'];
const AP_HEAD = ['Bill', 'Supplier', 'Bill date', 'Amount', 'Outstanding', 'Amount paid', 'Pay from', 'Reference', 'Payment date'];

export default function BulkSettle({ mode, rows: open, apiFetch, onClose, onDone }) {
  const isAr = mode === 'ar'; const isSup = mode === 'supplier';
  // Per mode: the column that names a row, its key, and what is still owed.
  const keyCol = isAr ? 'Order' : isSup ? 'Supplier' : 'Bill';
  const keyOf = (x) => String(isAr ? x.orderNumber : isSup ? x.supplier : x.billNumber).trim().toUpperCase();
  const owedOf = (x) => r2(isAr ? (x.balance ?? x.total) : isSup ? x.balance : (x.amount || 0) - (x.paidAmount || 0));
  const nameOf = (x) => (isAr ? x.customerName : isSup ? x.supplier : x.supplierName);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const exportSheet = async () => {
    const XLSX = await loadXlsx(); const wb = XLSX.utils.book_new();
    const body = isAr
      ? open.map((o) => [o.orderNumber, o.billingNumber || '', o.customerName || 'Walk-in', day(o.createdAt), r2(o.total), r2(o.balance ?? o.total), '', '', '', '', '', '', ''])
      : isSup ? open.map((x) => [x.supplier, r2(x.incurred), r2(x.paid), r2(x.balance), '', '', '', ''])
      : open.map((b) => [b.billNumber, b.supplierName || '', day(b.createdAt), r2(b.amount), r2((b.amount || 0) - (b.paidAmount || 0)), '', '', '', '']);
    const ws = XLSX.utils.aoa_to_sheet([isAr ? AR_HEAD : isSup ? SUP_HEAD : AP_HEAD, ...body]);
    XLSX.utils.book_append_sheet(wb, ws, isAr ? 'Unpaid sales' : isSup ? 'Owed by supplier' : 'Unpaid bills');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['How to fill it in'],
      ['Fill only the rows that were paid. Leave the others blank - they are skipped.'],
      ['Do not change the first column (' + keyCol + ') - it is how each row is matched.'],
      isAr ? ['Method: one of ' + AR_METHODS.join(', ')] : ['Pay from: one of ' + Object.keys(AP_FROM).join(', ')],
      ['Reference: the bank, wallet or receipt reference. A check needs its check number instead.'],
      ['Dates as YYYY-MM-DD. Blank = today.'],
      ['Paid in two ways? Copy the row and put each payment on its own row.'],
    ]), 'Instructions');
    XLSX.writeFile(wb, `${isAr ? 'AR' : isSup ? 'AP-by-supplier' : 'AP'}-to-settle_${today()}.xlsx`);
  };

  const importSheet = async (file) => {
    setMsg('');
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
      const head = (raw[0] || []).map((h) => String(h).trim().toLowerCase());
      const col = (name) => head.indexOf(name.toLowerCase());
      const byKey = new Map(open.map((x) => [keyOf(x), x]));
      const left = new Map(open.map((x) => [keyOf(x), owedOf(x)]));
      const out = [];
      for (const r of raw.slice(1)) {
        const get = (n) => (col(n) >= 0 ? r[col(n)] : '');
        const amt = r2(parseFloat(String(get('Amount paid')).replace(/[₱,\s]/g, '')));
        if (!(amt > 0)) continue;
        const key = String(get(keyCol)).trim().toUpperCase();
        const doc = byKey.get(key);
        const problems = [];
        if (!doc) problems.push(`${keyCol} ${key || '(blank)'} is not owed any more, or does not exist`);
        const how = String(get(isAr ? 'Method' : 'Pay from')).trim();
        const method = isAr ? AR_METHODS.find((m) => m.toLowerCase() === how.toLowerCase()) : Object.keys(AP_FROM).find((m) => m.toLowerCase() === how.toLowerCase());
        if (!method) problems.push(`${isAr ? 'Method' : 'Pay from'} "${how || 'blank'}" is not one of the choices`);
        const reference = String(get('Reference')).trim();
        const checkNumber = isAr ? String(get('Check no.')).trim() : '';
        if (method === 'Check' ? !checkNumber : !reference) problems.push(method === 'Check' ? 'Check number missing' : 'Reference missing');
        const dateCols = isAr ? ['Collection date', 'Deposit date'] : ['Payment date'];
        const dates = dateCols.map((c) => { const v = ymd(get(c)); if (v === null) problems.push(`${c} is not a date`); return v || ''; });
        if (dates.some((d) => d && d > today())) problems.push('A date is in the future');
        if (isAr && dates[0] && dates[1] && method !== 'Check' && dates[1] < dates[0]) problems.push('Deposit date is before the collection date');
        if (doc) {
          const remaining = left.get(key);
          if (amt > remaining + 0.01 && !(isAr && doc.clientId)) problems.push(`More than the ${formatPeso(remaining)} still owed`);
          left.set(key, r2(remaining - amt));
        }
        out.push({ key, doc, amt, method, reference, checkNumber, checkBank: isAr ? String(get('Check bank')).trim() : '', dates, problems, status: problems.length ? 'error' : 'ready' });
      }
      if (!out.length) return setMsg('No row has an Amount paid filled in.');
      setReview(out);
    } catch (err) { setMsg(`Could not read the file: ${err?.message || 'unknown error'}`); }
  };

  const post = async () => {
    setBusy(true);
    const next = [...review];
    for (let i = 0; i < next.length; i++) {
      const x = next[i];
      if (x.status !== 'ready') continue;
      try {
        const [d1, d2] = x.dates;
        const res = isAr
          ? await apiFetch(`/api/orders/${x.doc._id}/settle-ar`, { method: 'POST', body: JSON.stringify({
            amount: x.amt, paymentMethod: x.method, referenceNumber: x.reference, note: 'Bulk settlement (sheet)',
            collectionDate: d1 || today(), ...(x.method === 'Check' ? { checkNumber: x.checkNumber, checkBank: x.checkBank } : { depositDate: d2 || d1 || today() }) }) })
          : isSup ? await apiFetch('/api/finance/ap-payment', { method: 'POST', body: JSON.stringify({ amount: x.amt, payFromAccount: AP_FROM[x.method], supplierId: x.doc.supplierId, referenceNumber: x.reference, paymentDate: d1 || today(), description: `AP payment to ${x.doc.supplier} (sheet)` }) })
          : await apiFetch(`/api/bills/${x.doc._id}/pay`, { method: 'POST', body: JSON.stringify({ amount: x.amt, payFromAccount: AP_FROM[x.method], referenceNumber: x.reference, paymentDate: d1 || today() }) });
        const data = await res.json().catch(() => ({}));
        next[i] = { ...x, status: data.success ? 'posted' : 'failed', result: data.success ? '' : (data.error || `Failed (${res.status})`) };
      } catch { next[i] = { ...x, status: 'failed', result: 'Network error' }; }
      setReview([...next]);
    }
    setBusy(false);
    onDone?.();
  };

  const ready = (review || []).filter((x) => x.status === 'ready');
  const tone = { ready: 'text-fg/80', error: 'text-danger', posted: 'text-success', failed: 'text-danger' };
  return (
    <div className="fixed inset-0 z-[9999] bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Settle from a sheet" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-5xl max-h-[90vh] flex flex-col">
        <div className="flex items-center gap-3 p-4 border-b border-white/10">
          <h3 className="flex-1 text-lg font-black text-fg">Settle {isAr ? 'receivables' : isSup ? 'payables by supplier' : 'bills'} from a sheet</h3>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-4 text-xs text-fg/85">
          <ol className="list-decimal pl-5 space-y-1">
            <li>Export the {open.length} unpaid {isAr ? 'sale(s)' : isSup ? 'supplier(s)' : 'bill(s)'}. The payment columns are blank.</li>
            <li>Fill in the ones that were paid: amount, {isAr ? 'method' : 'pay from'}, reference, date. Leave the rest blank.</li>
            <li>Import it, check the review below, then post.</li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={exportSheet} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider"><Download size={14} /> Export unpaid</button>
            <label className="flex items-center gap-2 bg-brand text-on-brand hover:bg-brand/90 px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider cursor-pointer">
              <Upload size={14} /> Import filled sheet
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importSheet(f); }} />
            </label>
          </div>
          {msg && <p className="text-danger font-bold">{msg}</p>}
          {review && (
            <>
              <p className="font-bold">{review.length} payment(s) read · {ready.length} ready ({formatPeso(r2(ready.reduce((t, x) => t + x.amt, 0)))}) · {review.filter((x) => x.status === 'error').length} with problems (skipped) · {review.filter((x) => x.status === 'posted').length} posted</p>
              <table className="w-full">
                <thead><tr className="text-[10px] uppercase tracking-wider text-fg/60">
                  <th className="text-left py-1 pr-2">{keyCol}</th><th className="text-left py-1 pr-2">{isAr ? 'Customer' : 'Supplier'}</th><th className="text-right py-1 pr-2">Owed</th><th className="text-right py-1 pr-2">Paying</th>
                  <th className="text-left py-1 pr-2">How</th><th className="text-left py-1 pr-2">Reference</th><th className="text-left py-1 pr-2">Date</th><th className="text-left py-1">Status</th>
                </tr></thead>
                <tbody>{review.map((x, i) => (
                  <tr key={i} className="border-t border-white/5 align-top">
                    <td className="py-1 pr-2 font-bold">{x.key}</td>
                    <td className="py-1 pr-2">{x.doc ? nameOf(x.doc) : '-'}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{x.doc ? formatPeso(owedOf(x.doc)) : '-'}</td>
                    <td className="py-1 pr-2 text-right tabular-nums font-bold">{formatPeso(x.amt)}</td>
                    <td className="py-1 pr-2">{x.method || '-'}</td>
                    <td className="py-1 pr-2">{x.method === 'Check' ? `Check ${x.checkNumber}` : x.reference}</td>
                    <td className="py-1 pr-2">{x.dates[0] || 'today'}</td>
                    <td className={`py-1 font-bold ${tone[x.status]}`}>{x.status === 'error' ? x.problems.join('; ') : x.status === 'failed' ? `Failed: ${x.result}` : x.status === 'posted' ? 'Posted' : 'Ready'}</td>
                  </tr>
                ))}</tbody>
              </table>
              <div className="flex justify-end">
                <button type="button" disabled={busy || !ready.length} onClick={post} className="bg-brand text-on-brand px-5 py-2.5 rounded-xl font-black text-xs uppercase tracking-wider disabled:opacity-50">
                  {busy ? 'Posting…' : `Post ${ready.length} payment(s)`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

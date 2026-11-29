import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import SearchSelect from '../../shared/ui/SearchSelect';
import * as ui from '../../shared/ui';

// Logistics: a catalog product IS its stock item, so 1 pc sold must take
// exactly 1 pc of it. The audit lists every product that does not, with the
// stock item it most likely is. Nothing changes until the user checks a row
// (picking a different stock item if the suggestion is wrong) and applies.
const KIND = {
  qty: 'Wrong quantity', relink: 'Stock item not in inventory', missing: 'Stock item not in inventory',
  'no-link': 'Not linked', multi: 'Several stock items', shared: 'Shared stock item',
};

export default function StockLinkReview({ apiFetch, inventory, onClose, onApplied, exportPdf, printRun }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState({});      // productId -> invId
  const [checked, setChecked] = useState({}); // productId -> bool
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState('review'); // 'review' | 'history'
  const [runs, setRuns] = useState(null);
  const loadHistory = async () => {
    try {
      const res = await apiFetch('/api/products/stock-link-audit/history');
      const r = await res.json();
      setRuns(res.ok && r.success ? r.runs : []);
    } catch { setRuns([]); }
  };

  const load = async () => {
    setErr(''); setData(null);
    try {
      const res = await apiFetch('/api/products/stock-link-audit');
      const r = await res.json();
      if (!res.ok || !r.success) { setErr(r.error || 'Could not run the audit.'); return; }
      setData(r);
      setPick(Object.fromEntries(r.issues.filter(i => i.productId && i.itemId).map(i => [i.productId, i.itemId])));
      setChecked({});
    } catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => (inventory || []).map(i => ({ value: String(i._id), label: i.itemName, hint: i.itemCode || '' })), [inventory]);
  const rows = (data?.issues || []).filter(i => i.productId);
  const shared = (data?.issues || []).filter(i => !i.productId);
  const selected = rows.filter(i => checked[i.productId] && pick[i.productId]);

  const apply = async () => {
    if (!selected.length) return;
    if (!(await ui.confirm(`Link ${selected.length} product${selected.length === 1 ? '' : 's'} to the stock item shown, 1 pc sold = 1 pc of stock?`))) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/products/stock-link-audit/fix', {
        method: 'POST', body: JSON.stringify({ links: selected.map(i => ({ productId: i.productId, invId: pick[i.productId] })) }),
      });
      const f = await res.json();
      if (!res.ok || !f.success) { ui.alert(f.error || 'Could not link.'); return; }
      ui.toast?.(`Linked ${f.fixed} product${f.fixed === 1 ? '' : 's'}.`, { tone: 'success' });
      onApplied?.();
      setRuns(null);
      await load();
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex justify-center items-stretch sm:p-4" role="dialog" aria-modal="true" aria-label="Stock link audit">
      <div className="bg-surface w-full max-w-5xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden">
        <div className="flex items-center gap-3 p-4 border-b border-white/10">
          <div className="flex-1 min-w-0">
            <h3 className="text-lg font-black text-fg">Stock link audit</h3>
            <p className="text-xs text-fg/70">1 pc sold must take exactly 1 pc of its stock item. Check each suggestion, change it if wrong, tick it, then Apply.</p>
            <div className="flex gap-1 mt-2">
              {[['review', 'Review'], ['history', 'History']].map(([k, label]) => (
                <button key={k} onClick={() => { setView(k); if (k === 'history' && !runs) loadHistory(); }}
                  className={`px-3 py-1 rounded-lg text-[11px] font-black uppercase ${view === k ? 'bg-brand text-on-brand' : 'bg-white/8 text-fg/80'}`}>{label}</button>
              ))}
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>

        {view === 'history' && (
          <div className="flex-1 overflow-auto p-4">
            {!runs && <p className="text-fg/70 text-sm">Loading…</p>}
            {runs && !runs.length && <p className="text-fg/70 text-sm">No audit PDFs or applied links yet.</p>}
            {runs && runs.length > 0 && (
              <table className="w-full text-left text-xs [&_td]:px-2 [&_th]:px-2">
                <thead className="text-fg/70 uppercase text-[10px]">
                  <tr className="border-b border-white/10"><th className="pb-2">When</th><th className="pb-2">What</th><th className="pb-2">By</th><th className="pb-2 text-right">Rows</th><th className="pb-2" /></tr>
                </thead>
                <tbody>
                  {runs.map(run => (
                    <tr key={run._id} className="border-b border-white/5">
                      <td className="py-2 whitespace-nowrap">{new Date(run.createdAt).toLocaleString()}</td>
                      <td className="py-2">{run.kind === 'apply' ? <span className="text-success font-bold">Links applied</span> : 'Audit PDF'}
                        {run.kind !== 'apply' && <span className="text-fg/60"> · {run.ok} of {run.checked} OK</span>}</td>
                      <td className="py-2">{run.by || '-'}</td>
                      <td className="py-2 text-right tabular-nums">{(run.rows || []).length}</td>
                      <td className="py-2 text-right">
                        {printRun && <button onClick={() => printRun(run)} className="px-2 py-1 rounded bg-white/8 hover:bg-white/15 text-[10px] font-bold uppercase">PDF</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        <div className={`flex-1 overflow-auto p-4 ${view === 'history' ? 'hidden' : ''}`}>
          {err && <p className="text-danger text-sm mb-3">{err}</p>}
          {!data && !err && <p className="text-fg/70 text-sm">Checking the catalog…</p>}
          {data && (
            <>
              <p className="text-xs text-fg/80 mb-3">
                {data.ok} of {data.checked} products are linked correctly. {rows.length} to review{shared.length ? `, ${shared.length} shared` : ''}.
              </p>
              {!rows.length && !shared.length && <p className="text-success font-bold text-sm">Everything is linked 1 pc = 1 pc.</p>}
              {rows.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-xs [&_td]:px-2 [&_th]:px-2">
                    <thead className="text-fg/70 uppercase text-[10px]">
                      <tr className="border-b border-white/10">
                        <th className="pb-2 w-8">
                          <input type="checkbox" aria-label="Tick all with a stock item"
                            checked={rows.length > 0 && rows.every(i => !pick[i.productId] || checked[i.productId])}
                            onChange={e => setChecked(Object.fromEntries(rows.filter(i => pick[i.productId]).map(i => [i.productId, e.target.checked])))} />
                        </th>
                        <th className="pb-2">Product</th>
                        <th className="pb-2">Problem</th>
                        <th className="pb-2 w-[260px]">Link to stock item</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(i => (
                        <tr key={i.productId} className="border-b border-white/5 align-top">
                          <td className="py-2">
                            <input type="checkbox" aria-label={`Link ${i.product}`} disabled={!pick[i.productId]}
                              checked={!!checked[i.productId]} onChange={e => setChecked(c => ({ ...c, [i.productId]: e.target.checked }))} />
                          </td>
                          <td className="py-2">
                            <p className="font-bold text-fg">{i.product}</p>
                            {i.code && <p className="text-fg/60 font-mono">{i.code}</p>}
                          </td>
                          <td className="py-2">
                            <p className="font-bold text-warning">{KIND[i.kind] || i.kind}</p>
                            <p className="text-fg/75">{i.message}</p>
                          </td>
                          <td className="py-2">
                            <SearchSelect value={pick[i.productId] || ''} options={options}
                              onChange={e => { const v = e.target.value; setPick(p => ({ ...p, [i.productId]: v })); setChecked(c => ({ ...c, [i.productId]: !!v })); }}
                              placeholder="Pick the stock item"
                              className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg outline-none focus:border-brand" />
                            {!pick[i.productId] && <p className="text-fg/60 mt-1">No match found - pick one.</p>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {shared.length > 0 && (
                <div className="mt-4">
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Shared stock items (review by hand)</p>
                  {shared.map((i, n) => <p key={n} className="text-xs text-fg/80">- {i.product}: {i.message}</p>)}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-2 p-4 border-t border-white/10">
          <span className="text-xs text-fg/70 flex-1">{selected.length} selected</span>
          {exportPdf && <button onClick={async () => { await exportPdf({ pick, checked }); setRuns(null); if (view === 'history') loadHistory(); }} title="Download this review, with the stock item and tick on each row" className="px-4 py-2 rounded-lg bg-white/8 text-fg/80 text-xs font-bold">PDF</button>}
          <button onClick={onClose} className="px-4 py-2 rounded-lg bg-white/8 text-fg/80 text-xs font-bold">Close</button>
          <button onClick={apply} disabled={busy || !selected.length}
            className="px-4 py-2 rounded-lg bg-brand text-on-brand text-xs font-black uppercase disabled:opacity-40">
            {busy ? 'Linking…' : `Apply ${selected.length || ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}

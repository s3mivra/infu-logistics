// Imported sales with no client account (superadmin). Nothing is ticked to start
// with, and nothing is linked until it is confirmed with what it does to the balance.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import * as ui from '../../shared/ui';
import SearchSelect from '../../shared/ui/SearchSelect';
import { formatDate, formatDateTime } from '../../shared/dates.js';
import { formatPeso } from '../../shared/money.js';

const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';
const PAGE = 30;

export default function SaleAccounts({ apiFetch, clientAccounts, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState('');
  const [ticked, setTicked] = useState(() => new Set());
  const [account, setAccount] = useState({});
  const [limit, setLimit] = useState(PAGE);
  const [q, setQ] = useState('');

  const ask = async (path, body) => {
    setBusy(true);
    try {
      const d = await (await apiFetch(path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined)).json();
      if (!d.success) { ui.alert(d.error || 'Could not do that.'); return null; }
      return d;
    } catch { ui.alert('Network error.'); return null; } finally { setBusy(false); }
  };
  const load = async () => { const d = await ask('/api/sales/unlinked'); if (d) { setData(d); setTicked(new Set()); } };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const tick = (ids, on) => setTicked((t) => { const n = new Set(t); for (const i of ids) { if (on) n.add(i); else n.delete(i); } return n; });
  const chosen = (g) => (account[g.key] ?? g.suggested?._id ?? '');
  const link = async (g) => {
    const body = { clientId: chosen(g), orderIds: g.sales.map((s) => s._id).filter((i) => ticked.has(i)) };
    if (!body.clientId) return ui.alert('Pick the client account first.');
    const p = await ask('/api/sales/unlinked/preview', body);
    if (!p) return;
    const ok = await ui.confirm({ title: `Link ${p.count} sale${p.count === 1 ? '' : 's'} to ${p.client.name}?`, confirmLabel: 'Link them',
      message: `Sales named ${g.name}, ${formatPeso(p.total)}.\n\nOwed now: ${formatPeso(p.before)}\nThese add: ${formatPeso(p.adds)}\nOwed after: ${formatPeso(p.after)}${p.overLimit ? `\n\nThis is over the credit limit of ${formatPeso(p.limit)}: new credit orders from this client will be refused until some is paid.` : ''}\n\nOnly the account link changes, and it can be undone.` });
    if (!ok) return;
    const d = await ask('/api/sales/unlinked/apply', body);
    if (d) { ui.toast(`${d.linked} linked to ${p.client.name}.`, { tone: 'success' }); onChanged?.(); await load(); }
  };
  // Every name with exactly one client of that name: all its sales, linked in one go.
  // Each name is its own batch, so any one can still be undone below.
  const sure = (data?.groups || []).filter((g) => g.suggested && !g.sameName.length);
  const linkAll = async () => {
    if (!sure.length) return;
    const total = sure.reduce((t, g) => t + g.total, 0); const owed = sure.reduce((t, g) => t + g.owed, 0);
    const list = sure.slice(0, 12).map((g) => `${g.name} → ${g.suggested.name}${g.suggested.clientCode ? ` (${g.suggested.clientCode})` : ''}: ${g.sales.length}, ${formatPeso(g.owed)} owed`).join('\n');
    if (!(await ui.confirm({ title: `Link ${sure.reduce((t, g) => t + g.sales.length, 0)} sales to ${sure.length} clients?`, confirmLabel: 'Link all',
      message: `Only names that match exactly one client are linked. ${formatPeso(total)} of sales, ${formatPeso(owed)} still owed.

${list}${sure.length > 12 ? `
…and ${sure.length - 12} more` : ''}

Only the account link changes. Each client is its own batch and can be undone.` }))) return;
    let linked = 0; const failed = [];
    for (const g of sure) {
      const d = await ask('/api/sales/unlinked/apply', { clientId: g.suggested._id, orderIds: g.sales.map((x) => x._id) });
      if (d) linked += d.linked; else failed.push(g.name);
    }
    ui.toast(`${linked} sale(s) linked.${failed.length ? ` Not linked: ${failed.join(', ')}.` : ''}`, { tone: failed.length ? 'warn' : 'success' });
    onChanged?.(); await load();
  };
  const undo = async (b) => {
    if (!(await ui.confirm({ title: `Undo ${b.linked} sale(s) linked to ${b.clientName}?`, message: b.moved ? `It goes back to ${b.fromName}. If money was collected on it since, it is left where it is.` : 'They go back to having no account. Any moved to another account since are left there.', confirmLabel: 'Undo' }))) return;
    const d = await ask(`/api/sales/unlinked/undo/${b._id}`, {});
    if (d) { ui.toast(`${d.undone} put back${d.kept ? `, ${d.kept} left as they are` : ''}.`, { tone: 'success' }); onChanged?.(); await load(); }
  };

  const groups = (data?.groups || []).filter((g) => !q.trim() || g.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex justify-center items-stretch sm:p-4" role="dialog" aria-modal="true" aria-label="Link imported sales to clients">
      <div className="bg-surface w-full max-w-5xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden">
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 min-w-0 space-y-2">
            <h3 className="text-lg font-black text-fg">Link imported sales to clients</h3>
            <div className="flex flex-wrap items-center gap-2">
              <input value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Search customer" aria-label="Search customer" className="w-full sm:w-72 bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg" />
              {sure.length > 0 && <button type="button" disabled={busy} onClick={linkAll} className="px-3 py-2 rounded-lg bg-brand text-on-brand text-xs font-black disabled:opacity-40">Link all that match ({sure.length} client{sure.length === 1 ? '' : 's'})</button>}
            </div>
            {data && <p className="text-[11px] text-fg/65">{sure.length} name(s) match exactly one client. The rest need a client picked by hand below.</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-3">
          {!data && <p className="text-sm text-fg/75">{busy ? 'Loading…' : 'Could not load.'}</p>}
          {data?.capped && <p className="text-xs text-warning">Showing the newest 20,000 only. Link these, then open this again.</p>}
          {data && groups.length === 0 && <p className="text-sm text-fg/75">No imported sales without a client account{q ? ' match' : ''}.</p>}
          {groups.slice(0, limit).map((g) => {
            const n = g.sales.filter((s) => ticked.has(s._id)).length;
            const hint = g.sameName.length ? `${g.sameName.length} clients have this name` : g.near.length && !g.suggested ? `Similar: ${g.near.map((c) => c.name).join(', ')}` : '';
            return (
              <section key={g.key} className="rounded-xl border border-white/10 p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex-1 min-w-[180px]">
                    <p className="text-sm font-black text-fg">{g.name}</p>
                    <p className="text-xs text-fg/75">{g.sales.length} sale{g.sales.length === 1 ? '' : 's'} · {formatPeso(g.total)} · {formatPeso(g.owed)} owed</p>
                    {hint && <p className="text-xs text-warning">{hint}</p>}
                  </div>
                  <SearchSelect value={chosen(g)} onChange={(e) => { const v = e.target.value; setAccount((a) => ({ ...a, [g.key]: v })); }} placeholder="Client account"
                    className="text-xs rounded-lg px-2 py-2 border border-white/10 bg-white/5 text-fg min-w-[180px]"
                    options={[{ value: '', label: 'None' }, ...(clientAccounts || []).filter((c) => c.isActive !== false).map((c) => ({ value: String(c._id), label: c.name || c.username, hint: c.clientCode || '' }))]} />
                  <button type="button" className={btn} aria-expanded={open === g.key} onClick={() => setOpen(open === g.key ? '' : g.key)}>{open === g.key ? 'Hide sales' : 'See sales'}</button>
                  <button type="button" className={btn} onClick={() => tick(g.sales.map((s) => s._id), n < g.sales.length)}>{n < g.sales.length ? 'Tick all' : 'Untick all'}</button>
                  <button type="button" disabled={busy || !n} onClick={() => link(g)} className="px-3 py-2 rounded-lg bg-brand text-white text-xs font-bold disabled:opacity-40">Link {n || ''}</button>
                </div>
                {open === g.key && <div className="divide-y divide-white/5">
                  {g.sales.map((s) => (
                    <label key={s._id} className="flex items-center gap-2 py-1.5 text-xs text-fg/85 cursor-pointer">
                      <input type="checkbox" checked={ticked.has(s._id)} onChange={(e) => tick([s._id], e.target.checked)} />
                      <span className="flex-1">{s.orderNumber}{s.importRef ? ` · ref ${s.importRef}` : ''} · {formatDate(s.date)} · {s.paymentMethod}</span>
                      <span className="tabular-nums">{formatPeso(s.total)}{s.owed > 0 ? ` (${formatPeso(s.owed)} owed)` : ''}</span>
                    </label>
                  ))}
                </div>}
              </section>
            );
          })}
          {groups.length > limit && <button type="button" className={btn} onClick={() => setLimit((x) => x + PAGE)}>Show more ({groups.length - limit})</button>}
          {data?.batches.length > 0 && <section className="pt-2 space-y-1">
            <h4 className="text-xs font-black text-fg/80">Linked before</h4>
            {data.batches.map((b) => (
              <div key={b._id} className="flex flex-wrap items-center gap-2 text-xs text-fg/75">
                <span className="flex-1">{formatDateTime(b.createdAt)} · {b.by} · {b.linked} sale(s) of {b.customerName} {b.moved ? `moved from ${b.fromName} ` : ''}to {b.clientName}, {formatPeso(b.total)}</span>
                {b.undoneAt ? <span>Undone by {b.undoneBy}{b.kept ? `, ${b.kept} kept` : ''}</span> : <button type="button" className={btn} disabled={busy} onClick={() => undo(b)}>Undo</button>}
              </div>
            ))}
          </section>}
        </div>
      </div>
    </div>
  );
}

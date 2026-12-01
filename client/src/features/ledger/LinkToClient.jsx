// Puts one A/R row on a client's account (superadmin). Suggests the one active
// client of exactly that name; the person picks and confirms.
import { useState } from 'react';
import * as ui from '../../shared/ui';
import SearchSelect from '../../shared/ui/SearchSelect';
import { clientLink } from '../../shared/clientLink.js';
import { formatPeso } from '../../shared/money.js';

const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';

export default function LinkToClient({ order, clients, apiFetch, onDone }) {
  const [picked, setPicked] = useState(null);   // null = closed
  const [busy, setBusy] = useState(false);
  const post = async (what) => (await apiFetch(`/api/sales/unlinked/${what}`, { method: 'POST', body: JSON.stringify({ clientId: picked, orderIds: [order._id], from: 'ar' }) })).json();

  const link = async () => {
    if (!picked) return ui.alert('Pick the client first.');
    setBusy(true);
    try {
      const p = await post('preview');
      if (!p.success) return ui.alert(p.error || 'It cannot be linked.');
      const ok = await ui.confirm({ title: `Link ${order.orderNumber} to ${p.client.name}?`, confirmLabel: 'Link it',
        message: `The sale says: ${order.customerName || 'Walk-in'}, ${formatPeso(order.total)}\n\nOwed now: ${formatPeso(p.before)}\nThis adds: ${formatPeso(p.adds)}\nOwed after: ${formatPeso(p.after)}${p.overLimit ? `\n\nThis is over the credit limit of ${formatPeso(p.limit)}: new credit orders from this client will be refused until some is paid.` : ''}\n\nOnly the account link changes. To undo it: Backdated Sales, Link imported sales to clients, Linked before.` });
      if (!ok) return;
      const d = await post('apply');
      if (!d.success) return ui.alert(d.error || 'Could not link it.');
      ui.toast(`${order.orderNumber} linked to ${p.client.name}.`, { tone: 'success' });
      setPicked(null);
      onDone?.();
    } catch { ui.alert('Network error - refresh and check before trying again.'); } finally { setBusy(false); }
  };

  if (picked === null) return <button type="button" className={`${btn} mt-1`} onClick={() => setPicked(clientLink({ name: order.customerName }, clients).clientId)}>Link to client</button>;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <div className="flex-1 min-w-[180px]">
        <SearchSelect value={picked} onChange={(e) => setPicked(e.target.value)} placeholder="Find the client" ariaLabel={`Client for ${order.orderNumber}`}
          className="w-full text-xs rounded-lg px-2 py-2 border border-white/10 bg-white/5 text-fg"
          options={clients.filter((c) => c.isActive !== false).map((c) => ({ value: String(c._id), label: c.name || c.username, hint: c.clientCode || '' }))} />
      </div>
      <button type="button" disabled={busy} onClick={link} className="px-3 py-2 rounded-lg bg-brand text-on-brand text-xs font-bold disabled:opacity-40">{busy ? 'Checking…' : 'Link'}</button>
      <button type="button" className={btn} disabled={busy} onClick={() => setPicked(null)}>Close</button>
    </div>
  );
}

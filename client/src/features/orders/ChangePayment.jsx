// How a completed sale was really paid (superadmin). Shows what it does first.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import * as ui from '../../shared/ui';
import { formatPeso, roundMoney } from '../../shared/money.js';
import { STAFF_METHODS } from '../../shared/paymentMethodList.js';

const METHODS = STAFF_METHODS;
const btn = 'px-3 py-2 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-xs font-bold disabled:opacity-40';
const field = 'bg-page-bg border border-white/10 rounded-lg px-2 py-2 text-sm text-fg font-bold';

export default function ChangePayment({ order, apiFetch, onClose, onDone }) {
  const [now, setNow] = useState(null);
  const [parts, setParts] = useState([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const url = `/api/orders/${order._id}/change-payment`;
  useEffect(() => {
    (async () => {
      try {
        const d = await (await apiFetch(url)).json();
        if (!d.success) { ui.alert(d.error || 'It cannot be changed.'); onClose(); return; }
        setNow(d);
        setParts(d.payments.length ? d.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference || '' })) : [{ method: d.method === 'Split' ? 'Cash' : d.method, amount: d.total, reference: '' }, { method: 'On Account', amount: 0, reference: '' }]);
      } catch { ui.alert('Network error.'); onClose(); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!now) return null;
  const set = (i, patch) => setParts((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const left = roundMoney(now.total - parts.reduce((t, p) => t + (Number(p.amount) || 0), 0));
  const save = async () => {
    if (!reason.trim()) return ui.alert('Say why it is being changed.');
    setBusy(true);
    try {
      const send = async (preview) => (await apiFetch(url, { method: 'POST', body: JSON.stringify({ payments: parts, preview, reason }) })).json();
      const p = await send(true);
      if (!p.success) return ui.alert(p.error || 'It cannot be changed.');
      const moves = Math.abs(p.move) < 0.005 ? 'Nothing is posted: the books already have it this way.'
        : p.move > 0 ? `${formatPeso(p.move)} is moved today from Cash on Hand to Accounts Receivable.` : `${formatPeso(-p.move)} is moved today from Accounts Receivable to Cash on Hand.`;
      if (!(await ui.confirm({ title: `Change how ${now.orderNumber} was paid?`, confirmLabel: 'Change it',
        message: `${parts.filter((x) => Number(x.amount) > 0).map((x) => `${x.method} ${formatPeso(x.amount)}`).join(' + ')}\n\n${moves}\n\nOwed on A/R: ${formatPeso(p.owed)} after (${formatPeso(p.owedNow)} in the books now).\n\nIf that day's drawer was already counted, its expected cash changes too.` }))) return;
      const d = await send(false);
      if (!d.success) return ui.alert(d.error || 'Could not change it.');
      ui.toast(`${now.orderNumber}: payment changed.`, { tone: 'success' });
      onDone?.(d.order);
      onClose();
    } catch { ui.alert('Network error - refresh and check before trying again.'); } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[9999] bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Change payment">
      <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div><h3 className="text-lg font-black text-fg">Change payment</h3><p className="text-xs text-fg/75">{now.orderNumber} · {now.customerName || 'Walk-in'} · {formatPeso(now.total)}</p></div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <p className="text-xs text-fg/75">Says {now.method}. In the books: cash {formatPeso(now.booked.cash)}, A/R {formatPeso(now.booked.owed)}.{now.refunded > 0 ? ` ${formatPeso(now.refunded)} was refunded${now.refundedFromCash > 0 ? `, ${formatPeso(now.refundedFromCash)} of it in cash` : ''}${now.refundedFromOwed > 0 ? `, ${formatPeso(now.refundedFromOwed)} of it off what they owe` : ''}; enter the payments before the refund.` : ''}</p>
        {parts.map((p, i) => (
          <div key={i} className="space-y-1">
            <div className="flex gap-2">
              <select value={p.method} onChange={(e) => set(i, { method: e.target.value })} aria-label={`Payment ${i + 1} method`} className={`${field} flex-1 min-w-0`}>
                {[...new Set([...METHODS, p.method])].map((m) => <option key={m} value={m}>{['Credit', 'On Account'].includes(m) ? `${m} (A/R)` : m}</option>)}
              </select>
              <input type="number" min="0" step="0.01" value={p.amount} onChange={(e) => set(i, { amount: e.target.value })} aria-label={`Payment ${i + 1} amount`} className={`${field} w-32 text-right tabular-nums`} />
              {parts.length > 1 && <button type="button" onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))} aria-label={`Remove payment ${i + 1}`} className="px-2 text-fg/70 hover:text-danger">✕</button>}
            </div>
            {['Check', 'QR'].includes(p.method) && <input value={p.reference} onChange={(e) => set(i, { reference: e.target.value })} placeholder={p.method === 'Check' ? 'Check number (required)' : 'Reference'} aria-label={`Payment ${i + 1} reference`} className={`${field} w-full`} />}
          </div>
        ))}
        <div className="flex items-center justify-between gap-2 text-xs font-bold">
          <button type="button" className={btn} onClick={() => setParts((ps) => [...ps, { method: 'On Account', amount: left > 0 ? left : 0, reference: '' }])}>+ Add payment</button>
          <span className={Math.abs(left) < 0.005 ? 'text-success' : 'text-danger'}>{Math.abs(left) < 0.005 ? `Adds up to ${formatPeso(now.total)}` : left > 0 ? `${formatPeso(left)} left to assign` : `${formatPeso(-left)} too much`}</span>
        </div>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why (kept in the audit log)" aria-label="Reason" maxLength={200} className={`${field} w-full`} />
        <button type="button" disabled={busy || Math.abs(left) >= 0.005} onClick={save} className="w-full py-3 rounded-xl bg-brand text-on-brand font-black text-sm disabled:opacity-40">{busy ? 'Checking…' : 'Review and change'}</button>
      </div>
    </div>
  );
}

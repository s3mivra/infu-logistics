// Re-pricing a completed sale on credit to another price tier (superadmin).
// The tier fills in each line's price; any line can still be typed over.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import * as ui from '../../shared/ui';
import { formatPeso } from '../../shared/money.js';

const field = 'bg-page-bg border border-white/10 rounded-lg px-2 py-2 text-sm text-fg font-bold';

export default function ChangePrices({ order, apiFetch, priceTiers = [], onClose, onDone }) {
  const [ready, setReady] = useState(false);
  const [tier, setTier] = useState(order.priceTier || '');
  const [prices, setPrices] = useState((order.items || []).map((i) => i.price));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState(null);
  const url = `/api/orders/${order._id}/change-prices`;

  useEffect(() => {
    (async () => {
      try {
        const d = await (await apiFetch(url)).json();
        if (!d.success) { ui.alert(d.error || 'Its prices cannot be changed.'); onClose(); return; }
        setReady(true);
      } catch { ui.alert('Network error.'); onClose(); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Pick a tier: each line takes that tier's price for its product, as the till would charge it.
  const pickTier = async (name) => {
    setTier(name);
    try {
      const qs = new URLSearchParams(); if (name) qs.set('priceTier', name);
      const d = await (await apiFetch(`/api/products?${qs}`)).json();
      const byId = new Map((d.products || []).map((p) => [String(p._id), p]));
      setPrices((order.items || []).map((it, i) => {
        const p = byId.get(String(it.productId || ''));
        if (!p || /\([^)]+\)$/.test(String(it.name || ''))) return prices[i];   // a size: left to type
        if (p.buyerUnitPrice != null) return Number(p.buyerUnitPrice);
        return Math.round(Number(p.basePrice) * (1 - (Number(p.effectiveDiscountPercent) || 0) / 100) * 100) / 100;
      }));
    } catch { ui.alert('Could not load that tier\'s prices.'); }
  };

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(async () => {
      try { const d = await (await apiFetch(url, { method: 'POST', body: JSON.stringify({ prices, preview: true }) })).json(); setView(d); } catch { /* shown on save */ }
    }, 250);
    return () => clearTimeout(t);
  }, [ready, prices]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ready) return null;
  const save = async () => {
    if (!reason.trim()) return ui.alert('Say why the prices are being changed.');
    if (!view?.success) return ui.alert(view?.error || 'Check the prices.');
    if (!(await ui.confirm({ title: `Re-price ${order.orderNumber}?`, confirmLabel: 'Change prices',
      message: `${formatPeso(order.total)} → ${formatPeso(view.total)} (${view.goods >= 0 ? '+' : ''}${formatPeso(view.goods)}).\n\n${view.owed > 0 ? `What the client owes becomes ${formatPeso(view.owed)}. ` : ''}One entry dated today moves the difference between ${view.owed > 0 ? 'A/R' : 'the account it was paid into'} and sales${Math.abs(view.vatDelta) > 0.005 ? ' and output VAT' : ''}.` }))) return;
    setBusy(true);
    try {
      const d = await (await apiFetch(url, { method: 'POST', body: JSON.stringify({ prices, tier, reason }) })).json();
      if (!d.success) return ui.alert(d.error || 'Could not change the prices.');
      ui.toast(`${order.orderNumber}: re-priced to ${formatPeso(d.total)}.`, { tone: 'success' });
      onDone?.(d.order); onClose();
    } catch { ui.alert('Network error - refresh and check before trying again.'); } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Change prices">
      <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div><h3 className="text-lg font-black text-fg">Change prices</h3><p className="text-xs text-fg/75">{order.orderNumber} · {order.customerName || 'Walk-in'} · {formatPeso(order.total)}</p></div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <label className="block text-xs font-bold text-fg/75">Price tier
          <select value={tier} onChange={(e) => pickTier(e.target.value)} className={`${field} w-full mt-1`}>
            <option value="">SRP (regular price)</option>
            {priceTiers.filter((t) => t.isActive !== false).map((t) => <option key={t._id || t.name} value={t.name}>{t.name}</option>)}
          </select>
        </label>
        <p className="text-[11px] text-fg/65">Pick a tier to fill in every price, or type a new price on any product below.</p>
        <div className="divide-y divide-white/5">
          {(order.items || []).map((it, i) => (
            <div key={i} className="flex items-center gap-2 py-2">
              <span className="flex-1 min-w-0 text-sm text-fg"><b>{it.quantity}×</b> {it.name}<span className="block text-[11px] text-fg/60">was {formatPeso(it.price)}{it.discountPercent ? ` less ${it.discountPercent}%` : ''}</span></span>
              <input type="number" min="0" step="0.01" value={prices[i]} aria-label={`New price for ${it.name}`}
                onChange={(e) => setPrices((ps) => ps.map((p, j) => (j === i ? e.target.value : p)))} className={`${field} w-28 text-right tabular-nums`} />
            </div>
          ))}
        </div>
        {view && (view.success
          ? <p className="text-sm font-bold text-fg">New total {formatPeso(view.total)} <span className={view.goods >= 0 ? 'text-warning' : 'text-success'}>({view.goods >= 0 ? '+' : ''}{formatPeso(view.goods)})</span> · owed {formatPeso(view.owed)}</p>
          : <p className="text-sm font-bold text-danger">{view.error}</p>)}
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why (kept in the audit log)" aria-label="Reason" maxLength={200} className={`${field} w-full`} />
        <button type="button" disabled={busy || !view?.success} onClick={save} className="w-full py-3 rounded-xl bg-brand text-on-brand font-black text-sm disabled:opacity-40">{busy ? 'Saving…' : 'Review and change'}</button>
      </div>
    </div>
  );
}

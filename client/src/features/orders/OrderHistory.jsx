// An order's history on one screen: when it was placed, every revision (what
// changed, by whom, why, and the total before and after), and how it ended -
// completed, cancelled, voided or refunded. Works the same on an open order and
// on one that is long finished.
import { X } from 'lucide-react';
import { formatDateTime } from '../../shared/dates.js';
import { formatPeso } from '../../shared/money.js';

export default function OrderHistory({ order, onClose }) {
  const ev = [];
  if (order.createdAt) ev.push({ at: order.createdAt, tone: 'text-fg', title: 'Placed', lines: [`${order.placedByClient ? `${order.customerName || 'Client'} (portal)` : order.cashier || 'Staff'} · ${(order.items || []).length} item(s)`] });
  for (const a of order.amendments || []) {
    ev.push({
      at: a.at, tone: 'text-info', title: `Revision ${a.revision}`,
      lines: [
        `By ${a.by || '-'}${a.reason ? ` · "${a.reason}"` : ''}`,
        ...(a.changes || []).map((c) => `${c.name}: ${c.from} → ${c.to}`),
        ...(a.totalBefore != null && a.totalAfter != null ? [`Total ${formatPeso(a.totalBefore)} → ${formatPeso(a.totalAfter)}`] : []),
        ...(a.priceApprovedBy ? [`Price approved by ${a.priceApprovedBy}`] : []),
      ],
    });
  }
  for (const r of order.refundHistory || []) {
    ev.push({ at: r.at || r.date || r.createdAt, tone: 'text-warning', title: 'Refund', lines: [`${formatPeso(r.amount)}${r.by ? ` · by ${r.by}` : ''}${r.reason ? ` · "${r.reason}"` : ''}`] });
  }
  if (order.completedAt) ev.push({ at: order.completedAt, tone: 'text-success', title: 'Completed', lines: [`Total ${formatPeso(order.total)}`] });
  if (order.status === 'Cancelled') ev.push({ at: order.cancelledAt || order.updatedAt, tone: 'text-danger', title: 'Cancelled', lines: [order.cancelledByClient ? `By the client${order.cancelledBy ? ` (${order.cancelledBy})` : ''}` : `By ${order.cancelledBy || 'staff'}`, ...(order.cancelReason ? [`"${order.cancelReason}"`] : [])] });
  if (order.status === 'Voided' || order.voidedAt) ev.push({ at: order.voidedAt || order.updatedAt, tone: 'text-danger', title: 'Voided', lines: [`By ${order.voidedBy || '-'}${order.voidReason ? ` · "${order.voidReason}"` : ''}`] });
  ev.sort((x, y) => new Date(x.at || 0) - new Date(y.at || 0));

  return (
    <div className="fixed inset-0 z-[9999] bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Order history" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col">
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 min-w-0">
            <h3 className="text-lg font-black text-fg">History · {order.orderNumber}</h3>
            <p className="text-xs text-fg/70">{order.customerName || 'Walk-in'} · now {order.status}{order.revision > 0 ? ` · ${order.revision} revision(s)` : ' · never revised'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <ol className="flex-1 overflow-auto p-4 space-y-3">
          {ev.map((e, i) => (
            <li key={i} className="border-l-2 border-white/15 pl-3">
              <p className={`text-sm font-black ${e.tone}`}>{e.title} <span className="text-[11px] font-bold text-fg/60">{e.at ? formatDateTime(e.at) : ''}</span></p>
              {e.lines.map((l, k) => <p key={k} className="text-xs text-fg/80 break-words">{l}</p>)}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

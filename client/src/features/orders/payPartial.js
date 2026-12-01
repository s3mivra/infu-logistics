// Paying part of an order now: the whole order is sent to Preparing, and what is not
// paid is Credit - owed on A/R once it is completed.
import { roundMoney } from '../../shared/money.js';

// The whole of an order nothing has been delivered from. Fewer units than that is a
// part delivery instead.
export const sendsWhole = (order, qtys = {}) => !!order && order.status === 'Pending' && !order.isComplimentary
  && !(order.reservationDeposits || []).length && !(Number(order.amountPaid) > 0)
  && (order.items || []).length > 0
  && order.items.every((it, i) => !(it.fulfilledQty > 0) && Number(qtys[i] ?? it.quantity) >= Number(it.quantity));

// { error } or { extra, credit }: what goes with the order to Preparing.
export function sendPayload({ total, mode, method, reference, checkDate, tenders = [] }) {
  const due = roundMoney(total);
  if (mode !== 'amount') return { credit: method === 'Credit' ? due : 0, extra: { paymentMethod: method, ...(reference ? { paymentReference: reference } : {}), ...(method === 'Check' && checkDate ? { paymentCheckDate: checkDate } : {}) } };
  const parts = [];
  for (const t of tenders) {
    const amount = roundMoney(t.amount);
    if (!(amount > 0)) continue;
    // Two checks stay two: each has its own number.
    const same = t.method !== 'Check' && parts.find((p) => p.method === t.method);
    if (same) same.amount = roundMoney(same.amount + amount);
    else parts.push({ method: t.method, amount, ...(t.method === 'Check' ? { reference: String(t.reference || '').trim(), checkDate: t.checkDate || null } : {}) });
  }
  const paid = roundMoney(parts.reduce((s, p) => s + p.amount, 0));
  if (paid - due > 0.005) return { error: `That is more than the order (${due.toFixed(2)}).` };
  const rest = roundMoney(due - paid);
  if (rest > 0) { const c = parts.find((p) => p.method === 'Credit'); if (c) c.amount = roundMoney(c.amount + rest); else parts.push({ method: 'Credit', amount: rest }); }
  const credit = parts.find((p) => p.method === 'Credit')?.amount || 0;
  const qrRef = tenders.filter((t) => t.method === 'QR' && Number(t.amount) > 0).map((t) => String(t.reference || '').trim()).filter(Boolean).join(', ');
  const ref = [qrRef, ...(qrRef ? parts.filter((p) => p.reference).map((p) => p.reference) : [])].filter(Boolean).join(', ').slice(0, 60);
  if (parts.length === 1) return { credit, extra: { paymentMethod: parts[0].method, ...(ref || parts[0].reference ? { paymentReference: ref || parts[0].reference } : {}) } };
  return { credit, extra: { paymentMethod: 'Split', payments: parts, ...(ref ? { paymentReference: ref } : {}) } };
}

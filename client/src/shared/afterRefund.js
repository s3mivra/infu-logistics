// An order as it stands after items came back: what the customer kept and what
// it comes to, with the returns as history. The stored order keeps what was
// sold; this is the copy the card and every reprint show.
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const addOns = (it) => (it.selectedAddOns || []).reduce((s, a) => s + (Number(a.price) || 0), 0);
export const keptQty = (it) => Math.max(0, r2((Number(it.quantity) || 0) - (Number(it.refundedQty) || 0)));

const day = (d) => new Date(d).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });

// One line per return, for the print-outs.
export const refundNotes = (order) => (order.refundHistory || []).map((h) => `${day(h.at)}: ${(h.items || []).map((i) => `${i.qty} x ${i.name}`).join(', ')}`
  + `${/^EXCHANGE:/.test(h.reason || '') ? ' (exchanged)' : ` returned, less ${r2(h.amount).toFixed(2)}`}`);

// What is left to pay for. Only an order that is still a sale: a fully refunded
// one has nothing left, so it is shown as it was sold.
export function afterRefund(order) {
  const refunded = r2(order?.refundedAmount);
  const items = order?.items || [];
  if (!order || order.status === 'Refunded' || !items.some((i) => Number(i.refundedQty) > 0)) return order;
  const total = r2(order.total);
  const keep = total > 0 ? Math.max(0, (total - refunded) / total) : 1;
  const kept = items.filter((i) => keptQty(i) > 0).map((i) => ({ ...i, quantity: keptQty(i), refundedQty: 0 }));
  const subtotal = r2(kept.reduce((s, i) => s + ((Number(i.price) || 0) + addOns(i)) * i.quantity, 0));
  const part = (n) => r2((Number(n) || 0) * keep);
  const charges = (order.charges || []).map((c) => ({ ...c, amount: part(c.amount) }));
  const deliveryFee = charges.length ? r2(charges.reduce((s, c) => s + c.amount, 0)) : part(order.deliveryFee);
  const newTotal = r2(total - refunded);
  // The refund was a share of the whole sale, so each part keeps its share.
  // The discount is what makes the lines come to the total, to the centavo.
  return {
    ...order,
    items: kept, subtotal, charges, deliveryFee, total: newTotal,
    discount: Math.max(0, r2(subtotal + deliveryFee - newTotal)),
    vatAmount: part(order.vatAmount), vatableSales: part(order.vatableSales), vatExemptSales: part(order.vatExemptSales),
    // What was handed over was for the original total.
    amountTendered: 0, changeDue: 0,
    originalTotal: total, refundNotes: refundNotes(order),
    orderNotes: [order.orderNotes, 'REVISED AFTER RETURN', ...refundNotes(order)].filter(Boolean).join('\n'),
  };
}

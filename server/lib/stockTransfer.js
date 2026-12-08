// Stock that leaves on a sale paid by "Stock Transfer" (or "Branch Transfer")
// is moved to a branch, not sold. The sale and its stock deduction are written
// the same way as any other, so the reports tell the two apart here:
//   - sales and "sold" counts leave transfers out and show them on their own;
//   - the stock card reads "Transfer Out" for them, not "Sale".
export const IS_TRANSFER_METHOD = (m) => /stock\s*transfer|branch\s*transfer/i.test(String(m || ''));
export const TRANSFER_METHOD_RE = /stock\s*transfer|branch\s*transfer/i;

// An order is a transfer when the transfer method paid all of it.
export function isTransferOrder(o) {
  const pays = (o?.payments || []).filter((p) => Number(p.amount) > 0);
  if (pays.length) return pays.every((p) => IS_TRANSFER_METHOD(p.method));
  return IS_TRANSFER_METHOD(o?.paymentMethod);
}

// The Mongo filter for orders that may be transfers (checked again with isTransferOrder).
export const transferOrderFilter = () => ({ $or: [{ paymentMethod: TRANSFER_METHOD_RE }, { 'payments.method': TRANSFER_METHOD_RE }] });

// Stock card rows: the "Sale" rows of transfer orders read "Transfer Out".
// Cards carry the order number as their reference.
export async function labelTransferCards(Order, cards, scope = {}) {
  const refs = [...new Set(cards.filter((c) => c.type === 'Sale' && c.reference).map((c) => String(c.reference)))];
  if (!refs.length) return cards;
  const orders = await Order.find({ ...scope, orderNumber: { $in: refs }, ...transferOrderFilter() }, { orderNumber: 1, paymentMethod: 1, payments: 1 }).lean();
  const moved = new Set(orders.filter(isTransferOrder).map((o) => String(o.orderNumber)));
  if (!moved.size) return cards;
  return cards.map((c) => (c.type === 'Sale' && moved.has(String(c.reference)) ? { ...c, type: 'Transfer Out', remarks: `Stock transfer${c.remarks ? ` · ${c.remarks}` : ''}` } : c));
}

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

// ── In the books ────────────────────────────────────────────────────────────
// A sale paid in full by Stock Transfer is booked like a hub transfer: the
// stock leaves Inventory into Hub Transfer Clearing (160200) at cost, with no
// sales revenue and no cost of sales. The sale itself still posts its usual
// entry (every void, refund and re-open path knows how to undo that one), and
// a second entry, TRF-<order>, undoes its sales side and moves the cost from
// Cost of Goods Sold to the clearing account. Voiding the sale reverses that
// entry (TRF-REV-<order>); bringing it back posts it again. Net, a completed
// transfer reads only: DR Hub Transfer Clearing / CR Inventory.
const CLEARING = { code: '160200', name: 'Hub Transfer Clearing (Inter-branch)' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export async function syncTransferBooking(order, { session = null } = {}) {
  if (!order?.orderNumber || !isTransferOrder(order)) return null;
  const mongoose = (await import('mongoose')).default;
  const JE = mongoose.model('JournalEntry');
  const ref = `TRF-${order.orderNumber}`, revRef = `TRF-REV-${order.orderNumber}`;
  const opt = session ? { session } : {};
  const [posted, reversed] = await Promise.all([
    JE.find({ reference: ref }, { lines: 1 }, opt).lean(),
    JE.countDocuments({ reference: revRef }, opt),
  ]);
  const live = posted.length - reversed;
  const want = order.status === 'Completed' ? 1 : 0;
  if (live === want) return null;
  if (want === 0) {
    // Undo the last reclass posted.
    const last = posted[posted.length - 1];
    if (!last) return null;
    const lines = last.lines.map((l) => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit || 0, credit: l.debit || 0 }));
    const t = r2(lines.reduce((s, l) => s + l.debit, 0));
    await JE.create([{ reference: revRef, description: `Stock transfer ${order.orderNumber} no longer completed - transfer booking reversed`, lines, totalDebit: t, totalCredit: t }], opt);
    return 'reversed';
  }
  // The sale's own entry: everything in it except the stock leaving is undone.
  const sale = await JE.findOne({ reference: String(order.orderNumber), description: /^Sales & COGS/ }, { lines: 1 }, opt).sort({ _id: -1 }).lean();
  if (!sale) return null;
  const lines = [];
  let cogs = 0;
  for (const l of sale.lines || []) {
    const code = String(l.accountCode);
    if (code === '130000') continue;
    if (code === '510000') { cogs += (Number(l.debit) || 0) - (Number(l.credit) || 0); continue; }
    if (!(Number(l.debit) || Number(l.credit))) continue;
    lines.push({ accountCode: code, accountName: l.accountName, debit: Number(l.credit) || 0, credit: Number(l.debit) || 0 });
  }
  cogs = r2(cogs);
  if (cogs > 0) {
    lines.push({ accountCode: CLEARING.code, accountName: CLEARING.name, debit: cogs, credit: 0 });
    lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: cogs });
  }
  if (!lines.length) return null;
  const dr = r2(lines.reduce((s, l) => s + l.debit, 0)), cr = r2(lines.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(dr - cr) > 0.01) return null;
  await JE.create([{ reference: ref, description: `Stock transfer ${order.orderNumber}: not a sale - stock at cost to Hub Transfer Clearing`, lines, totalDebit: dr, totalCredit: cr }], opt);
  return 'posted';
}

// Stock that leaves on a sale paid by "Stock Transfer" (or "Branch Transfer")
// is moved to a branch, not sold. The sale and its stock deduction are written
// the same way as any other, so the reports tell the two apart here:
//   - sales and "sold" counts leave transfers out and show them on their own;
//   - the stock card reads "Transfer Out" for them, not "Sale".
import { roundMoney } from './money.js';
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
// A sale paid in full by Stock Transfer is not a sale: the branch / affiliate
// owes the stock back at what it cost. The sale still posts its usual entry
// (every void, refund and re-open path knows how to undo that one), and a
// second entry, TRF-<order>, undoes its sales side (revenue, VAT, the trade
// receivable) and moves the cost from Cost of Goods Sold to Due from
// Affiliates / Branches (170400). Net, a completed transfer reads only:
//   DR Due from Affiliates / Branches   (cost)
//   CR Inventory                        (cost)
// The order carries arAccount '170400' and transferCost, so the A/R list shows
// it under Affiliates at cost and settling it credits 170400. Voiding the sale
// reverses TRF (TRF-REV-<order>); bringing it back posts it again.
export const DUE_FROM = { code: '170400', name: 'Due from Affiliates / Branches' };
const OLD_CLEARING = '160200';
const r2 = (n) => roundMoney(n);
const costIn = (lines, code) => r2((lines || []).filter((l) => String(l.accountCode) === code).reduce((t, l) => t + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0));

export async function syncTransferBooking(order, { session = null } = {}) {
  if (!order?.orderNumber || !isTransferOrder(order)) return null;
  const mongoose = (await import('mongoose')).default;
  const JE = mongoose.model('JournalEntry');
  const Order = mongoose.model('Order');
  const ref = `TRF-${order.orderNumber}`, revRef = `TRF-REV-${order.orderNumber}`, moveRef = `TRF-DUE-${order.orderNumber}`;
  const opt = session ? { session } : {};
  const [posted, reversed, moved] = await Promise.all([
    JE.find({ reference: ref }, { lines: 1 }, opt).sort({ _id: 1 }).lean(),
    JE.countDocuments({ reference: revRef }, opt),
    JE.countDocuments({ reference: moveRef }, opt),
  ]);
  const live = posted.length - reversed;
  const want = order.status === 'Completed' ? 1 : 0;
  const mark = async (cost) => { if (order._id) await Order.updateOne({ _id: order._id }, { $set: { arAccount: DUE_FROM.code, transferCost: cost } }, opt); };

  if (live === want) {
    // Booked before the cost was owed: it went to Hub Transfer Clearing. Move it.
    const last = posted[posted.length - 1];
    if (want === 1 && last && !moved) {
      const old = costIn(last.lines, OLD_CLEARING);
      if (old > 0) {
        await JE.create([{ reference: moveRef, description: `Stock transfer ${order.orderNumber}: owed back by the branch at cost`, totalDebit: old, totalCredit: old,
          lines: [{ accountCode: DUE_FROM.code, accountName: DUE_FROM.name, debit: old, credit: 0 }, { accountCode: OLD_CLEARING, accountName: 'Hub Transfer Clearing (Inter-branch)', debit: 0, credit: old }] }], opt);
      }
      // Entries from before 170400 carried the cost on 170300 under this name.
      const named = r2((last.lines || []).filter((l) => String(l.accountCode) === '170300' && l.accountName === DUE_FROM.name).reduce((t, l) => t + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0));
      const cost = old > 0 ? old : (costIn(last.lines, DUE_FROM.code) || named);
      if (order.transferCost == null || order.arAccount !== DUE_FROM.code) await mark(cost);
      return old > 0 ? 'moved' : null;
    }
    return null;
  }
  if (want === 0) {
    // Undo the last reclass posted (and its move to Due from, if any).
    const last = posted[posted.length - 1];
    if (!last) return null;
    const lines = last.lines.map((l) => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit || 0, credit: l.debit || 0 }));
    if (moved) {
      const m = await JE.findOne({ reference: moveRef }, { lines: 1 }, opt).lean();
      for (const l of m?.lines || []) lines.push({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit || 0, credit: l.debit || 0 });
    }
    const t = r2(lines.reduce((s2, l) => s2 + l.debit, 0));
    await JE.create([{ reference: revRef, description: `Stock transfer ${order.orderNumber} no longer completed - transfer booking reversed`, lines, totalDebit: t, totalCredit: t }], opt);
    return 'reversed';
  }
  // The sale's own entry: everything in it except the stock leaving is undone.
  // A till sale's entry carries the order number; a backdated one names it.
  const num = String(order.orderNumber).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sale = await JE.findOne({ $or: [{ reference: String(order.orderNumber), description: /^Sales & COGS/ }, { description: new RegExp(`^Backdated sale: ${num}(\\s|$|\\()`) }] }, { lines: 1 }, opt).sort({ _id: -1 }).lean();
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
    lines.push({ accountCode: DUE_FROM.code, accountName: DUE_FROM.name, debit: cogs, credit: 0 });
    lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: cogs });
  }
  if (!lines.length) return null;
  const dr = r2(lines.reduce((s2, l) => s2 + l.debit, 0)), cr = r2(lines.reduce((s2, l) => s2 + l.credit, 0));
  if (Math.abs(dr - cr) > 0.01) return null;
  await JE.create([{ reference: ref, description: `Stock transfer ${order.orderNumber}: not a sale - owed back by the branch at cost`, lines, totalDebit: dr, totalCredit: cr }], opt);
  await mark(cogs);
  return 'posted';
}

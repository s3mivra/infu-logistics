// Voiding an order part of which was already refunded. A refund has reversed its
// own share of the money, the stock and the cost; the void reverses the rest,
// so the two together undo the sale exactly once.
//
// (An exchange is not counted: it changed the order's own total and lines, which
// is what a void reverses.)
import { roundMoney } from './money.js';
const r2 = (n) => roundMoney(n);
const isExchange = (h) => /^EXCHANGE:/.test(String(h.reason || ''));
// What a refund entry moves besides money and revenue: stock and cost, which
// the void works out by quantity instead.
const COST_ACCOUNTS = new Set(['130000', '139000', '510000', '535000']);

// What each line still has that a void may give back. Anything refunded or
// exchanged is settled, whatever was chosen for its stock at the time.
export const unrefundedLines = (order) => (order.items || [])
  .map((item, lineIndex) => ({ item, lineIndex, qty: Math.max(0, (Number(item.quantity) || 0) - (Number(item.refundedQty) || 0)) }))
  .filter((l) => l.qty > 0);
export const partlyReturned = (order) => (order.items || []).some((i) => Number(i.refundedQty) > 0);

// The earlier refunds' money and revenue, turned around: added to a void of the
// whole order, what is left is a void of the rest. Throws when an earlier
// refund's entry cannot be found - guessing would put the books out.
export async function refundsTurnedAround(JournalEntry, order, session) {
  const refunds = (order.refundHistory || []).filter((h) => !isExchange(h) && Number(h.amount) > 0.005);
  const known = r2(refunds.reduce((s, h) => s + Number(h.amount), 0));
  const refuse = () => Object.assign(new Error(`Part of ${order.orderNumber} was already refunded and its refund entry was not found, so it cannot be voided safely. Refund the remaining items instead.`), { httpStatus: 409 });
  if (Math.abs(known - r2(order.refundedAmount)) > 0.05) throw refuse();
  if (!refunds.length) return [];
  const refs = refunds.map((h) => h.reference).filter(Boolean);
  const entries = await JournalEntry.find({ reference: { $in: refs } }).session(session ?? null).lean();
  if (new Set(entries.map((e) => e.reference)).size !== refunds.length) throw refuse();
  return entries.flatMap((e) => e.lines.filter((l) => !COST_ACCOUNTS.has(String(l.accountCode))))
    .map((l) => ({ accountCode: l.accountCode, accountName: l.accountName, debit: Number(l.credit) || 0, credit: Number(l.debit) || 0 }));
}

// One line per account, on whichever side it nets to.
export function netLines(lines) {
  const by = new Map();
  for (const l of lines) {
    const row = by.get(l.accountCode) || { accountCode: l.accountCode, accountName: l.accountName, net: 0 };
    row.net += (Number(l.debit) || 0) - (Number(l.credit) || 0);
    by.set(l.accountCode, row);
  }
  return [...by.values()].map(({ net, ...l }) => ({ ...l, debit: Math.max(0, r2(net)), credit: Math.max(0, r2(-net)) }))
    .filter((l) => l.debit || l.credit);
}

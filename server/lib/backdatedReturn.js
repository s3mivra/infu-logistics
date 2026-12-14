// Undoing a backdated sale - a refund, an exchange or a void.
//
// It differs from a sale rung up at the till in two ways. Its money was booked
// straight to where it landed (GCash to the e-wallet, a check to checks on
// hand), where a till sale by those methods is a receivable collected later. And
// it usually took no stock: its cost, if booked, waits in 139000 for a count.
// So the money is taken back from the accounts its own entry put it in, and
// stock it never took is never put back.
import { AR } from './saleAccounts.js';
import { roundMoney } from './money.js';

const r2 = (n) => roundMoney(n);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Split an amount over accounts by weight, to the centavo.
export function spread(amount, accounts) {
  const weight = accounts.reduce((s, a) => s + a.amount, 0);
  let left = r2(amount);
  return accounts.map((a, i) => {
    const part = i === accounts.length - 1 ? left : Math.min(left, r2(amount * (weight > 0 ? a.amount / weight : 0)));
    left = r2(left - part);
    return { code: a.code, name: a.name, amount: part };
  }).filter((a) => a.amount > 0);
}

// Where this sale's money went: the cash, bank, wallet, check and receivable
// debits of its own entry. A payable there is the old mis-posting that a
// correcting entry moved to Accounts Receivable (lib/saleAccounts.js).
export async function saleMoney(JournalEntry, order, session) {
  if (!order?.isBackdated) return [];
  const je = await JournalEntry.findOne({ description: { $regex: `^Backdated sale: ${esc(order.orderNumber)}( |$)` } })
    .sort({ _id: -1 }).session(session ?? null).lean();
  const by = new Map();
  for (const l of je?.lines || []) {
    const code = String(l.accountCode || '');
    if (!(Number(l.debit) > 0) || !/^(11|12|2)/.test(code)) continue;
    const a = code.startsWith('2') ? AR : { code, name: l.accountName };
    const row = by.get(a.code) || { code: a.code, name: a.name, amount: 0 };
    row.amount = r2(row.amount + Number(l.debit));
    by.set(a.code, row);
  }
  return [...by.values()];
}

// A refund of `amt`: what is still owed comes down first, and only the rest is
// money handed back. Call BEFORE adding this refund to refundedAmount.
export function refundFrom(accounts, order, amt) {
  const owing = accounts.filter((a) => a.code.startsWith('12'));
  const paid = accounts.filter((a) => !a.code.startsWith('12'));
  if (!owing.length || !paid.length) return spread(amt, accounts);
  const owed = Math.max(0, r2((order.total || 0) - (order.arPaidAmount || 0) - (order.refundedAmount || 0)));
  const fromOwed = Math.min(r2(amt), owed);
  return [...spread(fromOwed, owing), ...spread(r2(amt - fromOwed), paid)];
}

// Did it take stock? Its own record says so; one from before that record was
// kept is told by the stock cards it wrote.
export async function tookNoStock(StockCard, order, session) {
  if (!order?.isBackdated || (order.stockMoves || []).length) return false;
  return !(await StockCard.exists({ reference: { $in: [`BACK-${order.orderNumber}`, order.orderNumber] }, type: 'Sale' }).session(session ?? null));
}

// The part of the waiting cost that belongs to the returned lines, out of what
// has not been returned yet. Call BEFORE marking them returned.
export function waitingCostOf(order, returned) {
  const held = r2(order.costPosted);
  const gross = (it, qty) => (Number(it.price) || 0) * qty;
  // Lines refunded with their stock left as it was still carry their cost.
  const kept = new Map();
  for (const h of order.refundHistory || []) if (h.inventoryAction === 'None') for (const i of h.items || []) kept.set(Number(i.itemIndex), (kept.get(Number(i.itemIndex)) || 0) + (Number(i.qty) || 0));
  const left = (order.items || []).reduce((s, it, i) => s + gross(it, Math.max(0, (Number(it.quantity) || 0) - (Number(it.refundedQty) || 0)) + (kept.get(i) || 0)), 0);
  const back = returned.reduce((s, { item, qty }) => s + gross(item, qty), 0);
  return held > 0 && left > 0 ? Math.min(held, r2(held * Math.min(1, back / left))) : 0;
}

// Give that cost back. Restocked goods are found by the next count, so the cost
// goes back to waiting for it; spoiled goods are a loss.
export const waitingCostLines = (cost, action) => (cost > 0 ? [
  action === 'Spoilage'
    ? { accountCode: '535000', accountName: 'Spoilage, Variance & Waste Expense', debit: cost, credit: 0 }
    : { accountCode: '139000', accountName: 'Cost of Sales Awaiting Stock Count', debit: cost, credit: 0 },
  { accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: cost },
] : []);

// Mark the backdated sales whose money their own entry put wholly into cash,
// bank, a wallet or checks. Left alone: one with any part owed, with no entry to
// go by, or with a collection on it (that needs a person to look at it).
export async function markPaidAtSale(mongoose, scope) {
  const Order = mongoose.model('Order');
  const open = await Order.find({ ...scope, isBackdated: true, paidAtSale: { $ne: true }, isComplimentary: { $ne: true }, status: 'Completed', arSettled: { $ne: true }, 'arPayments.0': { $exists: false } }, { orderNumber: 1 }).lean();
  if (!open.length) return 0;
  const wanted = new Map(open.map((o) => [o.orderNumber, o._id]));
  // The newest entry is the sale's, if a re-import ever reused its number.
  const latest = new Map();
  for (const je of await mongoose.model('JournalEntry').find({ description: /^Backdated sale: / }, { description: 1, lines: 1 }).sort({ _id: 1 }).lean()) {
    const number = je.description.slice('Backdated sale: '.length).split(/\s/)[0];
    if (wanted.has(number)) latest.set(number, je);
  }
  const ids = [...latest].filter(([, je]) => {
    const debits = je.lines.filter((l) => Number(l.debit) > 0 && /^(11|12|2)/.test(String(l.accountCode)));
    return debits.length && debits.every((l) => String(l.accountCode).startsWith('11'));
  }).map(([number]) => wanted.get(number));
  if (!ids.length) return 0;
  const r = await Order.collection.updateMany({ _id: { $in: ids }, arSettled: { $ne: true }, 'arPayments.0': { $exists: false } }, { $set: { paidAtSale: true } });
  return r.modifiedCount;
}

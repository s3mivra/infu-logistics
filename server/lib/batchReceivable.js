// What an order delivered in batches still owes, read from its own entries. Its
// batches can be paid in different ways, so one payment method cannot say it: the
// order kept the largest tender, and with that being cash the rest of it was in
// the books' receivable but on nobody's A/R list.
import { isReceivableMethod } from './ledger.js';
import { roundMoney } from './money.js';

const r2 = (n) => roundMoney(n);
const TENDER = /([^+(),:]+?) ₱(\d+(?:\.\d+)?)/g;

// Everything its batches put into cash and receivable, less what a dropped
// remainder gave back - null when it was never delivered in batches.
export function batchTotals(entries) {
  const mine = entries.filter((e) => /^(Partial fulfillment round|Deposit refund on dropped remainder)/i.test(e.description || ''));
  if (!mine.some((e) => /^Partial fulfillment/i.test(e.description || ''))) return null;
  const net = (code) => r2(mine.flatMap((e) => e.lines || []).filter((l) => l.accountCode === code).reduce((t, l) => t + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0));
  const named = new Map();
  for (const e of mine) {
    const paid = /\(paid (.*)\):/i.exec(e.description || '');
    for (const m of (paid?.[1] || '').replace(/^paid /i, '').matchAll(TENDER)) named.set(m[1].trim(), r2((named.get(m[1].trim()) || 0) + Number(m[2])));
  }
  return { owed: Math.max(0, net('120000')), cash: Math.max(0, net('111000')), named };
}

// How the order should say it was paid, so A/R shows exactly what the books hold.
export function batchPayment(order, totals) {
  const { owed, cash, named } = totals;
  const arPaidAmount = Math.max(0, r2((Number(order.total) || 0) - owed));
  if (owed <= 0.005) return { paymentMethod: isReceivableMethod(order.paymentMethod) ? 'Cash' : order.paymentMethod, payments: [], arPaidAmount: 0 };
  const parts = [];
  let cashLeft = cash; let arLeft = owed;
  for (const [method, amount] of named) {
    const ar = isReceivableMethod(method);
    const take = r2(Math.min(amount, ar ? arLeft : cashLeft));
    if (take <= 0) continue;
    if (ar) arLeft = r2(arLeft - take); else cashLeft = r2(cashLeft - take);
    parts.push({ method, amount: take });
  }
  // A batch paid one way is not named in its entry: the order's own method is it.
  const add = (method, amount) => { const p = parts.find((x) => x.method === method); if (p) p.amount = r2(p.amount + amount); else parts.push({ method, amount }); };
  const own = order.paymentMethod;
  if (cashLeft > 0.005) add(own && own !== 'Split' && !isReceivableMethod(own) ? own : 'Cash', cashLeft);
  if (arLeft > 0.005) add(!named.size && own && own !== 'Split' && isReceivableMethod(own) ? own : 'Credit', arLeft);
  if (parts.length === 1) return { paymentMethod: parts[0].method, payments: [], arPaidAmount };
  return { paymentMethod: 'Split', payments: parts, arPaidAmount };
}

export async function settleBatchPayment(JournalEntry, order, session) {
  const q = JournalEntry.find({ reference: order.orderNumber }, { description: 1, lines: 1 });
  const totals = batchTotals(await (session ? q.session(session) : q).lean());
  if (totals) Object.assign(order, batchPayment(order, totals), { batchPaymentSet: true });
  return totals;
}

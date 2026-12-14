// Correcting how a completed sale was paid (superadmin): "cash" that was really
// part cash and part credit. The sale itself, its refunds, stock and cost are not
// touched. What its entry put in the wrong account is moved by one entry dated
// today, and A/R shows exactly what the books then hold.
import { captureError } from '../lib/errorLog.js';
import { debitAccountFor } from '../lib/ledger.js';
import { businessDateStr } from '../lib/businessTime.js';
import { isAnonymousCustomerName } from '../lib/customerName.js';
import { saleDebitAccount } from '../lib/saleAccounts.js';
import { roundMoney } from '../lib/money.js';

const r2 = (n) => roundMoney(n);
const refuse = (error, code = 409) => Object.assign(new Error(error), { httpStatus: code });

export default function registerChangePayment(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireSuperAdmin, logAudit, emitToMgr, emitToOps, periodLockFor, accountForPaymentMethod } = ctx;
  // Where a payment method is booked: a backdated sale books to the method's own account (a bank, a wallet).
  const ON_CREDIT = new Set(['On Account', 'Credit', 'Charge', 'A/R']);
  const acctFor = (order, m) => (order.isBackdated && accountForPaymentMethod && !ON_CREDIT.has(m) ? saleDebitAccount(accountForPaymentMethod, m) : debitAccountFor(m));
  const Order = mongoose.model('Order'); const JournalEntry = mongoose.model('JournalEntry');

  const readParts = (body) => {
    const parts = [];
    for (const p of Array.isArray(body?.payments) ? body.payments.slice(0, 8) : []) {
      const method = String(p?.method || '').trim().slice(0, 60); const amount = r2(p?.amount);
      if (Number(p?.amount) < 0) throw refuse('A payment amount cannot be negative.', 400);
      if (!method || method === 'Split' || !(amount > 0)) continue;
      const reference = String(p?.reference || '').trim().slice(0, 60);
      if (method.toUpperCase() === 'CHECK' && !reference) throw refuse('A check number is required for the part paid by check.', 400);
      const same = method.toUpperCase() !== 'CHECK' && parts.find((x) => x.method === method);
      if (same) same.amount = r2(same.amount + amount); else parts.push({ method, amount, ...(reference ? { reference } : {}) });
    }
    if (!parts.length) throw refuse('Enter how it was paid.', 400);
    return parts;
  };

  // What it would do, worked out from its own entries. Refuses what it cannot do exactly.
  const plan = async (req, session) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw refuse('Order not found.', 404);
    const order = await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).session(session ?? null).lean();
    if (!order) throw refuse('Order not found.', 404);
    const no = order.orderNumber;
    if (order.status !== 'Completed') throw refuse(`${no} is ${order.status}. Only a completed sale is changed here.`);
    if (order.isComplimentary) throw refuse('A complimentary order has no payment.');
    if (order.arSettled || (order.arPayments || []).length) throw refuse(`${no} has a collection recorded on it. Delete that first, then change the payment.`);
    if ((order.reservationDeposits || []).length) throw refuse(`${no} used a reservation deposit, so its payment cannot be changed here.`);
    if ((order.refundHistory || []).some((h) => /^EXCHANGE:/.test(String(h.reason || '')))) throw refuse(`${no} had an exchange, so its payment cannot be changed here.`);
    const refunds = (order.refundHistory || []).filter((h) => Number(h.amount) > 0.005);
    const refs = refunds.map((h) => h.reference).filter(Boolean);
    const esc = no.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const entries = await JournalEntry.find({ $or: [{ reference: { $in: [no, `PAYFIX-${no}`, ...refs] } }, ...(order.isBackdated ? [{ description: new RegExp(`^Backdated sale: ${esc}( |$)`) }] : [])] }).session(session ?? null).lean();
    const net = (list) => { const m = {}; for (const e of list) for (const l of e.lines || []) if (/^1[12]/.test(String(l.accountCode))) m[l.accountCode] = r2((m[l.accountCode] || 0) + (Number(l.debit) || 0) - (Number(l.credit) || 0)); return m; };
    const refundEntries = entries.filter((e) => refs.includes(e.reference));
    if (Math.abs(r2(refunds.reduce((t, h) => t + Number(h.amount), 0)) - r2(order.refundedAmount)) > 0.05 || new Set(refundEntries.map((e) => e.reference)).size !== refunds.length) throw refuse('Its refund entry was not found, so this cannot be worked out safely.');
    const booked = net(entries.filter((e) => !refs.includes(e.reference)));
    if (!order.isBackdated && Object.entries(booked).some(([code, v]) => v && !['111000', '120000'].includes(code))) throw refuse(`${no} was booked to an account this does not handle.`);
    const total = r2(Object.values(booked).reduce((t, v) => t + v, 0));
    const now = { cash: r2(total - (booked['120000'] || 0)), owed: booked['120000'] || 0, accounts: booked };
    if (Math.abs(total - r2(order.total)) > 0.01) throw refuse(`${no} is ${r2(order.total).toFixed(2)} but its entries took in ${total.toFixed(2)}, so this cannot be worked out safely.`);
    const refunded = net(refundEntries);
    const current = { total: r2(order.total), refunded: r2(order.refundedAmount), refundedFromCash: r2(-(refunded['111000'] || 0)), refundedFromOwed: r2(-(refunded['120000'] || 0)), booked: now, owedNow: r2(now.owed + (refunded['120000'] || 0)), method: order.paymentMethod, payments: order.payments || [] };
    return { order, current };
  };
  const apply = ({ order, current }, parts) => {
    const sum = r2(parts.reduce((t, p) => t + p.amount, 0));
    if (Math.abs(sum - current.total) > 0.005) throw refuse(`The payments add up to ${sum.toFixed(2)}, but the sale is ${current.total.toFixed(2)}.`, 400);
    const owedSale = r2(parts.filter((p) => acctFor(order, p.method).code === '120000').reduce((t, p) => t + p.amount, 0));
    const owed = r2(owedSale - current.refundedFromOwed);
    if (owed < -0.005) throw refuse(`${current.refundedFromOwed.toFixed(2)} of its refund was taken off what is owed, so at least that much must be on credit or collected later.`);
    if (owedSale > 0 && isAnonymousCustomerName(order.customerName)) throw refuse("Who owes this? Put the customer's name on the order first.", 400);
    const move = r2(owedSale - current.booked.owed);   // from cash to receivable; below zero, the other way
    const one = parts.length === 1;
    // Per account, what the payments should have booked less what was: the correcting lines.
    const want = {}; const names = {};
    for (const p of parts) { const a = acctFor(order, p.method); want[a.code] = r2((want[a.code] || 0) + p.amount); names[a.code] = a.name; }
    const fix = [];
    for (const code of new Set([...Object.keys(want), ...Object.keys(current.booked.accounts)])) {
      const d = r2((want[code] || 0) - (current.booked.accounts[code] || 0));
      if (Math.abs(d) > 0.005) fix.push({ accountCode: code, accountName: names[code] || (code === '111000' ? 'Cash on Hand' : code === '120000' ? 'Accounts Receivable' : code), debit: d > 0 ? d : 0, credit: d < 0 ? -d : 0 });
    }
    return { owed: Math.max(0, owed), move, fix,
      set: { paymentMethod: one ? parts[0].method : 'Split', payments: one ? [] : parts, arPaidAmount: owedSale > 0 ? Math.max(0, r2(current.total - current.refunded - Math.max(0, owed))) : 0, batchPaymentSet: true,
        ...(parts.some((p) => p.reference) ? { paymentReference: parts.map((p) => p.reference).filter(Boolean).join(', ').slice(0, 60) } : {}) } };
  };
  const fail = (req, res, err) => {
    if (err?.httpStatus) return res.status(err.httpStatus).json({ success: false, error: err.message });
    captureError(req, err);
    return res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
  };

  app.get('/api/orders/:id/change-payment', verifyToken, requireSuperAdmin, async (req, res) => {
    try { const { order, current } = await plan(req); res.json({ success: true, orderNumber: order.orderNumber, customerName: order.customerName || '', ...current }); } catch (err) { fail(req, res, err); }
  });
  app.post('/api/orders/:id/change-payment', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const parts = readParts(req.body);
      const preview = req.body?.preview === true;
      const reason = String(req.body?.reason || '').trim().slice(0, 200);
      if (!preview && !reason) throw refuse('A reason is required.', 400);
      if (preview) { const p = await plan(req); const a = apply(p, parts); return res.json({ success: true, owedNow: p.current.owedNow, owed: a.owed, move: a.move }); }
      const lock = await periodLockFor(new Date());
      if (lock) throw refuse('This month is closed. Reopen it first.', 423);
      let done;
      await mongoose.connection.transaction(async (session) => {
        const p = await plan(req, session); const a = apply(p, parts); const { order } = p;
        const r = await Order.updateOne({ _id: order._id, status: 'Completed', arSettled: { $ne: true }, 'arPayments.0': { $exists: false }, updatedAt: order.updatedAt }, { $set: a.set }, { session });
        if (!r.modifiedCount) throw refuse('It changed while you were looking at it. Refresh and try again.');
        if (a.fix.length) {
          const amt = r2(a.fix.reduce((t, l) => t + l.debit, 0));
          await JournalEntry.create([{ reference: `PAYFIX-${order.orderNumber}`, date: new Date(), description: `Payment corrected on ${order.orderNumber}: ${parts.map((x) => `${x.method} ₱${x.amount.toFixed(2)}`).join(' + ')} (was ${order.paymentMethod}) - ${reason}`,
            lines: a.fix, totalDebit: amt, totalCredit: amt }], { session });
        }
        done = { order, ...a };
      });
      await logAudit(req, { action: 'payment_changed', entity: 'Order', entityId: done.order._id, before: { paymentMethod: done.order.paymentMethod, payments: done.order.payments || [], arPaidAmount: done.order.arPaidAmount || 0 }, after: { orderNumber: done.order.orderNumber, ...done.set, movedToReceivable: done.move, owed: done.owed, reason } });
      const fresh = await Order.findById(done.order._id).lean();
      emitToMgr?.('erpUpdated'); emitToOps?.('orderUpdated', fresh);
      res.json({ success: true, owed: done.owed, move: done.move, order: fresh, saleDay: businessDateStr(done.order.createdAt) });
    } catch (err) { fail(req, res, err); }
  });
}

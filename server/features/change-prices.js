// Re-pricing a completed sale on credit (superadmin): charged at the wrong price
// tier. Each line gets its new unit price; the difference is booked by one entry
// dated today - what is owed (A/R) against sales revenue and output VAT. Stock,
// cost and the original entry are not touched.
import { captureError } from '../lib/errorLog.js';
import { saleRevenueLines } from '../lib/vatPosting.js';
import { saleDebitAccount } from '../lib/saleAccounts.js';
import { roundMoney } from '../lib/money.js';

const r2 = (n) => roundMoney(n);
const refuse = (error, code = 409) => Object.assign(new Error(error), { httpStatus: code });
const ON_CREDIT = new Set(['On Account', 'Credit', 'Charge', 'A/R']);
const addOnsOf = (it) => (it.selectedAddOns || []).reduce((t, a) => t + (Number(a.price) || 0), 0);
const lineAmount = (it, price, pct) => r2((Number(price) + addOnsOf(it)) * (Number(it.quantity) || 0) * (1 - (Number(pct) || 0) / 100));

export default function registerChangePrices(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireSuperAdmin, logAudit, emitToMgr, emitToOps, periodLockFor, accountForPaymentMethod } = ctx;
  const Order = mongoose.model('Order'); const JournalEntry = mongoose.model('JournalEntry');

  const plan = async (req, session) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw refuse('Order not found.', 404);
    const order = await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).session(session ?? null).lean();
    if (!order) throw refuse('Order not found.', 404);
    const no = order.orderNumber;
    if (order.status !== 'Completed') throw refuse(`${no} is ${order.status}. Only a completed sale is re-priced here.`);
    if (order.isComplimentary) throw refuse('A complimentary order has no price to change.');
    if (r2(order.refundedAmount) > 0 || (order.refundHistory || []).length) throw refuse(`${no} had a refund, so its prices cannot be changed here.`);
    if (order.arSettled || (order.arPayments || []).length) throw refuse(`${no} has a collection recorded on it. Delete that first.`);
    if ((order.reservationDeposits || []).length) throw refuse(`${no} used a reservation deposit, so its prices cannot be changed here.`);
    if (r2(order.discount) > 0 || (order.isVatExempt && !order.isBackdated)) throw refuse(`${no} has an order discount or SC/PWD, so its prices cannot be changed here.`);
    const parts = (order.payments || []).filter((p) => Number(p.amount) > 0);
    const credit = parts.length ? parts.filter((p) => ON_CREDIT.has(p.method)) : (ON_CREDIT.has(order.paymentMethod) ? [{ method: order.paymentMethod, amount: order.total }] : []);
    if (credit.length) return { order, owedNow: r2(credit.reduce((t, p) => t + Number(p.amount), 0)), acct: { code: '120000', name: 'Accounts Receivable' }, method: null };
    // A backdated sale already paid: the record is corrected, the difference
    // going to the account it was paid into (the biggest part of a split).
    if (!order.isBackdated || !accountForPaymentMethod) throw refuse(`${no} was paid (${order.paymentMethod}). Use Change payment to put it on credit first, or refund the difference.`);
    const main = parts.length ? parts.reduce((a, b) => (Number(b.amount) > Number(a.amount) ? b : a)).method : order.paymentMethod;
    return { order, owedNow: 0, acct: saleDebitAccount(accountForPaymentMethod, main), method: main, paidAmount: parts.length ? Number(parts.find((x) => x.method === main).amount) : Number(order.total) };
  };

  const work = ({ order, owedNow, method, paidAmount }, body) => {
    const prices = Array.isArray(body?.prices) ? body.prices : [];
    const items = order.items || [];
    if (prices.length !== items.length) throw refuse('Give a price for every line.', 400);
    const lines = items.map((it, i) => {
      const p = Number(prices[i]);
      if (!Number.isFinite(p) || p < 0) throw refuse(`Invalid price for ${it.name}.`, 400);
      const was = lineAmount(it, it.price, it.discountPercent);
      const same = Math.abs(p - Number(it.price)) < 0.005;
      return { name: it.name, quantity: it.quantity, from: Number(it.price), to: r2(p), was, now: same ? was : lineAmount(it, p, 0), same };
    });
    const subtotal = r2(lines.reduce((t, l) => t + l.now, 0));
    const goods = r2(subtotal - lines.reduce((t, l) => t + l.was, 0));
    const total = r2(Number(order.total) + goods);
    const owed = method ? 0 : r2(owedNow + goods);
    if (method && paidAmount + goods < -0.005) throw refuse('The new prices take off more than was paid that way.');
    if (owed < -0.005) throw refuse(`It would be ${Math.abs(owed).toFixed(2)} below zero on credit. Change the payment first.`);
    const oldSub = Number(order.subtotal) || 0;
    const scale = oldSub > 0 ? subtotal / oldSub : 1;
    const vatAmount = r2((Number(order.vatAmount) || 0) * scale);
    return { lines, goods, total, owed, subtotal, vatAmount, vatDelta: r2(vatAmount - (Number(order.vatAmount) || 0)), vatableSales: r2((Number(order.vatableSales) || 0) * scale) };
  };

  const fail = (req, res, err) => {
    if (err?.httpStatus) return res.status(err.httpStatus).json({ success: false, error: err.message });
    captureError(req, err);
    return res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
  };

  app.get('/api/orders/:id/change-prices', verifyToken, requireSuperAdmin, async (req, res) => {
    try { const p = await plan(req); res.json({ success: true, owedNow: p.owedNow, orderNumber: p.order.orderNumber }); } catch (err) { fail(req, res, err); }
  });
  app.post('/api/orders/:id/change-prices', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const preview = req.body?.preview === true;
      const reason = String(req.body?.reason || '').trim().slice(0, 200);
      const tier = String(req.body?.tier || '').trim().slice(0, 60);
      if (preview) { const p = await plan(req); const w = work(p, req.body); return res.json({ success: true, owedNow: p.owedNow, ...w }); }
      if (!reason) throw refuse('A reason is required.', 400);
      if (await periodLockFor(new Date())) throw refuse('This month is closed. Reopen it first.', 423);
      let done;
      await mongoose.connection.transaction(async (session) => {
        const p = await plan(req, session); const w = work(p, req.body); const { order } = p;
        const isPart = (x) => (p.method ? x.method === p.method : ON_CREDIT.has(x.method));
        if (Math.abs(w.goods) < 0.005 && w.lines.every((l) => l.same)) throw refuse('Nothing changes.', 400);
        const items = order.items.map((it, i) => (w.lines[i].same ? it : { ...it, price: w.lines[i].to, discountPercent: 0 }));
        // The credit part grows or shrinks by the difference.
        let payments = order.payments || [];
        if (payments.filter((x) => Number(x.amount) > 0).length) {
          let left = w.goods;
          payments = payments.map((x) => {
            if (!isPart(x) || Math.abs(left) < 0.005) return x;
            const amount = r2(Math.max(0, Number(x.amount) + left)); left = r2(left - (amount - Number(x.amount)));
            return { ...x, amount };
          });
        }
        const set = { items, subtotal: w.subtotal, total: w.total, vatAmount: w.vatAmount, vatableSales: w.vatableSales, payments, ...(tier ? { priceTier: tier } : {}) };
        const r = await Order.updateOne({ _id: order._id, status: 'Completed', updatedAt: order.updatedAt, 'arPayments.0': { $exists: false } }, { $set: set }, { session });
        if (!r.modifiedCount) throw refuse('It changed while you were looking at it. Refresh and try again.');
        const amt = Math.abs(w.goods);
        if (amt > 0.005) {
          const up = w.goods > 0;
          const lines = [
            { accountCode: p.acct.code, accountName: p.acct.name, debit: up ? amt : 0, credit: up ? 0 : amt },
            ...saleRevenueLines({ gross: amt, vatAmount: Math.abs(w.vatDelta), side: up ? 'credit' : 'debit', revenueName: 'Sales Revenue' }),
          ];
          await JournalEntry.create([{ reference: `PRICEFIX-${order.orderNumber}`, date: new Date(),
            description: `Prices corrected on ${order.orderNumber}${tier ? ` to ${tier}` : ''}: ${r2(order.total).toFixed(2)} → ${w.total.toFixed(2)} - ${reason}`,
            lines, totalDebit: amt, totalCredit: amt }], { session });
        }
        done = { order, w, set };
      });
      await logAudit(req, { action: 'prices_changed', entity: 'Order', entityId: done.order._id,
        before: { total: done.order.total, prices: done.order.items.map((i) => i.price), priceTier: done.order.priceTier || '' },
        after: { orderNumber: done.order.orderNumber, total: done.w.total, prices: done.w.lines.map((l) => l.to), tier, reason } });
      const fresh = await Order.findById(done.order._id).lean();
      emitToMgr?.('erpUpdated'); emitToOps?.('orderUpdated', fresh);
      res.json({ success: true, order: fresh, total: done.w.total, owed: done.w.owed, difference: done.w.goods });
    } catch (err) { fail(req, res, err); }
  });
}

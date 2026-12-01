// Orders finished in batches before the app recorded what they still owe: the books
// hold it, the A/R list does not (superadmin). Nothing is posted - the order is made
// to say what its own entries say.
import { captureError } from '../lib/errorLog.js';
import { arBalance } from '../lib/credit.js';
import { isReceivableMethod } from '../lib/ledger.js';
import { batchTotals, batchPayment } from '../lib/batchReceivable.js';

export default function registerBatchReceivables(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireSuperAdmin, logAudit, emitToMgr } = ctx;
  const Order = mongoose.model('Order');
  const fail = (req, res, err) => { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); };
  const match = (req) => ({ businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', 'items.fulfilledQty': { $gt: 0 }, batchPaymentSet: { $ne: true },
    arSettled: { $ne: true }, 'arPayments.0': { $exists: false }, isComplimentary: { $ne: true }, $or: [{ refundedAmount: { $exists: false } }, { refundedAmount: { $lte: 0 } }] });
  const work = async (req, extra = {}) => {
    const orders = await Order.find({ ...match(req), ...extra }, { orderNumber: 1, customerName: 1, total: 1, paymentMethod: 1, payments: 1, arPaidAmount: 1, paidAtSale: 1, refundedAmount: 1, completedAt: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(2000).lean();
    const byRef = new Map();
    for (const e of await mongoose.model('JournalEntry').find({ reference: { $in: orders.map((o) => o.orderNumber) } }, { reference: 1, description: 1, lines: 1 }).lean()) byRef.set(e.reference, [...(byRef.get(e.reference) || []), e]);
    return orders.flatMap((o) => {
      const t = batchTotals(byRef.get(o.orderNumber) || []);
      const shown = isReceivableMethod(o.paymentMethod) ? arBalance(o) : 0;
      if (!t || Math.abs(t.owed - shown) <= 0.01) return [];
      return [{ order: o, shown, owed: t.owed, to: batchPayment(o, t) }];
    });
  };
  app.get('/api/finance/batch-receivables', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const rows = await work(req);
      res.json({ success: true, rows: rows.map((r) => ({ _id: r.order._id, orderNumber: r.order.orderNumber, customerName: r.order.customerName, date: r.order.completedAt || r.order.createdAt, total: r.order.total, method: r.order.paymentMethod, shown: r.shown, owed: r.owed, parts: r.to.payments.length ? r.to.payments : [{ method: r.to.paymentMethod, amount: r.owed || r.order.total }] })) });
    } catch (err) { fail(req, res, err); }
  });
  app.post('/api/finance/batch-receivables/:id', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ success: false, error: 'Not found.' });
      const [r] = await work(req, { _id: req.params.id });
      if (!r) return res.status(409).json({ success: false, error: 'Nothing to correct on it any more. Refresh.' });
      const done = await Order.updateOne({ ...match(req), _id: r.order._id, paymentMethod: r.order.paymentMethod }, { $set: { ...r.to, batchPaymentSet: true } });
      if (!done.modifiedCount) return res.status(409).json({ success: false, error: 'It changed while you were looking at it. Refresh.' });
      await logAudit(req, { action: 'batch_receivable_corrected', entity: 'Order', entityId: r.order._id, before: { paymentMethod: r.order.paymentMethod, payments: r.order.payments || [], arPaidAmount: r.order.arPaidAmount || 0 }, after: { orderNumber: r.order.orderNumber, ...r.to, owed: r.owed } });
      emitToMgr?.('erpUpdated');
      res.json({ success: true, owed: r.owed });
    } catch (err) { fail(req, res, err); }
  });
}

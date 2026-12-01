// The duplicate sales check (superadmin). It reads; the only thing it writes is
// that a person said two sales are not duplicates. Voiding one is the ordinary
// void, one at a time, with its own checks.
import { captureError } from '../lib/errorLog.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { arBalance, RECEIVABLE_STATUSES } from '../lib/credit.js';
import { isReceivableMethod } from '../lib/ledger.js';
import { findDuplicateSales } from '../lib/duplicateSales.js';

export default function registerDuplicateSales(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireSuperAdmin, logAudit } = ctx;
  const Dismissed = mongoose.models.DuplicateDismissal || mongoose.model('DuplicateDismissal', new mongoose.Schema({
    businessType: String, tenantId: { type: mongoose.Schema.Types.ObjectId, default: null }, key: { type: String, unique: true }, by: String,
  }, { timestamps: true }));
  const M = (n) => mongoose.model(n);
  const fail = (req, res, err) => { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); };
  const LIMIT = 20000;

  app.get('/api/sales/duplicates', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const { start, end } = req.query;
      const day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
      if (!day(start) || !day(end) || start > end) return res.status(400).json({ success: false, error: 'A valid start and end date are both required.' });
      if (Date.parse(end) - Date.parse(start) > 400 * 86400000) return res.status(400).json({ success: false, error: 'Check up to about a year at a time.' });
      const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
      const range = { $gte: dayStart(start), $lte: dayEnd(end) };
      const orders = await M('Order').find({ ...scope, status: { $in: RECEIVABLE_STATUSES }, isComplimentary: { $ne: true }, $or: [{ completedAt: range }, { completedAt: null, createdAt: range }] },
        { orderNumber: 1, importRef: 1, billingNumber: 1, customerName: 1, clientId: 1, clientAccountId: 1, total: 1, status: 1, paymentMethod: 1, createdAt: 1, completedAt: 1, isBackdated: 1, cashier: 1,
          'items.name': 1, 'items.quantity': 1, 'items.price': 1, 'stockMoves.qty': 1, 'arPayments.amount': 1, arPaidAmount: 1, arSettled: 1, paidAtSale: 1, refundedAmount: 1, 'refundHistory.amount': 1 }).limit(LIMIT + 1).lean();
      if (orders.length > LIMIT) return res.status(400).json({ success: false, error: `More than ${LIMIT} sales in that range - pick a shorter one.` });
      const list = orders.map((o) => {
        const ar = !o.arSettled && isReceivableMethod(o.paymentMethod) ? arBalance(o) : 0;
        return { ...o, client: String(o.clientAccountId || o.clientId || ''), enteredAt: o._id.getTimestamp(), owed: ar,
          source: o.status !== 'Completed' ? 'Opening balance' : o.importRef ? 'Imported' : o.isBackdated ? 'Backdated by hand' : 'Till / portal' };
      });
      const dismissed = new Set((await Dismissed.find({ businessType: BUSINESS_TYPE, ...tenantScope(req) }, { key: 1 }).lean()).map((d) => d.key));
      const r = findDuplicateSales(list, { dismissed });
      const view = (g) => ({ ...g, sales: g.sales.map((s) => ({
        _id: s._id, orderNumber: s.orderNumber, importRef: s.importRef || '', customer: s.customerName || 'Walk-in', client: s.client, day: s.day, date: s.completedAt || s.createdAt, total: s.total, paymentMethod: s.paymentMethod, source: s.source, enteredBy: s.cashier || '', enteredAt: s.enteredAt,
        items: (s.items || []).map((i) => `${i.quantity} x ${i.name}`), tookStock: (s.stockMoves || []).length > 0, collected: (s.arPayments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0), refunded: s.refundedAmount || 0, owed: s.owed, status: s.status, settled: !!s.arSettled,
      })) });
      res.json({ success: true, start, end, checked: r.checked, totals: r.totals, groups: r.groups.map(view), regular: r.regular.map(view), salesTotal: Math.round(list.reduce((t, o) => t + (Number(o.total) || 0), 0) * 100) / 100 });
    } catch (err) { fail(req, res, err); }
  });

  // "Not a duplicate": these pairs are not shown again. Undone with restore.
  const keysOf = (req) => [...new Set((Array.isArray(req.body?.pairs) ? req.body.pairs : []).map(String))].filter((k) => /^[a-f0-9]{24}\|[a-f0-9]{24}$/.test(k)).slice(0, 500);
  app.post('/api/sales/duplicates/dismiss', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const keys = keysOf(req);
      if (!keys.length) return res.status(400).json({ success: false, error: 'Nothing to mark.' });
      for (const key of keys) await Dismissed.updateOne({ key }, { $setOnInsert: { businessType: BUSINESS_TYPE, ...tenantScope(req), key, by: req.user?.name || '' } }, { upsert: true });
      await logAudit(req, { action: 'not_duplicate', entity: 'Order', entityId: keys[0], after: { pairs: keys } });
      res.json({ success: true, marked: keys.length });
    } catch (err) { fail(req, res, err); }
  });
  app.post('/api/sales/duplicates/restore', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const keys = keysOf(req);
      const r = await Dismissed.deleteMany({ businessType: BUSINESS_TYPE, ...tenantScope(req), key: { $in: keys } });
      await logAudit(req, { action: 'maybe_duplicate', entity: 'Order', entityId: keys[0] || '', after: { pairs: keys } });
      res.json({ success: true, restored: r.deletedCount });
    } catch (err) { fail(req, res, err); }
  });
}

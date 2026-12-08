// The money side of the all-in-one report: what is owed to us, what we owe, and
// what was bought, for a range. Reads only. Sales, inventory sold and expenses
// come from their own endpoints, so they tie to those screens.
import { captureError } from '../lib/errorLog.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { arBalance, paymentLabel, RECEIVABLE_STATUSES } from '../lib/credit.js';
import { AR_PAYMENT_METHOD_FILTER } from '../lib/ledger.js';
import { roundMoney as r2 } from '../lib/money.js';

export default function registerRangeReport(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireStaff, requirePermission } = ctx;
  const M = (n) => mongoose.model(n);

  app.get('/api/reports/range-money', verifyToken, requireStaff, requirePermission('reports.view'), requirePermission('screen.reports.salessummary'), requirePermission('accounting.view'), async (req, res) => {
    try {
      const { start, end } = req.query;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(end)) || start > end) return res.status(400).json({ success: false, error: 'A valid start and end date are both required.' });
      const from = dayStart(start); const to = dayEnd(end);
      const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };

      // ── Receivables ── every credit sale of the range, settled or not, and
      // any older one still owed today: what it was, what came in, what is left.
      const proj = { orderNumber: 1, customerName: 1, createdAt: 1, arDueDate: 1, paymentMethod: 1, total: 1, arPaidAmount: 1, refundedAmount: 1, isBackdated: 1, payments: 1, arSettled: 1, arAccount: 1, transferCost: 1, paidAtSale: 1 };
      const base = { ...scope, status: { $in: RECEIVABLE_STATUSES }, paymentMethod: AR_PAYMENT_METHOD_FILTER, isComplimentary: { $ne: true }, paidAtSale: { $ne: true } };
      const listed = await M('Order').find({ ...base, $or: [{ createdAt: { $gte: from, $lte: to } }, { createdAt: { $lt: from }, arSettled: { $ne: true } }] }, proj).sort({ createdAt: 1 }).lean();
      const arRow = (o) => {
        const invoiced = o.arAccount === '170300' && o.transferCost != null ? r2(o.transferCost) : r2((o.total || 0) - (o.refundedAmount || 0));
        const balance = o.arSettled ? 0 : o.balance;
        const paid = r2(Math.max(0, invoiced - balance));
        return { orderNumber: o.orderNumber, customer: o.customerName || 'WALK-IN', date: o.createdAt, due: o.arDueDate || null, method: paymentLabel(o), total: invoiced, paid, balance,
          affiliate: o.arAccount === '170300', status: balance <= 0.004 ? 'Settled' : paid > 0.004 ? 'Partly paid' : 'Outstanding' };
      };
      const all = listed.map((o) => ({ ...o, balance: arBalance(o) }))
        .filter((o) => (o.createdAt >= from && o.createdAt <= to) || (o.createdAt < from && !o.arSettled && o.balance > 0.004))
        .map((o) => ({ ...arRow(o), forwarded: o.createdAt < from }));
      const owed = all.filter((o) => o.balance > 0.004);
      // Backdated sales of THIS range, paid when they were sold: shown for
      // reference only, since a non-cash sale is usually a receivable.
      const alreadyPaid = (await M('Order').find({ ...scope, status: 'Completed', paidAtSale: true, paymentMethod: AR_PAYMENT_METHOD_FILTER, createdAt: { $gte: from, $lte: to } },
        { orderNumber: 1, customerName: 1, createdAt: 1, paymentMethod: 1, total: 1, refundedAmount: 1 }).sort({ createdAt: 1 }).lean())
        .map((o) => arRow({ ...o, balance: r2((o.total || 0) - (o.refundedAmount || 0)) })).filter((o) => o.balance > 0.004);

      // ── Payables ── bills approved and not fully paid today.
      const bills = (await M('Bill').find({ ...scope, status: { $in: ['Approved', 'Partially Paid'] }, createdAt: { $lte: to } },
        { billNumber: 1, supplierName: 1, supplierInvoiceNo: 1, poNumber: 1, createdAt: 1, dueDate: 1, status: 1, amount: 1, paidAmount: 1 }).sort({ createdAt: 1 }).lean())
        .map((b) => ({ billNumber: b.billNumber, supplier: b.supplierName || '', reference: b.supplierInvoiceNo || b.poNumber || '', date: b.createdAt, due: b.dueDate, amount: r2(b.amount), balance: r2((b.amount || 0) - (b.paidAmount || 0)) }))
        .filter((b) => b.balance > 0.004);

      // ── What the books say ── each account up to the range, in it, and at its end.
      const control = async (code, side) => {
        const sum = async (date) => {
          const [a] = await M('JournalEntry').aggregate([{ $match: { date, 'lines.accountCode': new RegExp(`^${code}`) } }, { $unwind: '$lines' }, { $match: { 'lines.accountCode': new RegExp(`^${code}`) } },
            { $group: { _id: null, d: { $sum: { $ifNull: ['$lines.debit', 0] } }, c: { $sum: { $ifNull: ['$lines.credit', 0] } } } }]);
          return { d: a?.d || 0, c: a?.c || 0 };
        };
        const [before, inside] = await Promise.all([sum({ $lt: from }), sum({ $gte: from, $lte: to })]);
        const s = side === 'debit' ? 1 : -1;
        return { opening: r2(s * (before.d - before.c)), added: r2(side === 'debit' ? inside.d : inside.c), reduced: r2(side === 'debit' ? inside.c : inside.d), closing: r2(s * (before.d - before.c + inside.d - inside.c)) };
      };

      // ── Purchases ── stock received in the range (less what went back to the
      // supplier), and purchases recorded from a sheet without adding stock.
      const cards = await M('StockCard').find({ date: { $gte: from, $lte: to }, $or: [{ type: 'Restock' }, { type: 'Adjustment', reference: /^PO-RET/ }] }).sort({ date: 1 }).lean();
      const refs = [...new Set(cards.map((c) => c.reference).filter(Boolean))];
      const items = new Map((await M('Inventory').find({ _id: { $in: [...new Set(cards.map((c) => c.inventoryId))].filter((id) => mongoose.isValidObjectId(id)) } }, { itemCode: 1, unit: 1 }).lean()).map((i) => [String(i._id), i]));
      const entries = new Map((await M('JournalEntry').find({ reference: { $in: refs } }, { reference: 1, supplierName: 1, description: 1 }).lean()).map((e) => [e.reference, e]));
      const Rec = mongoose.models.PurchaseRecord;
      const recs = Rec ? await Rec.find({ ...scope, date: { $gte: from, $lte: to } }).sort({ date: 1 }).lean() : [];
      const recByStock = new Map(recs.filter((x) => x.stockRef).map((x) => [x.stockRef, x]));
      const purchases = [
        ...cards.map((c) => ({ date: c.date, reference: c.reference || '', supplier: entries.get(c.reference)?.supplierName || recByStock.get(c.reference)?.supplier || '', invId: String(c.inventoryId), itemCode: items.get(String(c.inventoryId))?.itemCode || '', itemName: c.itemName,
          unit: items.get(String(c.inventoryId))?.unit || '', qty: Number(c.qtyChange) || 0, amount: r2((Number(c.qtyChange) || 0) * (Number(c.unitCost) || 0)), kind: c.type === 'Restock' ? 'Received' : 'Returned' })),
        ...recs.filter((x) => !x.affectsStock).map((x) => ({ date: x.date, reference: x.reference || x.journalRef || '', supplier: x.supplier || '', invId: String(x.inventoryId || ''), itemCode: x.itemCode || '', itemName: x.itemName, unit: '', qty: Number(x.qtyBase) || 0, amount: r2(x.amountPaid), kind: 'Recorded only' })),
      ].sort((a, b) => new Date(a.date) - new Date(b.date));

      const [arBooks, apBooks, dueBooks] = await Promise.all([control('120', 'debit'), control('220', 'credit'), control('170300', 'debit')]);
      res.json({ success: true, asOf: new Date(), ar: { owed, all, alreadyPaid, books: arBooks }, ap: { bills, books: apBooks }, dueFrom: { books: dueBooks }, purchases });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });
}

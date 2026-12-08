// The money side of the all-in-one report: what is owed to us, what we owe, and
// what was bought, for a range. Reads only. Sales, inventory sold and expenses
// come from their own endpoints, so they tie to those screens.
import { captureError } from '../lib/errorLog.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { arBalance, paymentLabel, RECEIVABLE_STATUSES } from '../lib/credit.js';
import { AR_PAYMENT_METHOD_FILTER } from '../lib/ledger.js';
import { roundMoney as r2 } from '../lib/money.js';
import { isTransferOrder, transferOrderFilter } from '../lib/stockTransfer.js';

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
        const invoiced = o.arAccount === '170400' && o.transferCost != null ? r2(o.transferCost) : r2((o.total || 0) - (o.refundedAmount || 0));
        const balance = o.arSettled ? 0 : o.balance;
        const paid = r2(Math.max(0, invoiced - balance));
        return { orderNumber: o.orderNumber, customer: o.customerName || 'WALK-IN', date: o.createdAt, due: o.arDueDate || null, method: paymentLabel(o), total: invoiced, paid, balance,
          affiliate: o.arAccount === '170400', status: balance <= 0.004 ? 'Settled' : paid > 0.004 ? 'Partly paid' : 'Outstanding' };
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

      const [arBooks, apBooks, dueBooks] = await Promise.all([control('120', 'debit'), control('220', 'credit'), control('170400', 'debit')]);
      res.json({ success: true, asOf: new Date(), ar: { owed, all, alreadyPaid, books: arBooks }, ap: { bills, books: apBooks }, dueFrom: { books: dueBooks }, purchases });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── Where the A/R and A/P lists and the ledger part ── the Books health
  // check gives one difference; this splits it by sale and bill, and by the
  // kind of entry that moved the account. Reads only.
  app.get('/api/reports/books-gap', verifyToken, requireStaff, requirePermission('reports.view'), requirePermission('accounting.view'), async (req, res) => {
    try {
      const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
      const byRef = async (code) => new Map((await M('JournalEntry').aggregate([{ $match: { 'lines.accountCode': code } }, { $unwind: '$lines' }, { $match: { 'lines.accountCode': code } },
        { $group: { _id: '$reference', d: { $sum: { $ifNull: ['$lines.debit', 0] } }, c: { $sum: { $ifNull: ['$lines.credit', 0] } }, n: { $sum: 1 }, desc: { $first: '$description' }, date: { $min: '$date' } } }])).map((x) => [String(x._id || ''), x]));
      const kind = (ref) => { const m = String(ref || '').match(/^([A-Z]+(?:-[A-Z]+)*)-/); return m ? m[1] : (ref ? 'Sale (order number)' : 'No reference'); };

      // A/R: each open sale, what the list says it owes against what the
      // ledger holds for it (its sale entry and every collection on it).
      const ar = await byRef('120000');
      const orders = await M('Order').find({ ...scope, status: { $in: RECEIVABLE_STATUSES }, paymentMethod: { $ne: 'Cash' }, isComplimentary: { $ne: true }, arSettled: { $ne: true }, paidAtSale: { $ne: true }, isParked: { $ne: true }, arAccount: { $ne: '170400' } },
        { orderNumber: 1, customerName: 1, createdAt: 1, status: 1, total: 1, arPaidAmount: 1, refundedAmount: 1, importRef: 1, isBackdated: 1, paymentMethod: 1, payments: 1 }).lean();
      const used = new Set();
      // Index references by the order number they end with, so this is not N x M.
      const tail = new Map();
      for (const r of ar.keys()) for (const base of new Set([r, r.replace(/-\d{1,2}$/, '')])) { const parts = base.split('-'); for (let k = 0; k < parts.length; k++) { const t = parts.slice(k).join('-'); if (!tail.has(t)) tail.set(t, []); tail.get(t).push(r); } }
      const sourceOf = (o) => (o.status !== 'Completed' ? 'Opening balance' : o.importRef ? 'Imported' : o.isBackdated ? 'Backdated by hand' : 'Till / portal');
      const rows = orders.map((o) => {
        const list = r2(Math.max(0, (Number(o.total) || 0) - (Number(o.refundedAmount) || 0) - (Number(o.arPaidAmount) || 0)));
        const on = String(o.orderNumber || '');
        const refs = new Set([...(tail.get(on) || [])]);
        for (const r of refs) used.add(r);
        const ledger = r2([...refs].reduce((t, r) => t + ar.get(r).d - ar.get(r).c, 0));
        return { orderNumber: on, customer: o.customerName || 'WALK-IN', date: o.createdAt, source: sourceOf(o), method: paymentLabel(o), list, ledger, gap: r2(list - ledger), entries: [...refs] };
      });
      const off = rows.filter((x) => Math.abs(x.gap) > 0.009);
      const bySource = {};
      for (const x of off) { const b = (bySource[x.source] ||= { source: x.source, sales: 0, gap: 0, neverPosted: 0 }); b.sales++; b.gap = r2(b.gap + x.gap); if (!x.entries.length) b.neverPosted++; }
      // What else moved A/R: entries that belong to no open sale.
      const otherAr = {};
      for (const [r, x] of ar) { if (used.has(r)) continue; const k = kind(r); const b = (otherAr[k] ||= { kind: k, entries: 0, net: 0, sample: r, description: x.desc || '' }); b.entries++; b.net = r2(b.net + x.d - x.c); }

      // A/P: bills against their entries, and everything else in 220000.
      const ap = await byRef('220000');
      const bills = await M('Bill').find({ ...scope, status: { $in: ['Approved', 'Partially Paid'] } }, { billNumber: 1, supplierName: 1, createdAt: 1, amount: 1, paidAmount: 1, journalEntryRef: 1, status: 1 }).lean();
      const notPosted = bills.filter((b) => !b.journalEntryRef || !ap.has(String(b.journalEntryRef)))
        .map((b) => ({ billNumber: b.billNumber, supplier: b.supplierName || '', date: b.createdAt, status: b.status, unpaid: r2((b.amount || 0) - (b.paidAmount || 0)), journalEntryRef: b.journalEntryRef || '' }));
      const apByKind = {};
      for (const [r, x] of ap) { const k = kind(r); const b = (apByKind[k] ||= { kind: k, entries: 0, net: 0, sample: r, description: x.desc || '' }); b.entries++; b.net = r2(b.net + x.c - x.d); }

      const sortGap = (a, b) => Math.abs(b.gap ?? b.net) - Math.abs(a.gap ?? a.net);
      res.json({ success: true,
        ar: { list: r2(rows.reduce((t, x) => t + x.list, 0)), ledgerOnSales: r2(rows.reduce((t, x) => t + x.ledger, 0)), bySource: Object.values(bySource).sort(sortGap), sales: off.sort(sortGap).slice(0, 500), salesOff: off.length, other: Object.values(otherAr).sort(sortGap) },
        ap: { notPosted, byKind: Object.values(apByKind).sort(sortGap) } });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── Inventory roll-forward ── each item from the start of the range to its
  // end, through what came in, what was sold, what was transferred out and
  // everything else, from the stock card. The end is worked back from stock
  // on hand now through what moved after the range, so it always ties.
  // Quantities in base units; the client values them at cost and at SRP.
  app.get('/api/reports/inventory-rollforward', verifyToken, requireStaff, requirePermission('reports.view'), async (req, res) => {
    try {
      const { start, end } = req.query;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(end)) || start > end) return res.status(400).json({ success: false, error: 'A valid start and end date are both required.' });
      const from = dayStart(start); const to = dayEnd(end);
      const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
      const items = await M('Inventory').find(scope, { itemCode: 1, itemName: 1, unit: 1, unitCost: 1, stockQty: 1 }).lean();
      const ids = items.map((i) => String(i._id));
      const cards = await M('StockCard').find({ inventoryId: { $in: ids }, date: { $gte: from } }, { inventoryId: 1, type: 1, reference: 1, date: 1, qtyChange: 1 }).lean();
      // Sales that were stock transfers count as transfers out.
      const saleRefs = [...new Set(cards.filter((c) => c.type === 'Sale' && c.reference && c.date <= to).map((c) => String(c.reference)))];
      const moved = new Set(saleRefs.length ? (await M('Order').find({ ...scope, orderNumber: { $in: saleRefs }, ...transferOrderFilter() }, { orderNumber: 1, paymentMethod: 1, payments: 1 }).lean()).filter(isTransferOrder).map((o) => String(o.orderNumber)) : []);
      const t = new Map(ids.map((id) => [id, { after: 0, purchases: 0, sales: 0, transfersOut: 0, transfersIn: 0, other: 0 }]));
      for (const c of cards) {
        const x = t.get(String(c.inventoryId)); if (!x) continue;
        const q = Number(c.qtyChange) || 0;
        if (c.date > to) { x.after += q; continue; }
        if (c.type === 'Restock' || c.type === 'Initial') x.purchases += q;
        else if (c.type === 'Sale' && moved.has(String(c.reference))) x.transfersOut -= q;
        else if (c.type === 'Sale') x.sales -= q;
        else if (c.type === 'Transfer Out') x.transfersOut -= q;
        else if (c.type === 'Transfer In') x.transfersIn += q;
        else x.other += q;
      }
      const rows = items.map((i) => {
        const x = t.get(String(i._id));
        const ending = (Number(i.stockQty) || 0) - x.after;
        const beginning = ending - x.purchases - x.transfersIn + x.sales + x.transfersOut - x.other;
        return { invId: String(i._id), itemCode: i.itemCode || '', itemName: i.itemName || '', unit: i.unit || '', unitCost: Number(i.unitCost) || 0,
          beginning, purchases: x.purchases, transfersIn: x.transfersIn, sales: x.sales, transfersOut: x.transfersOut, other: x.other, ending };
      }).filter((r) => [r.beginning, r.purchases, r.transfersIn, r.sales, r.transfersOut, r.other, r.ending].some((v) => Math.abs(v) > 1e-9));
      res.json({ success: true, rows });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });
}

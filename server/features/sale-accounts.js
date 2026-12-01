// Imported sales with no client account: a person reviews each and links them
// (superadmin). Only the link changes - no amount, no entry, no stock - and every
// Apply is one batch that can be undone.
import { captureError } from '../lib/errorLog.js';
import { arBalance, resolveCreditLimit, isReceivableStatus, RECEIVABLE_STATUSES } from '../lib/credit.js';
import { isReceivableMethod } from '../lib/ledger.js';
import { groupUnlinked } from '../lib/unlinkedSales.js';

const NONE = { $in: [null, ''] };
const LIMIT = 20000;

export default function registerSaleAccounts(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireSuperAdmin, logAudit, emitToMgr } = ctx;
  const Batch = mongoose.models.SaleAccountBatch || mongoose.model('SaleAccountBatch', new mongoose.Schema({
    businessType: String, tenantId: { type: mongoose.Schema.Types.ObjectId, default: null },
    clientId: String, clientName: String, customerName: String, linked: Number, total: Number, by: String,
    // A move: whose it was, and exactly how it was linked, so undo puts that back.
    moved: Boolean, fromName: String, was: { clientId: String, clientAccountId: String, batch: String },
    undoneAt: Date, undoneBy: String, undone: Number, kept: Number,
  }, { timestamps: true }));
  const Order = mongoose.model('Order'); const Client = mongoose.model('ClientAccount');
  const scopeOf = (req) => ({ businessType: BUSINESS_TYPE, ...tenantScope(req) });
  const unlinked = (req) => ({ ...scopeOf(req), isBackdated: true, status: { $in: RECEIVABLE_STATUSES }, clientAccountId: NONE, clientId: NONE });
  const fail = (req, res, err) => { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); };
  const owedOn = (o) => (isReceivableStatus(o.status) && !o.arSettled && !o.isComplimentary && isReceivableMethod(o.paymentMethod) ? arBalance(o) : 0);
  const round = (n) => Math.round(n * 100) / 100;
  const FIELDS = { orderNumber: 1, importRef: 1, customerName: 1, total: 1, status: 1, paymentMethod: 1, createdAt: 1, arPaidAmount: 1, refundedAmount: 1, arSettled: 1, paidAtSale: 1, isComplimentary: 1 };

  app.get('/api/sales/unlinked', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const [orders, clients, batches] = await Promise.all([
        Order.find(unlinked(req), FIELDS).sort({ createdAt: -1 }).limit(LIMIT).lean(),
        Client.find({}, { name: 1, clientCode: 1, isActive: 1 }).lean(),
        Batch.find(scopeOf(req)).sort({ createdAt: -1 }).limit(30).lean(),
      ]);
      const sales = orders.map((o) => ({ _id: String(o._id), orderNumber: o.orderNumber, importRef: o.importRef || '', customerName: o.customerName, date: o.createdAt, total: Number(o.total) || 0, paymentMethod: o.paymentMethod, owed: owedOn(o) }));
      res.json({ success: true, groups: groupUnlinked(sales, clients), batches, capped: orders.length === LIMIT });
    } catch (err) { fail(req, res, err); }
  });

  // What was asked for, checked: an active client, and only sales still with none.
  const readPick = async (req) => {
    const ids = [...new Set((Array.isArray(req.body?.orderIds) ? req.body.orderIds : []).map(String))];
    const { clientId } = req.body || {};
    if (!ids.length || ids.length > LIMIT || !ids.every((i) => /^[a-f0-9]{24}$/i.test(i))) return { error: 'Tick the sales to link.' };
    if (typeof clientId !== 'string' || !/^[a-f0-9]{24}$/i.test(clientId)) return { error: 'Pick the client account.' };
    const client = await Client.findById(clientId).lean();
    if (!client || client.isActive === false) return { error: 'That client account was not found or is not active.' };
    let filter = unlinked(req);
    if (req.body.from === 'ar') {
      // From a row of A/R: any sale there that is on nobody's account, however it
      // came in - and one whose account no longer exists is on nobody's.
      const refs = (await Order.find({ ...scopeOf(req), _id: { $in: ids } }, { clientId: 1, clientAccountId: 1 }).lean()).flatMap((o) => [o.clientId, o.clientAccountId]).filter(Boolean).map(String);
      const real = new Set((await Client.find({ _id: { $in: refs.filter((r) => mongoose.isValidObjectId(r)) } }, { _id: 1 }).lean()).map((c) => String(c._id)));
      const none = { $in: [null, '', ...refs.filter((r) => !real.has(r))] };
      filter = { ...scopeOf(req), status: { $in: RECEIVABLE_STATUSES }, clientAccountId: none, clientId: none };
    }
    const orders = await Order.find({ ...filter, _id: { $in: ids } }, FIELDS).lean();
    if (orders.length !== ids.length) return { error: `${ids.length - orders.length} of these already have an account or are no longer open to change. Refresh and look again.`, code: 409 };
    return { client, orders, filter };
  };
  const effect = async (req, { client, orders }) => {
    const id = String(client._id);
    const Settings = mongoose.model('Settings');
    const [mine, mode, globalLimit] = await Promise.all([
      Order.find({ ...scopeOf(req), status: { $in: RECEIVABLE_STATUSES }, $or: [{ clientAccountId: id }, { clientId: id }] }, FIELDS).lean(),
      Settings.findOne({ key: 'creditLimitMode' }).lean(), Settings.findOne({ key: 'globalCreditLimit' }).lean(),
    ]);
    const limit = resolveCreditLimit({ mode: mode?.value, globalLimit: globalLimit?.value, clientLimit: client.creditLimit });
    const before = round(mine.reduce((t, o) => t + owedOn(o), 0)); const adds = round(orders.reduce((t, o) => t + owedOn(o), 0));
    return { before, adds, after: round(before + adds), limit, overLimit: limit !== null && before + adds > limit + 0.005, count: orders.length, total: round(orders.reduce((t, o) => t + (Number(o.total) || 0), 0)) };
  };

  app.post('/api/sales/unlinked/preview', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = await readPick(req);
      if (p.error) return res.status(p.code || 400).json({ success: false, error: p.error });
      res.json({ success: true, client: { _id: p.client._id, name: p.client.name }, ...(await effect(req, p)) });
    } catch (err) { fail(req, res, err); }
  });

  app.post('/api/sales/unlinked/apply', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = await readPick(req);
      if (p.error) return res.status(p.code || 400).json({ success: false, error: p.error });
      const e = await effect(req, p); const id = String(p.client._id);
      const batch = await Batch.create({ ...scopeOf(req), clientId: id, clientName: p.client.name, customerName: p.orders[0].customerName, linked: 0, total: e.total, by: req.user?.name || '' });
      // Only those still with none: one linked in the meantime is left alone.
      const r = await Order.updateMany({ ...p.filter, _id: { $in: p.orders.map((o) => o._id) } }, { $set: { clientId: id, clientAccountId: id, accountLinkBatch: String(batch._id) } });
      await Batch.updateOne({ _id: batch._id }, { $set: { linked: r.modifiedCount } });
      await logAudit(req, { action: 'sales_linked_to_client', entity: 'ClientAccount', entityId: id, after: { batch: String(batch._id), client: p.client.name, linked: r.modifiedCount, total: e.total, orders: p.orders.map((o) => o.orderNumber) } });
      emitToMgr?.('erpUpdated');
      res.json({ success: true, linked: r.modifiedCount, batchId: String(batch._id), ...e });
    } catch (err) { fail(req, res, err); }
  });

  // One A/R row that is on the wrong client's account. Refused once money has been
  // collected on it: that payment (and any credit it used or left) is the first
  // client's, and would be left behind.
  const readMove = async (req) => {
    const { clientId, orderId, fromId } = req.body || {};
    const isId = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
    if (!isId(orderId) || !isId(clientId) || !isId(fromId)) return { error: 'Pick the client to move it to.' };
    const order = await Order.findOne({ ...scopeOf(req), _id: orderId }, { ...FIELDS, clientId: 1, clientAccountId: 1, accountLinkBatch: 1, arPayments: 1, reservationDeposits: 1 }).lean();
    if (!order) return { error: 'Sale not found.', code: 404 };
    const refs = [order.clientAccountId, order.clientId].filter((r) => isId(String(r || ''))).map(String);
    const real = new Map((await Client.find({ _id: { $in: refs } }, { name: 1, creditLimit: 1 }).lean()).map((c) => [String(c._id), c]));
    const from = refs.map((r) => real.get(r)).find(Boolean);
    if (!isReceivableStatus(order.status) || order.arSettled || !from || String(from._id) !== fromId) return { error: 'This sale changed since you looked. Refresh and look again.', code: 409 };
    if (Number(order.arPaidAmount) > 0 || (order.arPayments || []).length || (order.reservationDeposits || []).length) return { error: `${order.orderNumber} has money collected on it. Delete that collection first, move the sale, then record the collection again.`, code: 409 };
    if (refs.every((r) => r === clientId)) return { error: `It is already on that client's account.` };
    const client = await Client.findById(clientId).lean();
    if (!client || client.isActive === false) return { error: 'That client account was not found or is not active.' };
    return { client, from, order, orders: [order] };
  };
  const moveEffect = async (req, m) => {
    const to = await effect(req, m);
    const id = String(m.from._id);
    const before = round((await Order.find({ ...scopeOf(req), status: { $in: RECEIVABLE_STATUSES }, $or: [{ clientAccountId: id }, { clientId: id }] }, FIELDS).lean()).reduce((t, o) => t + owedOn(o), 0));
    // A sale linked to both already counts on the one it is going to.
    const both = [m.order.clientAccountId, m.order.clientId].map(String).includes(String(m.client._id));
    return { ...to, ...(both ? { adds: 0, after: to.before, overLimit: to.limit !== null && to.before > to.limit + 0.005 } : {}), from: { name: m.from.name, before, after: round(before - owedOn(m.order)) } };
  };
  app.post('/api/sales/move-account/preview', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const m = await readMove(req);
      if (m.error) return res.status(m.code || 400).json({ success: false, error: m.error });
      res.json({ success: true, client: { _id: m.client._id, name: m.client.name }, ...(await moveEffect(req, m)) });
    } catch (err) { fail(req, res, err); }
  });
  app.post('/api/sales/move-account/apply', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      const m = await readMove(req);
      if (m.error) return res.status(m.code || 400).json({ success: false, error: m.error });
      const e = await moveEffect(req, m); const id = String(m.client._id); const o = m.order;
      const batch = await Batch.create({ ...scopeOf(req), clientId: id, clientName: m.client.name, customerName: o.customerName, linked: 0, total: e.total, by: req.user?.name || '',
        moved: true, fromName: m.from.name, was: { clientId: o.clientId || '', clientAccountId: o.clientAccountId || '', batch: o.accountLinkBatch || '' } });
      const same = (v) => (v ? v : NONE);
      // Only if it is still exactly as it was read, with nothing collected since.
      const r = await Order.updateOne({ ...scopeOf(req), _id: o._id, status: o.status, clientId: same(o.clientId), clientAccountId: same(o.clientAccountId), arSettled: { $ne: true }, 'arPayments.0': { $exists: false } },
        { $set: { clientId: id, clientAccountId: id, accountLinkBatch: String(batch._id) } });
      if (!r.modifiedCount) { await Batch.deleteOne({ _id: batch._id }); return res.status(409).json({ success: false, error: 'This sale changed since you looked. Refresh and look again.' }); }
      await Batch.updateOne({ _id: batch._id }, { $set: { linked: 1 } });
      await logAudit(req, { action: 'sale_moved_to_client', entity: 'Order', entityId: o._id, after: { batch: String(batch._id), orderNumber: o.orderNumber, from: m.from.name, to: m.client.name, total: e.total } });
      emitToMgr?.('erpUpdated');
      res.json({ success: true, batchId: String(batch._id), ...e });
    } catch (err) { fail(req, res, err); }
  });

  app.post('/api/sales/unlinked/undo/:id', verifyToken, requireSuperAdmin, async (req, res) => {
    try {
      if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ success: false, error: 'Not found.' });
      const batch = await Batch.findOneAndUpdate({ ...scopeOf(req), _id: req.params.id, undoneAt: null }, { $set: { undoneAt: new Date(), undoneBy: req.user?.name || '' } }).lean();
      if (!batch) return res.status(404).json({ success: false, error: 'Not found, or already undone.' });
      // One moved to another account since is left where it was put.
      // A moved one goes back to whose it was - unless money was collected on it since.
      const back = batch.moved ? batch.was || {} : {};
      const r = await Order.updateMany({ ...scopeOf(req), accountLinkBatch: req.params.id, clientAccountId: batch.clientId, clientId: batch.clientId, ...(batch.moved ? { arSettled: { $ne: true }, 'arPayments.0': { $exists: false } } : {}) },
        { $set: { clientId: back.clientId || '', clientAccountId: back.clientAccountId || '', ...(back.batch ? { accountLinkBatch: back.batch } : {}) }, ...(back.batch ? {} : { $unset: { accountLinkBatch: 1 } }) });
      const kept = Math.max(0, (batch.linked || 0) - r.modifiedCount);
      await Batch.updateOne({ _id: batch._id }, { $set: { undone: r.modifiedCount, kept } });
      await logAudit(req, { action: 'sales_link_undone', entity: 'ClientAccount', entityId: batch.clientId, after: { batch: req.params.id, undone: r.modifiedCount, kept } });
      emitToMgr?.('erpUpdated');
      res.json({ success: true, undone: r.modifiedCount, kept });
    } catch (err) { fail(req, res, err); }
  });
}

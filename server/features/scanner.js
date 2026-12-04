// A phone as the packing scanner. A staff screen pairs: it shows a QR with a
// secret link; the phone opens it, the server confirms the link belongs to this
// business and who paired it, and every code the phone reads is sent to that
// staff screen over the socket. The link stops working when unpaired or after 12 hours.
import { randomBytes } from 'node:crypto';
import { captureError } from '../lib/errorLog.js';

const HOURS = 12;

export default function registerScanner(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, verifyToken, requireStaff, emitToOps, emitToMgr } = ctx;
  const ScanSession = mongoose.models.ScanSession || mongoose.model('ScanSession', new mongoose.Schema({
    businessType: { type: String, index: true },
    token: { type: String, unique: true },
    pairedBy: String, pairedById: String,
    expiresAt: Date, endedAt: Date, phoneSeenAt: Date, scans: { type: Number, default: 0 }, orderId: { type: mongoose.Schema.Types.ObjectId, default: null },
  }, { timestamps: true }));
  // One packing check per order, kept here so every screen showing it sees each scan at once.
  const PackState = mongoose.models.PackState || mongoose.model('PackState', new mongoose.Schema({
    businessType: { type: String, index: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, unique: true },
    counts: { type: Object, default: {} },
    wrong: { type: Array, default: [] },
    last: { type: Object, default: null },
  }, { timestamps: true, minimize: false }));
  const Order = mongoose.model('Order'); const Product = mongoose.model('Product');
  const stateOf = async (orderId) => (await PackState.findOne({ orderId, businessType: BUSINESS_TYPE }).lean()) || { counts: {}, wrong: [], last: null };
  const rowsOf = async (order) => {
    const ids = (order.items || []).map((i) => i.productId).filter(Boolean);
    const codes = new Map((await Product.find({ _id: { $in: ids } }, { productCode: 1 }).lean()).map((p) => [String(p._id), p.productCode || '']));
    return (order.items || []).map((i, idx) => ({ key: String(idx), name: i.name, qty: Number(i.quantity) || 0,
      code: String(i.productCode || codes.get(String(i.productId || '')) || '').trim().toUpperCase(), off: i.itemStatus === 'Cancelled' }));
  };
  const save = async (orderId, st) => {
    await PackState.updateOne({ orderId, businessType: BUSINESS_TYPE }, { $set: { counts: st.counts, wrong: st.wrong.slice(0, 30), last: st.last } }, { upsert: true });
    const out = { orderId: String(orderId), counts: st.counts, wrong: st.wrong.slice(0, 30), last: st.last };
    emit('packCheckUpdated', out);
    return out;
  };
  // A line scanned in full is ready; taken back below its quantity, it is being prepared again.
  const syncReady = async (orderId, counts) => {
    const order = await Order.findOne({ _id: orderId, businessType: BUSINESS_TYPE }, { items: 1, status: 1 }).lean();
    if (!order) return;
    const set = {}; const after = [];
    (order.items || []).forEach((it, i) => {
      const full = (counts[String(i)] || 0) >= (Number(it.quantity) || 0) && (Number(it.quantity) || 0) > 0;
      let st = it.itemStatus;
      if (full && ['Received', 'Preparing'].includes(st)) st = 'Finished';
      else if (!full && st === 'Finished') st = 'Preparing';
      if (st !== it.itemStatus) set[`items.${i}.itemStatus`] = st;
      if (st !== 'Cancelled') after.push(st);
    });
    // Everything scanned: the order is ready. A line taken back: it is being prepared again.
    const allDone = after.length > 0 && after.every((st) => st === 'Finished' || st === 'Delivered');
    if (allDone && order.status === 'Preparing') set.status = 'Ready';
    else if (!allDone && order.status === 'Ready' && Object.keys(set).length) set.status = 'Preparing';
    if (!Object.keys(set).length) return;
    await Order.updateOne({ _id: orderId }, { $set: set });
    emitToOps?.('orderUpdated', await Order.findById(orderId).lean());
  };
  const applyScan = async (orderId, rawCode) => {
    const order = await Order.findOne({ _id: orderId, businessType: BUSINESS_TYPE }, { items: 1, orderNumber: 1 }).lean();
    if (!order) return { ok: false, text: 'That order is gone.' };
    const rows = await rowsOf(order); const st = await stateOf(orderId); const counts = { ...(st.counts || {}) };
    const c = String(rawCode).trim().toUpperCase();
    const row = rows.find((r) => !r.off && r.code && r.code === c && (counts[r.key] || 0) < r.qty);
    let last;
    if (row) { counts[row.key] = (counts[row.key] || 0) + 1; last = { ok: true, code: c, text: `${row.name} ${counts[row.key]}/${row.qty}`, at: Date.now() }; }
    else {
      const extra = rows.some((r) => r.code === c);
      last = { ok: false, code: c, text: extra ? `${c}: already all scanned` : `${c}: not in ${order.orderNumber}`, at: Date.now() };
    }
    const wrong = last.ok ? (st.wrong || []) : [{ code: c, extra: !last.text.includes('not in'), at: last.at }, ...(st.wrong || [])];
    await save(orderId, { counts, wrong, last });
    if (last.ok) await syncReady(orderId, counts);
    return { ...last, orderNumber: order.orderNumber, done: rows.filter((r) => !r.off).every((r) => (counts[r.key] || 0) >= r.qty) };
  };
  const emit = (evt, data) => { emitToOps?.(evt, data); emitToMgr?.(evt, data); };
  const fail = (req, res, err) => { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); };
  const live = (token) => (typeof token === 'string' && /^[a-f0-9]{48}$/.test(token)
    ? ScanSession.findOne({ token, businessType: BUSINESS_TYPE, endedAt: null, expiresAt: { $gt: new Date() } })
    : null);

  app.post('/api/scanner/pair', verifyToken, requireStaff, async (req, res) => {
    try {
      const s = await ScanSession.create({ businessType: BUSINESS_TYPE, token: randomBytes(24).toString('hex'),
        pairedBy: req.user?.name || req.user?.username || 'Staff', pairedById: String(req.user?._id || req.user?.id || ''), expiresAt: new Date(Date.now() + HOURS * 3600e3) });
      res.json({ success: true, id: String(s._id), token: s.token, expiresAt: s.expiresAt });
    } catch (err) { fail(req, res, err); }
  });

  app.post('/api/scanner/:id/end', verifyToken, requireStaff, async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, error: 'Not found.' });
      await ScanSession.updateOne({ _id: req.params.id, businessType: BUSINESS_TYPE }, { $set: { endedAt: new Date() } });
      emit('scannerEnded', { sessionId: req.params.id });
      res.json({ success: true });
    } catch (err) { fail(req, res, err); }
  });

  // Which order the phone's scans go to: the Scan check last opened on the paired screen.
  app.post('/api/scanner/:id/order', verifyToken, requireStaff, async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.body?.orderId)) return res.status(400).json({ success: false, error: 'Not found.' });
      await ScanSession.updateOne({ _id: req.params.id, businessType: BUSINESS_TYPE }, { $set: { orderId: req.body.orderId } });
      res.json({ success: true });
    } catch (err) { fail(req, res, err); }
  });

  app.get('/api/pack-check/:orderId', verifyToken, requireStaff, async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.orderId)) return res.status(404).json({ success: false, error: 'Not found.' });
      const st = await stateOf(req.params.orderId);
      res.json({ success: true, counts: st.counts || {}, wrong: st.wrong || [], last: st.last || null });
    } catch (err) { fail(req, res, err); }
  });

  // By hand: one more or one less on a line, or start over.
  app.post('/api/pack-check/:orderId/adjust', verifyToken, requireStaff, async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.orderId)) return res.status(404).json({ success: false, error: 'Not found.' });
      const order = await Order.findOne({ _id: req.params.orderId, businessType: BUSINESS_TYPE }, { items: 1 }).lean();
      if (!order) return res.status(404).json({ success: false, error: 'Not found.' });
      const st = await stateOf(req.params.orderId);
      if (req.body?.reset) { const out = await save(req.params.orderId, { counts: {}, wrong: [], last: null }); await syncReady(req.params.orderId, {}); return res.json({ success: true, ...out }); }
      const rows = await rowsOf(order); const row = rows.find((r) => r.key === String(req.body?.key));
      if (!row) return res.status(400).json({ success: false, error: 'No such line.' });
      const counts = { ...(st.counts || {}) };
      counts[row.key] = Math.max(0, Math.min(row.qty, (counts[row.key] || 0) + (Number(req.body?.delta) > 0 ? 1 : -1)));
      const out = await save(req.params.orderId, { counts, wrong: st.wrong || [], last: st.last || null });
      await syncReady(req.params.orderId, counts);
      res.json({ success: true, ...out });
    } catch (err) { fail(req, res, err); }
  });

  // The phone: is this link real, for this business, and still paired?
  app.get('/api/scanner/link/:token', async (req, res) => {
    try {
      const s = await live(req.params.token);
      if (!s) return res.status(404).json({ success: false, error: 'This scanner link is not valid any more. Scan the QR on the logistics screen again.' });
      s.phoneSeenAt = new Date(); await s.save();
      emit('scannerConnected', { sessionId: String(s._id) });
      res.json({ success: true, businessType: BUSINESS_TYPE, pairedBy: s.pairedBy, expiresAt: s.expiresAt });
    } catch (err) { fail(req, res, err); }
  });

  // The phone picks the order it is scanning for, and sees that order's products and counts.
  app.get('/api/scanner/link/:token/orders', async (req, res) => {
    try {
      const s = await live(req.params.token);
      if (!s) return res.status(404).json({ success: false, error: 'This scanner link is not valid any more.' });
      const list = await Order.find({ businessType: BUSINESS_TYPE, status: { $in: ['Preparing', 'Ready'] }, isArchived: { $ne: true } },
        { orderNumber: 1, customerName: 1, status: 1, items: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(60).lean();
      res.json({ success: true, current: s.orderId ? String(s.orderId) : null,
        orders: list.map((o) => ({ _id: String(o._id), orderNumber: o.orderNumber, customerName: o.customerName || 'Walk-in', status: o.status,
          lines: (o.items || []).filter((i) => i.itemStatus !== 'Cancelled').length, qty: (o.items || []).reduce((t, i) => t + (i.itemStatus === 'Cancelled' ? 0 : Number(i.quantity) || 0), 0) })) });
    } catch (err) { fail(req, res, err); }
  });
  app.post('/api/scanner/link/:token/order', async (req, res) => {
    try {
      const s = await live(req.params.token);
      if (!s) return res.status(404).json({ success: false, error: 'This scanner link is not valid any more.' });
      if (!mongoose.isValidObjectId(req.body?.orderId)) return res.status(400).json({ success: false, error: 'Pick an order.' });
      const o = await Order.findOne({ _id: req.body.orderId, businessType: BUSINESS_TYPE, status: { $in: ['Preparing', 'Ready'] } }, { _id: 1 }).lean();
      if (!o) return res.status(404).json({ success: false, error: 'That order is not being prepared any more.' });
      await ScanSession.updateOne({ _id: s._id }, { $set: { orderId: o._id } });
      emit('scannerOrder', { sessionId: String(s._id), orderId: String(o._id) });
      res.json({ success: true });
    } catch (err) { fail(req, res, err); }
  });
  app.get('/api/scanner/link/:token/check', async (req, res) => {
    try {
      const s = await live(req.params.token);
      if (!s) return res.status(404).json({ success: false, error: 'This scanner link is not valid any more.' });
      if (!s.orderId) return res.json({ success: true, order: null });
      const o = await Order.findOne({ _id: s.orderId, businessType: BUSINESS_TYPE }, { orderNumber: 1, customerName: 1, status: 1, items: 1 }).lean();
      if (!o) return res.json({ success: true, order: null });
      const rows = await rowsOf(o); const st = await stateOf(o._id);
      res.json({ success: true, order: { _id: String(o._id), orderNumber: o.orderNumber, customerName: o.customerName || 'Walk-in', status: o.status,
        lines: rows.filter((r) => !r.off).map((r) => ({ key: r.key, name: r.name, code: r.code, qty: r.qty, scanned: Math.min(r.qty, (st.counts || {})[r.key] || 0) })) }, last: st.last || null });
    } catch (err) { fail(req, res, err); }
  });

  app.post('/api/scanner/link/:token/scan', async (req, res) => {
    try {
      const s = await live(req.params.token);
      if (!s) return res.status(404).json({ success: false, error: 'This scanner link is not valid any more.' });
      const code = String(req.body?.code || '').trim().slice(0, 80);
      if (!code) return res.status(400).json({ success: false, error: 'Nothing was read.' });
      if (s.scans > 20000) return res.status(429).json({ success: false, error: 'Too many scans on this link. Pair again.' });
      await ScanSession.updateOne({ _id: s._id }, { $inc: { scans: 1 }, $set: { phoneSeenAt: new Date() } });
      const p = await Product.findOne({ productCode: code, businessType: BUSINESS_TYPE }, { name: 1 }).lean();
      emit('scannerScan', { sessionId: String(s._id), code, at: Date.now() });
      const result = s.orderId ? await applyScan(s.orderId, code) : null;
      res.json({ success: true, code, product: p?.name || null, result });
    } catch (err) { fail(req, res, err); }
  });
}

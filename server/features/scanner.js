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
    expiresAt: Date, endedAt: Date, phoneSeenAt: Date, scans: { type: Number, default: 0 },
  }, { timestamps: true }));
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

  app.post('/api/scanner/link/:token/scan', async (req, res) => {
    try {
      const s = await live(req.params.token);
      if (!s) return res.status(404).json({ success: false, error: 'This scanner link is not valid any more.' });
      const code = String(req.body?.code || '').trim().slice(0, 80);
      if (!code) return res.status(400).json({ success: false, error: 'Nothing was read.' });
      if (s.scans > 20000) return res.status(429).json({ success: false, error: 'Too many scans on this link. Pair again.' });
      await ScanSession.updateOne({ _id: s._id }, { $inc: { scans: 1 }, $set: { phoneSeenAt: new Date() } });
      const p = await mongoose.model('Product').findOne({ productCode: code, businessType: BUSINESS_TYPE }, { name: 1 }).lean();
      emit('scannerScan', { sessionId: String(s._id), code, at: Date.now() });
      res.json({ success: true, code, product: p?.name || null });
    } catch (err) { fail(req, res, err); }
  });
}

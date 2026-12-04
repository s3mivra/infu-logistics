// "Need help" from the client portal. A client presses the red button; every
// signed-in staff screen shows it, with the client's email and phone, and keeps
// reminding until someone marks it handled.
import { captureError } from '../lib/errorLog.js';

export default function registerHelpRequests(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, verifyToken, verifyClientToken, requireStaff, emitToOps, emitToMgr, logAudit } = ctx;
  const HelpRequest = mongoose.models.HelpRequest || mongoose.model('HelpRequest', new mongoose.Schema({
    businessType: { type: String, index: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, index: true },
    clientName: String, clientCode: String, email: String, phone: String,
    message: { type: String, default: '' },
    status: { type: String, enum: ['Open', 'Handled'], default: 'Open', index: true },
    handledBy: String, handledAt: Date, note: String,
  }, { timestamps: true }));
  const ClientAccount = mongoose.model('ClientAccount');
  const emit = (evt, data) => { emitToOps?.(evt, data); emitToMgr?.(evt, data); };
  const fail = (req, res, err) => { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); };

  app.post('/api/client/help', verifyClientToken, async (req, res) => {
    try {
      const id = req.user?.clientId || req.user?._id;
      const me = req.user?.role === 'client' && id ? await ClientAccount.findById(id).lean() : null;
      if (!me) return res.status(403).json({ success: false, error: 'Client session required.' });
      const message = String(req.body?.message || '').trim().slice(0, 500);
      // One open request per client: pressing again adds to it instead of piling up.
      const open = await HelpRequest.findOne({ clientId: me._id, status: 'Open', businessType: BUSINESS_TYPE });
      if (open) {
        if (message) { open.message = open.message ? `${open.message}\n${message}` : message; await open.save(); }
        emit('helpRequest', open.toObject());
        return res.json({ success: true, request: open, again: true });
      }
      const r = await HelpRequest.create({ businessType: BUSINESS_TYPE, clientId: me._id, clientName: me.name || me.username, clientCode: me.clientCode || '', email: me.email || '', phone: me.phone || '', message });
      emit('helpRequest', r.toObject());
      res.json({ success: true, request: r });
    } catch (err) { fail(req, res, err); }
  });

  app.get('/api/client/help', verifyClientToken, async (req, res) => {
    try {
      const id = req.user?.clientId || req.user?._id;
      const open = await HelpRequest.findOne({ clientId: id, status: 'Open', businessType: BUSINESS_TYPE }).lean();
      res.json({ success: true, open: !!open, request: open });
    } catch (err) { fail(req, res, err); }
  });

  app.get('/api/help-requests', verifyToken, requireStaff, async (req, res) => {
    try {
      const requests = await HelpRequest.find({ businessType: BUSINESS_TYPE, status: 'Open' }).sort({ createdAt: 1 }).limit(50).lean();
      res.json({ success: true, requests });
    } catch (err) { fail(req, res, err); }
  });

  app.get('/api/help-requests/history', verifyToken, requireStaff, async (req, res) => {
    try {
      const f = { businessType: BUSINESS_TYPE };
      if (['Open', 'Handled'].includes(req.query.status)) f.status = req.query.status;
      const q = String(req.query.q || '').trim().slice(0, 60);
      if (q) { const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ clientName: rx }, { clientCode: rx }, { message: rx }]; }
      const requests = await HelpRequest.find(f).sort({ status: -1, createdAt: -1 }).limit(300).lean();
      res.json({ success: true, requests });
    } catch (err) { fail(req, res, err); }
  });

  app.post('/api/help-requests/:id/handle', verifyToken, requireStaff, async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, error: 'Not found.' });
      const by = req.user?.name || req.user?.username || 'Staff';
      const r = await HelpRequest.findOneAndUpdate({ _id: req.params.id, businessType: BUSINESS_TYPE, status: 'Open' },
        { $set: { status: 'Handled', handledBy: by, handledAt: new Date(), note: String(req.body?.note || '').trim().slice(0, 300) } }, { new: true }).lean();
      if (!r) return res.status(409).json({ success: false, error: 'Someone already handled it.' });
      await logAudit?.(req, { action: 'help_request_handled', entity: 'HelpRequest', entityId: r._id, after: { clientName: r.clientName, by } });
      emit('helpRequestHandled', { _id: String(r._id), handledBy: by });
      res.json({ success: true, request: r });
    } catch (err) { fail(req, res, err); }
  });
}

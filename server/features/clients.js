// clients routes - the customer-facing side of the business in one place.
//
// WHY a dedicated endpoint rather than joining on the client: answering "who is
// this client, what do they owe, and how close are they to their limit?" needs
// accounts, receivables and credit settings together. Composing that in the UI
// meant matching rows by NAME, which breaks the moment two clients share one.
// Here everything is keyed by account id.
import { roundMoney } from '../lib/money.js';
import { ageingBuckets, resolveCreditLimit, withArBalance, arBalance, DEFAULT_CREDIT_MODE, isReceivableStatus, RECEIVABLE_STATUSES } from '../lib/credit.js';

import { captureError } from '../lib/errorLog.js';
import { nameKey } from '../lib/unlinkedSales.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { businessDateStr } from '../lib/businessTime.js';

export default function registerClients(ctx) {
  const {
    app,
    IS_PROD,
    BUSINESS_TYPE,
    mongoose,
    tenantScope,
    Order,
    ClientAccount,
    Settings,
    verifyToken,
    requireStaff,
    requirePermission,
  } = ctx;

  // Viewing clients is an orders-domain concern (who we sell to); the money
  // columns additionally require accounting.view - see below.
  const canViewClients = [requireStaff, requirePermission('orders.view')];

  // ── MERGE TWO CLIENTS ─────────────────────────────────────────────────────
  // The same customer recorded twice (a name cut short when it was promoted
  // from walk-in sales, a second account opened by mistake). Everything the
  // duplicate had moves to the account kept - its sales, quotations, advances,
  // reservations, reminders, special prices and credit balance - and the
  // duplicate is switched off and marked as merged, never deleted.
  // Owner only: it rewrites who every one of those records belongs to.
  app.post('/api/clients/:id/merge-into/:targetId', verifyToken, requireStaff, async (req, res) => {
    if (String(req.user?.role || '').toLowerCase() !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Only the owner can merge clients.' });
    }
    const { id, targetId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id) || !mongoose.Types.ObjectId.isValid(targetId)) return res.status(400).json({ success: false, error: 'Invalid client.' });
    if (id === targetId) return res.status(400).json({ success: false, error: 'Pick a different client to merge into.' });
    try {
      const moved = await mergeClients(req, id, targetId);
      res.json({ success: true, moved });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ success: false, error: err.message });
      captureError(req, err);
      res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
    }
  });

  // One client merged into another, in one transaction; throws { status } on a refusal.
  async function mergeClients(req, id, targetId) {
    const session = await mongoose.startSession();
    try {
      let moved = {};
      await session.withTransaction(async () => {
        // One after the other: a transaction cannot start with two reads at once.
        const from = await ClientAccount.findOne({ _id: id, ...tenantScope(req) }).session(session);
        const to = await ClientAccount.findOne({ _id: targetId, ...tenantScope(req) }).session(session);
        if (!from || !to) throw Object.assign(new Error('Client not found.'), { status: 404 });
        if (from.mergedInto) throw Object.assign(new Error('That client was already merged.'), { status: 409 });
        if (to.mergedInto) throw Object.assign(new Error('Merge into an account that is still in use.'), { status: 409 });
        const S = String(from._id), T = String(to._id);
        const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const M = (n) => mongoose.model(n);

        // Sales: by either link, and walk-in sales under the old name with no link.
        const byLink = await M('Order').updateMany({ businessType: BUSINESS_TYPE, clientAccountId: S }, { $set: { clientAccountId: T, customerName: to.name } }, { session });
        const byPortal = await M('Order').updateMany({ businessType: BUSINESS_TYPE, clientId: S }, { $set: { clientId: T, customerName: to.name } }, { session });
        const byName = await M('Order').updateMany({
          businessType: BUSINESS_TYPE, customerName: { $regex: `^${esc(from.name)}$`, $options: 'i' },
          $or: [{ clientAccountId: { $in: [null, ''] } }, { clientAccountId: { $exists: false } }],
          clientId: { $in: [null, '', undefined] },
        }, { $set: { clientAccountId: T, customerName: to.name } }, { session });
        moved.sales = (byLink.modifiedCount || 0) + (byPortal.modifiedCount || 0) + (byName.modifiedCount || 0);

        const tryModel = async (name, filter, update) => {
          try { const r = await M(name).updateMany(filter, update, { session }); return r.modifiedCount || 0; }
          catch (e) { if (/Schema hasn't been registered/.test(e.message)) return 0; throw e; }
        };
        moved.quotations = await tryModel('Quotation', { clientAccountId: from._id }, { $set: { clientAccountId: to._id, clientName: to.name } });
        moved.advances = await tryModel('Advance', { clientId: S }, { $set: { clientId: T, payeeName: to.name } });
        moved.reservations = await tryModel('Reservation', { clientId: S }, { $set: { clientId: T, clientName: to.name } });
        moved.reminders = await tryModel('CollectionReminder', { $or: [{ clientAccountId: from._id }, { clientKey: { $regex: `^${esc(from.name)}$`, $options: 'i' } }] },
          { $set: { clientAccountId: to._id, clientKey: to.name } });
        // Special prices on products: the kept account takes the duplicate's
        // wherever it has none of its own for that product.
        const prods = await M('Product').find({ $or: [{ 'clientDiscounts.clientId': S }, { 'clientBulkBreaks.clientId': S }] }).session(session);
        for (const p of prods) {
          const hasOwnDisc = (p.clientDiscounts || []).some(d => d.clientId === T);
          p.clientDiscounts = (p.clientDiscounts || []).filter(d => !(d.clientId === S && hasOwnDisc)).map(d => (d.clientId === S ? Object.assign(d, { clientId: T }) : d));
          const hasOwnBreaks = (p.clientBulkBreaks || []).some(b => b.clientId === T);
          p.clientBulkBreaks = (p.clientBulkBreaks || []).filter(b => !(b.clientId === S && hasOwnBreaks)).map(b => (b.clientId === S ? Object.assign(b, { clientId: T }) : b));
          await p.save({ session });
        }
        moved.prices = prods.length;

        // Money held for the duplicate is the kept account's now.
        if ((Number(from.creditBalance) || 0) > 0) {
          to.creditBalance = roundMoney((Number(to.creditBalance) || 0) + Number(from.creditBalance));
          moved.creditBalance = roundMoney(Number(from.creditBalance));
          from.creditBalance = 0;
        }
        // Fill in what the kept account is missing (phone, email, TIN, address).
        for (const f of ['phone', 'email', 'tin', 'registeredName', 'registeredAddress', 'contactNotes']) {
          if (!to[f] && from[f]) to[f] = from[f];
        }
        from.isActive = false;
        from.mergedInto = to._id;
        from.mergedAt = new Date();
        // The login follows whoever has one: merging a client with a portal
        // account into one without leaves the kept record able to sign in.
        const takeLogin = from.source === 'portal' && to.source !== 'portal';
        if (takeLogin) {
          const login = { username: from.username, password: from.password };
          from.username = `${from.username}#merged-${S}`;
          from.source = 'pos';
          await from.save({ session });
          to.username = login.username; to.password = login.password; to.source = 'portal';
          moved.login = login.username;
        }
        await to.save({ session });
        if (!takeLogin) await from.save({ session });
        moved.from = { id: S, name: from.name, clientCode: from.clientCode };
        moved.into = { id: T, name: to.name, clientCode: to.clientCode };
      });
      try { await ctx.logAudit?.(req, { action: 'merge', entity: 'ClientAccount', entityId: targetId, after: moved }); } catch { /* best-effort */ }
      return moved;
    } finally { session.endSession(); }
  }

  // Walk-in records made beside a client that already had the name (before
  // the promotion learned to look for one). Each pairs with the client it
  // copies: one with a portal login first, else the oldest other record.
  const nameKey = (n) => String(n || '').trim().replace(/\s+/g, ' ').toUpperCase();
  async function walkInDuplicates(req) {
    const all = await ClientAccount.find({ mergedInto: { $in: [null, undefined] }, ...tenantScope(req) }, { name: 1, clientCode: 1, source: 1, createdAt: 1, username: 1 }).sort({ createdAt: 1 }).lean();
    const groups = new Map();
    for (const c of all) { const k = nameKey(c.name); if (!k) continue; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
    const pairs = [];
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const keep = list.find((c) => c.source === 'portal') || list[0];
      for (const c of list) if (c !== keep && c.source === 'pos') pairs.push({ from: { _id: String(c._id), name: c.name, clientCode: c.clientCode || '' }, into: { _id: String(keep._id), name: keep.name, clientCode: keep.clientCode || '', hasLogin: keep.source === 'portal' } });
    }
    return pairs;
  }
  const ownerOnly = (req, res) => {
    if (String(req.user?.role || '').toLowerCase() === 'superadmin') return true;
    res.status(403).json({ success: false, error: 'Only the owner can merge clients.' }); return false;
  };
  app.get('/api/clients/walk-in-duplicates', verifyToken, requireStaff, async (req, res) => {
    if (!ownerOnly(req, res)) return;
    try { res.json({ success: true, pairs: await walkInDuplicates(req) }); }
    catch (err) { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); }
  });
  app.post('/api/clients/walk-in-duplicates/merge', verifyToken, requireStaff, async (req, res) => {
    if (!ownerOnly(req, res)) return;
    try {
      const pairs = await walkInDuplicates(req);
      const merged = []; const failed = [];
      for (const p of pairs) {
        try { await mergeClients(req, p.from._id, p.into._id); merged.push(p); }
        catch (err) { failed.push({ ...p, error: err.message }); }
      }
      res.json({ success: true, merged, failed });
    } catch (err) { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); }
  });

  // An order belongs to a client through EITHER field: portal orders carry
  // clientId, cashier-placed on-behalf orders carry clientAccountId.
  const orderMatchesClient = (id) => ({
    $or: [{ clientAccountId: String(id) }, { clientId: String(id) }],
  });

  // Statuses that represent live commercial exposure (mirrors the credit gate).
  const LIVE_STATUSES = { $nin: ['Cancelled', 'Voided', 'Refunded', 'Parked'] };

  app.get('/api/clients/summary', verifyToken, ...canViewClients, async (req, res) => {
    try {
      const showMoney = (() => {
        try { return ctx.hasPermission(req.user, 'accounting.view'); }
        catch { return false; }
      })();

      const [clients, modeRow, globalRow, vatOnRow, vatRateRow] = await Promise.all([
        ClientAccount.find({ mergedInto: { $in: [null, undefined] } }, { password: 0 }).sort({ name: 1 }).lean(),
        Settings.findOne({ key: 'creditLimitMode' }).lean(),
        Settings.findOne({ key: 'globalCreditLimit' }).lean(),
        Settings.findOne({ key: 'vatEnabled' }).lean(),
        Settings.findOne({ key: 'vatRate' }).lean(),
      ]);
      // The business's VAT, so each client shows what "VATable" means for them.
      const rawRate = Number(vatRateRow?.value);
      const vat = {
        enabled: vatOnRow?.value === true || vatOnRow?.value === 'true',
        rate: Number.isFinite(rawRate) ? (rawRate > 1 ? rawRate / 100 : rawRate) : 0.12,
      };
      const mode = modeRow?.value || DEFAULT_CREDIT_MODE;
      const globalLimit = globalRow?.value ?? null;

      const ids = clients.map(c => String(c._id));
      const clientMatch = {
        businessType: BUSINESS_TYPE,
        ...tenantScope(req),
        $or: [{ clientAccountId: { $in: ids } }, { clientId: { $in: ids } }],
      };
      // This used to load EVERY order any client had ever placed into memory
      // on each visit to the Clients screen - years of history to show a few
      // numbers. Lifetime figures are now summed by the database, and only the
      // orders still open on account (what ageing and exposure look at) come
      // back as documents - a set that shrinks as invoices are paid.
      const [stats, orders] = await Promise.all([
        Order.aggregate([
          { $match: clientMatch },
          { $project: {
              k: { $cond: [{ $in: ['$clientAccountId', ids] }, '$clientAccountId', '$clientId'] },
              status: 1, total: 1, createdAt: 1,
          } },
          { $group: {
              _id: '$k',
              orderCount: { $sum: 1 },
              completedCount: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } },
              lifetime: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, { $ifNull: ['$total', 0] }, 0] } },
              lastOrderAt: { $max: '$createdAt' },
          } },
        ]),
        Order.find({
          ...clientMatch,
          status: { $nin: ['Cancelled', 'Voided', 'Refunded', 'Parked'] },
          isParked: { $ne: true },
          paymentMethod: { $ne: 'Cash' },
          isComplimentary: { $ne: true },
          arSettled: { $ne: true }, paidAtSale: { $ne: true },
        }, {
          clientAccountId: 1, clientId: 1, total: 1, status: 1, createdAt: 1,
          paymentMethod: 1, isComplimentary: 1, arSettled: 1, isParked: 1, arPaidAmount: 1, refundedAmount: 1,
        }).lean(),
      ]);
      const statsByClient = new Map(stats.map(s => [String(s._id), s]));

      // Open customer deposits per client - money they have paid us ahead of
      // any order, which offsets what they owe.
      const depositByClient = new Map();
      if (showMoney && ctx.Advance) {
        const deps = await ctx.Advance.find({
          businessType: BUSINESS_TYPE, ...tenantScope(req),
          type: 'customer', clientId: { $in: ids }, status: { $in: ['Open', 'Partially Liquidated'] },
        }, { clientId: 1, amount: 1, liquidatedAmount: 1 }).lean();
        for (const d of deps) {
          const left = (Number(d.amount) || 0) - (Number(d.liquidatedAmount) || 0);
          depositByClient.set(d.clientId, (depositByClient.get(d.clientId) || 0) + left);
        }
      }

      const byClient = new Map(ids.map(id => [id, []]));
      for (const o of orders) {
        const key = (o.clientAccountId && byClient.has(String(o.clientAccountId)))
          ? String(o.clientAccountId)
          : (o.clientId && byClient.has(String(o.clientId)) ? String(o.clientId) : null);
        if (key) byClient.get(key).push(o);
      }

      const isLive = (o) =>
        !['Cancelled', 'Voided', 'Refunded', 'Parked'].includes(o.status) && o.isParked !== true;
      const isReceivable = (o) =>
        o.paymentMethod !== 'Cash' && o.isComplimentary !== true && o.arSettled !== true && !o.paidAtSale;

      const rows = clients.map(c => {
        const list = byClient.get(String(c._id)) || [];
        const limit = resolveCreditLimit({ mode, globalLimit, clientLimit: c.creditLimit });

        // Aged A/R uses COMPLETED sales only (a real book receivable), while
        // exposure counts everything committed - the same distinction the
        // credit gate and the ageing report already make.
        // withArBalance restates each order's `total` as its unpaid remainder, so
        // a partly collected invoice ages on what is left rather than face value.
        const aged = ageingBuckets(withArBalance(list.filter(o => isReceivableStatus(o.status) && isReceivable(o))));
        const exposure = +list
          .filter(o => isLive(o) && isReceivable(o))
          // What is still unpaid: a partly collected invoice counted at face value
          // put a client who had paid most of it over their limit (M107).
          .reduce((s, o) => s + Math.max(0, arBalance(o)), 0)
          .toFixed(2);

        const st = statsByClient.get(String(c._id));
        const lifetime = roundMoney(st?.lifetime || 0);
        const lastOrderAt = st?.lastOrderAt ? new Date(st.lastOrderAt).toISOString() : null;

        const base = {
          _id: String(c._id),
          clientCode: c.clientCode,
          name: c.name,
          username: c.username,
          isActive: c.isActive !== false,
          paymentMethod: c.paymentMethod,
          segments: c.segments || [],
          vatExempt: c.vatExempt === true,
          source: c.source || 'portal',
          orderCount: st?.orderCount || 0,
          completedCount: st?.completedCount || 0,
          lastOrderAt,
        };
        if (!showMoney) return base;
        return {
          ...base,
          lifetimeValue: lifetime,
          aged,
          exposure,
          creditLimit: limit,
          available: limit === null ? null : Math.max(0, Math.round((limit - exposure) * 100) / 100),
          overLimit: limit !== null && exposure > limit,
          deposits: Math.round((depositByClient.get(String(c._id)) || 0) * 100) / 100,
        };
      });

      res.json({ success: true, mode, globalLimit, showMoney, vat, clients: rows });
    } catch (err) {
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });

  // A single client's recent orders - loaded on demand when a row is expanded,
  // so the summary above stays one cheap call.

  // -- STATEMENT OF ACCOUNT --------------------------------------------------
  // GET /api/clients/:id/statement?start=YYYY-MM-DD&end=YYYY-MM-DD
  //
  // What a credit client actually asks for at the end of the month: not a list
  // of orders, but the running account - what they owed when the period opened,
  // every charge and every payment in date order, and what is left. The screens
  // so far could show a balance but never how it was arrived at, so a client
  // disputing their total had nothing to check it against and the collector had
  // nothing to send.
  //
  // The opening balance is computed rather than stored: every charge raised
  // before the window, less every payment received before it. That way the
  // statement reconciles to the ledger no matter which period is asked for.
  app.get('/api/clients/:id/statement', verifyToken, ...canViewClients, async (req, res) => {
    try {
      if (!ctx.hasPermission(req.user, 'accounting.view')) {
        return res.status(403).json({ success: false, error: 'Viewing a statement of account needs accounting access.' });
      }
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(404).json({ success: false, error: 'Not found' });
      }
      const client = await ClientAccount.findById(req.params.id, { password: 0 }).lean();
      if (!client) return res.status(404).json({ success: false, error: 'Not found' });

      // Default window: this month to date, on the business's own clock.
      const end = req.query.end ? dayEnd(req.query.end) : dayEnd(businessDateStr());
      const start = req.query.start
        ? dayStart(req.query.start)
        : dayStart(new Date(end.getFullYear(), end.getMonth(), 1));
      // A date the caller made up reaches Mongo as an Invalid Date and comes
      // back as a 500; it is a bad request, and saying so is more use.
      if ([start, end].some(d => Number.isNaN(d?.getTime?.()))) {
        return res.status(400).json({ success: false, error: 'Those dates are not readable. Use YYYY-MM-DD.' });
      }
      if (end < start) {
        return res.status(400).json({ success: false, error: 'The statement period ends before it starts.' });
      }

      // Every order this client was ever charged for. A statement that only
      // fetched the window could not know what was carried into it.
      const orders = await Order.find({
        businessType: BUSINESS_TYPE,
        ...tenantScope(req),
        ...orderMatchesClient(req.params.id),
        status: LIVE_STATUSES,
        createdAt: { $lte: end },
      }, {
        orderNumber: 1, billingNumber: 1, orNumber: 1, status: 1, total: 1, createdAt: 1,
        paymentMethod: 1, isComplimentary: 1, arSettled: 1, paidAtSale: 1, arPaidAmount: 1, refundedAmount: 1, arPayments: 1, refundHistory: 1,
        dueDate: 1, arAccount: 1, transferCost: 1,
      }).sort({ createdAt: 1 }).lean();

      // A charge is what went onto the account: a credit sale that is neither
      // complimentary nor settled in cash at the counter.
      const isCharge = (o) => o.paymentMethod !== 'Cash' && o.isComplimentary !== true && !o.paidAtSale;

      // Every movement, charges and payments alike, on one timeline.
      const moves = [];
      for (const o of orders) {
        if (!isCharge(o)) continue;
        moves.push({
          at: o.createdAt,
          kind: 'charge',
          reference: o.billingNumber && o.billingNumber !== o.orderNumber ? `${o.billingNumber} / ${o.orderNumber}` : (o.orderNumber || ''),
          orNumber: o.orNumber || '',
          description: o.arAccount === '170300' ? `Stock transfer ${o.orderNumber || ''} (at cost)`.trim() : `Order ${o.orderNumber || ''}`.trim(),
          dueDate: o.dueDate || null,
          // A stock transfer is owed at cost, not at its price.
          charge: Math.round((Number(o.arAccount === '170300' ? o.transferCost : o.total) || 0) * 100) / 100,
          payment: 0,
        });
        if ((Number(o.refundedAmount) || 0) > 0) {
          // Dated at the refund itself where we know it, so the running balance
          // drops on the day the credit was actually given.
          const lastRefund = (o.refundHistory || [])
            .filter(r => !String(r.reason || '').startsWith('EXCHANGE:'))
            .sort((a, b) => new Date(b.at) - new Date(a.at))[0];
          moves.push({
            at: lastRefund?.at || o.createdAt,
            kind: 'credit',
            reference: lastRefund?.reference || '',
            description: `Refund on ${o.billingNumber || o.orderNumber || 'account'}${lastRefund?.reason ? ` - ${lastRefund.reason}` : ''}`,
            charge: 0,
            payment: Math.round((Number(o.refundedAmount) || 0) * 100) / 100,
          });
        }
        // A sale paid in parts: what was paid at the sale itself is not a collection,
        // and without it the whole sale looked owed.
        const atSale = Math.round(((Number(o.arPaidAmount) || 0) - (o.arPayments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0)) * 100) / 100;
        if (atSale > 0.005) moves.push({ at: o.createdAt, kind: 'payment', reference: '', description: `Paid on ${o.billingNumber || o.orderNumber || 'account'} at the sale`, charge: 0, payment: atSale });
        for (const pmt of (o.arPayments || [])) {
          moves.push({
            at: pmt.collectionDate || pmt.createdAt || o.createdAt,
            kind: 'payment',
            reference: pmt.referenceNumber || '',
            description: `Payment on ${o.billingNumber || o.orderNumber || 'account'}${pmt.paymentMethod ? ` (${pmt.paymentMethod})` : ''}`,
            charge: 0,
            payment: Math.round((Number(pmt.amount) || 0) * 100) / 100,
          });
        }
      }
      moves.sort((a, b) => new Date(a.at) - new Date(b.at));

      const r2 = (n) => Math.round(n * 100) / 100;
      // Brought forward: everything that happened before the window opened.
      let opening = 0;
      for (const m of moves) {
        if (new Date(m.at) >= start) break;
        opening = r2(opening + m.charge - m.payment);
      }

      // The window itself, with the balance carried down each line - the column
      // a client reads first when checking a statement against their own books.
      let running = opening;
      const rows = [];
      let charges = 0, payments = 0;
      for (const m of moves) {
        const at = new Date(m.at);
        if (at < start || at > end) continue;
        running = r2(running + m.charge - m.payment);
        charges = r2(charges + m.charge);
        payments = r2(payments + m.payment);
        rows.push({ ...m, at, balance: running });
      }
      const closing = running;

      // Ageing of what is still open as of the statement date, so the client can
      // see which of it is overdue rather than just the total.
      const openCharges = orders
        .filter(o => isCharge(o) && isReceivableStatus(o.status) && o.arSettled !== true)
        .map(o => ({ createdAt: o.createdAt, total: o.arAccount === '170300' ? r2((Number(o.transferCost) || 0) - (Number(o.arPaidAmount) || 0)) : r2((Number(o.total) || 0) - (Number(o.refundedAmount) || 0) - (Number(o.arPaidAmount) || 0)) }))
        .filter(o => o.total > 0.005);
      const aged = ageingBuckets(openCharges, end);

      // Money they have already handed over that is not yet against an order -
      // it offsets what the statement says they owe.
      let deposits = 0;
      if (ctx.Advance) {
        const deps = await ctx.Advance.find({
          businessType: BUSINESS_TYPE, ...tenantScope(req),
          type: 'customer', clientId: String(client._id), status: { $in: ['Open', 'Partially Liquidated'] },
        }, { amount: 1, liquidatedAmount: 1 }).lean();
        deposits = r2(deps.reduce((t, d) => t + (Number(d.amount) || 0) - (Number(d.liquidatedAmount) || 0), 0));
      }

      // Sales under this client's exact name that are on nobody's account: not on
      // this statement until they are linked, so the statement says so.
      const key = nameKey(client.name);
      const first = key.split(' ')[0];
      const unlinked = first ? (await Order.find({
        businessType: BUSINESS_TYPE, ...tenantScope(req), status: { $in: RECEIVABLE_STATUSES },
        clientId: { $in: [null, ''] }, clientAccountId: { $in: [null, ''] }, paymentMethod: { $ne: 'Cash' }, isComplimentary: { $ne: true },
        customerName: new RegExp(first, 'i'),   // nameKey is letters, digits and spaces only
      }, { orderNumber: 1, customerName: 1, total: 1, createdAt: 1, status: 1, paymentMethod: 1, arPaidAmount: 1, refundedAmount: 1, arSettled: 1, paidAtSale: 1 }).limit(2000).lean())
        .filter((o) => nameKey(o.customerName) === key)
        .map((o) => ({ _id: String(o._id), orderNumber: o.orderNumber, date: o.createdAt, total: r2(Number(o.total) || 0), owed: o.arSettled ? 0 : r2(arBalance(o)) })) : [];

      res.json({
        success: true,
        unlinked,
        client: {
          _id: String(client._id), name: client.name, clientCode: client.clientCode,
          phone: client.phone || '', email: client.email || '',
          tin: client.tin || '', registeredName: client.registeredName || '',
          registeredAddress: client.registeredAddress || '',
          creditTermsDays: client.creditTermsDays ?? null,
        },
        period: { start, end },
        openingBalance: opening,
        rows,
        totals: { charges, payments },
        closingBalance: closing,
        aged,
        deposits,
        netDue: r2(closing - deposits),
      });
    } catch (err) {
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });

  app.get('/api/clients/:id/orders', verifyToken, ...canViewClients, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(404).json({ success: false, error: 'Not found' });
      }
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 25));
      const orders = await Order.find({
        businessType: BUSINESS_TYPE,
        ...tenantScope(req),
        ...orderMatchesClient(req.params.id),
      }, {
        orderNumber: 1, billingNumber: 1, status: 1, total: 1, paymentMethod: 1,
        createdAt: 1, arSettled: 1, arSettledAt: 1, arSettledMethod: 1, arSettledReference: 1, arSettledNote: 1, paidAtSale: 1, items: 1, arPaidAmount: 1, refundedAmount: 1,
      }).sort({ createdAt: -1 }).limit(limit).lean();

      res.json({
        success: true,
        orders: orders.map(o => ({ ...o, itemCount: (o.items || []).length, items: undefined })),
      });
    } catch (err) {
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });
}

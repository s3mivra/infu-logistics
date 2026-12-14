// client-portal routes - moved verbatim from server.js (feature-driven restructure).
// All models/helpers/middleware still live in server.js and arrive via ctx.
/* eslint-disable no-unused-vars */
import { PRIVACY_NOTICE_VERSION } from '../lib/legal.js';
import { title, partyName, lower } from '../lib/normalize.js';

// A credit limit of 0 means "cash only" and must survive as 0, while '' / null
// mean "no limit set". Truthiness would collapse those two into one.
const parseCreditLimit = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[,\s₱]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
};
// Payment terms in whole days. '' / null clears back to "no terms". Floored to a
// non-negative integer (0 = due on receipt).
const parseTermsDays = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.floor(Number(String(v).replace(/[,\s]/g, '')));
  return Number.isFinite(n) && n >= 0 ? n : null;
};

import { releaseCancelledOrderNumber } from '../lib/orderNumbers.js';
import { captureError } from '../lib/errorLog.js';
import { splitUpdate } from '../lib/changeApproval.js';
import { hasPermission, requirePermission } from '../lib/authz.js';
import { createHash } from 'node:crypto';
import { sendMail, mailConfigured, maskEmail } from '../lib/mailer.js';

// A used setup link is remembered by its hash only - never the link itself.
const usedTokenHash = (t) => createHash('sha256').update(String(t)).digest('hex');

export default function registerClientPortal(ctx) {
  const {
    app,
    io,
    server,
    express,
    http,
    Server,
    cors,
    helmet,
    cookieParser,
    Sentry,
    z,
    mongoose,
    bcrypt,
    jwt,
    compression,
    rateLimit,
    crypto,
    pino,
    pinoHttp,
    assertBalanced,
    debitAccountFor,
    suggestedSettleAccount,
    ACCOUNTS,
    EXPENSE_CATEGORIES,
    CODE_MAP,
    resolveUnit,
    displayToBase,
    effectiveDisplay,
    addBatch,
    consumeBatches,
    soonestExpiry,
    sortBatchesFEFO,
    batchesTotal,
    requireStaff,
    evaluateClientAccess,
    computePercentageTax,
    PERCENTAGE_TAX_RATE,
    validateDateRange,
    log,
    SENTRY_ON,
    IS_PROD,
    BUSINESS_TYPE,
    ENV_ORIGINS,
    allowedOrigins,
    corsOriginCheck,
    mkRef,
    resolveLinkedInventory,
    UNIT_TO_BASE,
    baseUnitsPerSale,
    escapeRegex,
    tenantScope,
    BCRYPT_ROUNDS,
    shiftCashFilter,
    ACCESS_TTL,
    REFRESH_TTL_MS,
    REFRESH_COOKIE,
    signAccessToken,
    hashToken,
    refreshCookieOptions,
    requireTrustedOrigin,
    issueSession,
    revokeUserSessions,
    validate,
    zName,
    zMoney,
    zRole,
    loginSchema,
    userCreateSchema,
    addonSchema,
    zRecipe,
    productSchema,
    comboSchema,
    discountSchema,
    roleSchema,
    modifierGroupSchema,
    mkSeqRef,
    loginLimiter,
    orderLimiter,
    generalApiLimiter,
    runStartupTasks,
    CategorySchema,
    Category,
    ModifierGroupSchema,
    ModifierGroup,
    SettingsSchema,
    Settings,
    TenantSchema,
    Tenant,
    tenantSchema,
    AddOnSchema,
    AddOn,
    ProductSchema,
    Product,
    ComboSchema,
    Combo,
    OrderSchema,
    Order,
    QRSessionSchema,
    QRSession,
    InventorySchema,
    Inventory,
    JournalEntrySchema,
    JournalEntry,
    InventoryMovementSchema,
    InventoryMovement,
    StockCardSchema,
    StockCard,
    ShiftSchema,
    Shift,
    ClockEntrySchema,
    ClockEntry,
    ownerUserIds,
    ownerIdentity,
    logAudit,
    PaymentMethodMapSchema,
    PaymentMethodMap,
    DEFAULT_PAYMENT_ACCOUNT_MAP,
    refreshPaymentMap,
    accountForPaymentMethod,
    ClosedPeriodSchema,
    ClosedPeriod,
    periodLockFor,
    AccountSchema,
    Account,
    BankDepositSchema,
    BankDeposit,
    DEFAULT_ACCOUNTS,
    CUSTOM_META,
    refreshCustomMeta,
    acctMeta,
    UserSchema,
    User,
    ClientAccountSchema,
    ClientAccount,
    ChangeRequest,
    RefreshSessionSchema,
    RefreshSession,
    RoleSchema,
    Role,
    AuditLogSchema,
    AuditLog,
    DiscountSchema,
    Discount,
    EODRecordSchema,
    EODRecord,
    CounterSchema,
    Counter,
    emitToOps,
    emitToAll,
    emitToMgr,
    getCategoryPrefix,
    generateNextSequence,
    scheduleMidnightArchive,
    validateOrderMath,
    normalBalanceForCode,
    reportLinesForItem,
    paymentChannel,
    parseClockAt,
    completedBreakMinutes,
    openBreak,
    BREAK_CAP_MIN,
    RevolvingFundSchema,
    RevolvingFund,
    RevolvingFundTxSchema,
    RevolvingFundTx,
    verifyToken,
    verifyClientToken,
    requireSuperAdmin,
    requireSuperOrAdmin,
    verifyOrderAuth,
  } = ctx;

// Clients sign in to a logistics business only. A cafe's customers order from
// the table QR code and have no account, so there the sign-in, the invitation
// and onboarding links and the client password reset do not exist - on the
// server too, not just hidden on the screens. Client records themselves (a
// name to bill, a balance owed) are still kept by both.
const clientLoginOnly = (req, res, next) => (BUSINESS_TYPE === 'log'
  ? next()
  : res.status(404).json({ success: false, error: 'Client sign-in is not part of this app.' }));

// Client login - returns a short-lived JWT with role='client' and pre-set paymentMethod
// aud:'client' - verified strictly by verifyClientToken on the client-portal
// routes, and rejected by verifyToken/requireStaff on every staff route.
const signClientToken = (client) => jwt.sign(
  { _id: client._id, clientId: String(client._id), username: client.username, name: client.name, role: 'client', paymentMethod: client.paymentMethod, aud: 'client' },
  process.env.JWT_SECRET,
  { expiresIn: '8h', algorithm: 'HS256' },
);
// Compared against when no account matches, so an unknown username costs the
// same bcrypt time as a wrong password - the timing no longer says which.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

app.post('/api/client-auth/login', clientLoginOnly, loginLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, error: 'Username and password are required.' });
    // Case-insensitive on purpose: new accounts store a lowercased username, but
    // accounts created before that change still hold mixed case. An exact match
    // would lock those clients out of their own portal.
    const client = await ClientAccount.findOne({
      username: { $regex: `^${escapeRegex(lower(username))}$`, $options: 'i' },
    });
    // One answer for every failure: a different message for an unknown or
    // inactive account told anyone which usernames exist.
    const match = await bcrypt.compare(String(password), client?.password || DUMMY_HASH);
    if (!client || !client.isActive || !match) return res.status(401).json({ success: false, error: 'Invalid credentials or account is inactive.' });
    const token = signClientToken(client);
    res.json({ success: true, token, client: { _id: String(client._id), clientCode: client.clientCode, username: client.username, name: client.name, paymentMethod: client.paymentMethod, theme: client.theme || null } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Forgot password by email, for clients: the email they gave at sign-up gets a
// one-time 30-minute link back to the client sign-in page.
const CLIENT_RESET_MIN = 30;
const sha256 = (t) => createHash('sha256').update(t).digest('hex');
app.post('/api/client-auth/forgot-password', clientLoginOnly, loginLimiter, async (req, res) => {
  try {
    const who = String(req.body?.name || '').trim().slice(0, 120);
    if (!who) return res.status(400).json({ success: false, error: 'Enter your username or email.' });
    if (!mailConfigured()) return res.status(503).json({ success: false, error: 'Email is not set up yet. Please contact us to reset your password.' });
    const rx = new RegExp(`^${escapeRegex(who)}$`, 'i');
    const c = await ClientAccount.findOne({ $or: [{ username: rx }, { email: who.toLowerCase() }], isActive: true }, { name: 1, email: 1 }).lean();
    if (!c || !c.email) return res.json({ success: true, message: 'If that account has an email saved, a reset link is on its way. Check your inbox (and spam).' });
    const token = crypto.randomBytes(32).toString('hex');
    await ClientAccount.updateOne({ _id: c._id }, { $set: { resetTokenHash: sha256(token), resetTokenExpires: new Date(Date.now() + CLIENT_RESET_MIN * 60000) } });
    const origin = String(req.get('origin') || ENV_ORIGINS?.[0] || '').replace(/\/$/, '');
    const sent = await sendMail({ to: c.email, subject: 'Reset your password', text: `Hi ${c.name},\n\nSomeone asked to reset the password for your account. To choose a new one, open this link within ${CLIENT_RESET_MIN} minutes:\n\n${origin}/client-login?reset=${token}\n\nIf it was not you, ignore this email - your password stays the same.` })
      .catch((err) => ({ ok: false, error: String(err?.message || err) }));
    // sendMail reports failure instead of throwing: say so, rather than "we sent it".
    if (!sent.ok) {
      captureError(req, new Error(`Password reset email failed: ${sent.error}`));
      return res.status(502).json({ success: false, error: 'We could not send the reset email right now. Try again later, or ask the owner to reset your password.' });
    }
    res.json({ success: true, sentTo: maskEmail(c.email), message: `We sent a reset link to ${maskEmail(c.email)}. Check your inbox (and spam).` });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});
app.post('/api/client-auth/reset-password', clientLoginOnly, loginLimiter, async (req, res) => {
  try {
    const token = String(req.body?.token || '').trim();
    const password = String(req.body?.password || '');
    if (password.length < 8) return res.status(400).json({ success: false, error: 'Use at least 8 characters for the new password.' });
    if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).json({ success: false, error: 'This reset link is not valid. Ask for a new one.' });
    const c = await ClientAccount.findOneAndUpdate(
      { resetTokenHash: sha256(token), resetTokenExpires: { $gt: new Date() } },
      { $set: { password: await bcrypt.hash(password, BCRYPT_ROUNDS), resetTokenHash: '', resetTokenExpires: null } },
      { returnDocument: 'after', projection: { _id: 1 } });
    if (!c) return res.status(400).json({ success: false, error: 'This reset link has expired or was already used. Ask for a new one.' });
    res.json({ success: true, message: 'Password changed. Sign in with the new one.' });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Logged-in client's own orders - drives the portal status sidebar.
app.get('/api/client/orders', verifyClientToken, async (req, res) => {
  try {
    const clientId = req.user?.clientId || req.user?._id;
    if (!clientId || req.user?.role !== 'client') {
      return res.status(403).json({ success: false, error: 'Client session required.' });
    }
    const orders = await Order.find(
      { clientId: String(clientId) },
      // orderNotes is the client's own text - it belongs on their order slip.
      { orderNumber: 1, billingNumber: 1, orNumber: 1, status: 1, total: 1, items: 1, paymentMethod: 1, createdAt: 1, transactionType: 1, clientReceived: 1, orderNotes: 1, revision: 1, 'amendments.revision': 1, 'amendments.at': 1, 'amendments.reason': 1, 'amendments.changes': 1,
        // What the portal needs to show a reservation, who cancelled, and whether it is paid (paid locks editing).
        reservedFor: 1, cancelledByClient: 1, editedByClientAt: 1, amountPaid: 1,
        // What came back, so their slip shows what they kept; and the fee, so it adds up.
        refundedAmount: 1, refundHistory: 1, deliveryFee: 1, feeLabel: 1, 'payments.amount': 1, 'arPayments.amount': 1, 'reservationDeposits.amount': 1 }
    ).sort({ createdAt: -1 }).limit(30).lean();
    // The client sees what was returned and for how much. Who entered it and the
    // reason staff typed stay ours; only "this was an exchange" goes out.
    for (const o of orders) {
      o.refundHistory = (o.refundHistory || []).map(h => ({
        at: h.at, amount: h.amount, items: (h.items || []).map(i => ({ name: i.name, qty: i.qty })),
        reason: String(h.reason || '').startsWith('EXCHANGE:') ? 'EXCHANGE:' : '',
      }));
    }
    res.json({ success: true, orders });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Client confirms they received a completed order (portal "I received my order").
app.post('/api/client/orders/:id/received', verifyClientToken, async (req, res) => {
  try {
    const clientId = req.user?.clientId || req.user?._id;
    if (!clientId || req.user?.role !== 'client') return res.status(403).json({ success: false, error: 'Client session required.' });
    const order = await Order.findOne({ _id: req.params.id, clientId: String(clientId) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (!['Completed', 'Delivered', 'Picked Up'].includes(order.status)) {
      return res.status(400).json({ success: false, error: 'Order is not ready yet.' });
    }
    order.clientReceived = true;
    await order.save();
    emitToOps('orderUpdated', order);
    res.json({ success: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Client cancels their OWN order while it is still Pending (placed, unpaid, not
// yet accepted into Preparing). No inventory/ledger has moved at this stage, so
// this is a pure status flip - nothing to reverse. Once staff move it to
// Preparing (payment confirmed) the client can no longer cancel from the portal.
app.post('/api/client/orders/:id/cancel', verifyClientToken, async (req, res) => {
  try {
    const clientId = req.user?.clientId || req.user?._id;
    if (!clientId || req.user?.role !== 'client') return res.status(403).json({ success: false, error: 'Client session required.' });
    const order = await Order.findOne({ _id: req.params.id, clientId: String(clientId) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (!['Pending', 'Reserved'].includes(order.status)) {
      return res.status(400).json({ success: false, error: 'Only a pending or reserved, unpaid order can be cancelled. Please contact us for changes.' });
    }
    // Paid on our side (in full or in part, or a deposit taken): the money has
    // to be refunded by us first, so the client cannot cancel it themselves.
    const paid = (order.payments || []).some(p => Number(p.amount) > 0) || Number(order.amountPaid) > 0
      || (order.arPayments || []).some(p => Number(p.amount) > 0) || (order.reservationDeposits || []).some(d => Number(d.amount) > 0);
    if (paid) {
      return res.status(400).json({ success: false, error: 'This order has been paid, so it cannot be cancelled here. Please contact us to arrange a refund.' });
    }
    const wasReserved = order.status === 'Reserved';
    order.status = 'Cancelled';
    order.cancelledByClient = true;
    order.cancelledBy = req.user?.name || order.customerName || 'Client';
    order.cancelledAt = new Date();
    await order.save();
    // The latest number goes back for the next order (lib/orderNumbers.js).
    try {
      const freed = await releaseCancelledOrderNumber(order._id);
      if (freed) order.orderNumber = freed.renamedTo;
    } catch (err) { captureError(req, err); }
    // Any stock set aside for it goes back on the shelf.
    try { if (ctx.releaseReservationsForOrder) await ctx.releaseReservationsForOrder(order._id, { by: order.cancelledBy }); } catch (err) { captureError(req, err); }
    try { await logAudit(req, { action: 'client_cancel', entity: 'Order', entityId: order._id, before: { status: wasReserved ? 'Reserved' : 'Pending' }, after: { orderNumber: order.orderNumber, by: order.cancelledBy, total: order.total } }); } catch { /* best effort */ }
    if (wasReserved) emitToMgr('mgrAlert', { kind: 'clientCancelled', ref: order.orderNumber, message: `${order.cancelledBy} cancelled reserved order ${order.orderNumber}.` });
    emitToOps('orderUpdated', order);
    emitToMgr('erpUpdated');
    res.json({ success: true, order });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Client changes their own RESERVED order: quantities (0 removes a line) and
// added products, while nothing is paid. Body: { changes: [{ index, quantity }],
// adds: [{ productId, quantity }] }. Re-priced at the client's current price,
// checked against free stock, recorded as an amendment and in the audit log.
app.post('/api/client/orders/:id/edit', verifyClientToken, async (req, res) => {
  try {
    const clientId = req.user?.clientId || req.user?._id;
    if (!clientId || req.user?.role !== 'client') return res.status(403).json({ success: false, error: 'Client session required.' });
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Order not found.' });
    const order = await Order.findOne({ _id: req.params.id, clientId: String(clientId) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    const paid = (order.payments || []).some(p => Number(p.amount) > 0) || Number(order.amountPaid) > 0
      || (order.arPayments || []).some(p => Number(p.amount) > 0) || (order.reservationDeposits || []).some(d => Number(d.amount) > 0);
    if (order.status !== 'Reserved' || paid || order.isParked || (order.items || []).some(i => (i.fulfilledQty || 0) > 0)) {
      return res.status(409).json({ success: false, error: 'Contact us to change this order.' });
    }
    const held = mongoose.modelNames().includes('Reservation') ? await mongoose.model('Reservation').countDocuments({ orderId: order._id, status: 'Open' }) : 0;
    if (held) return res.status(409).json({ success: false, error: 'Stock is already set aside for this order. Contact us to change it.' });
    if (!ctx.amendOrderCore) return res.status(503).json({ success: false, error: 'Editing is not available right now.' });
    return await ctx.amendOrderCore(req, res, order, { byClient: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── Client self-service ──────────────────────────────────────────────────────
// A client manages their own login and appearance. Scoped strictly to the
// account in their own token - never accepts an id from the request body.

const THEMES = ['default', 'light', 'yellow', 'ocean'];

const ownClient = async (req) => {
  const clientId = req.user?.clientId || req.user?._id;
  if (!clientId || req.user?.role !== 'client') return null;
  return ClientAccount.findById(clientId);
};

const ownDeposits = async (me) => {
  if (!ctx.Advance) return { balance: 0, items: [] };
  const rows = await ctx.Advance.find({
    businessType: BUSINESS_TYPE, clientId: String(me._id), type: 'customer',
    status: { $in: ['Open', 'Partially Liquidated'] },
  }, { advanceNumber: 1, amount: 1, liquidatedAmount: 1, purpose: 1, date: 1 }).sort({ date: -1 }).lean();
  const items = rows.map(a => ({
    number: a.advanceNumber, purpose: a.purpose || '', date: a.date,
    amount: a.amount, remaining: Math.round((a.amount - (a.liquidatedAmount || 0)) * 100) / 100,
  }));
  return { balance: Math.round(items.reduce((s, i) => s + i.remaining, 0) * 100) / 100, items };
};

app.get('/api/client/profile', verifyClientToken, async (req, res) => {
  try {
    const me = await ownClient(req);
    if (!me) return res.status(403).json({ success: false, error: 'Client session required.' });
    res.json({ success: true, profile: {
      _id: String(me._id), clientCode: me.clientCode, username: me.username,
      name: me.name, paymentMethod: me.paymentMethod, theme: me.theme || null,
      // Whether this buyer is quoted before they buy. The portal reads it to
      // decide whether the cart asks for a price or places an order.
      requiresQuote: me.requiresQuote === true,
      // Deposits they have paid ahead of an order, still unused. Staff apply
      // them to an order; the client only sees the balance and each deposit.
      deposits: await ownDeposits(me),
    } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.patch('/api/client/profile', verifyClientToken, async (req, res) => {
  try {
    const me = await ownClient(req);
    if (!me) return res.status(403).json({ success: false, error: 'Client session required.' });

    if (req.body.theme !== undefined) {
      const t = req.body.theme === null || req.body.theme === '' ? null : String(req.body.theme);
      if (t !== null && !THEMES.includes(t)) {
        return res.status(400).json({ success: false, error: 'Unknown theme.' });
      }
      me.theme = t;
    }

    if (req.body.username !== undefined) {
      const next = lower(String(req.body.username).trim());
      if (next.length < 3 || next.length > 40) {
        return res.status(400).json({ success: false, error: 'Username must be 3-40 characters.' });
      }
      if (!/^[a-z0-9._-]+$/.test(next)) {
        return res.status(400).json({ success: false, error: 'Username may use letters, digits, dot, dash and underscore only.' });
      }
      if (next !== lower(me.username)) {
        // Case-insensitive check: logins are matched case-insensitively, so two
        // accounts differing only by case would be indistinguishable at sign-in.
        const clash = await ClientAccount.findOne({
          _id: { $ne: me._id },
          username: { $regex: `^${escapeRegex(next)}$`, $options: 'i' },
        }).lean();
        if (clash) return res.status(409).json({ success: false, error: 'That username is already taken.' });
        me.username = next;
      }
    }

    await me.save();
    res.json({ success: true, profile: {
      _id: String(me._id), clientCode: me.clientCode, username: me.username,
      name: me.name, paymentMethod: me.paymentMethod, theme: me.theme || null,
    } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/client/password', verifyClientToken, async (req, res) => {
  try {
    const me = await ownClient(req);
    if (!me) return res.status(403).json({ success: false, error: 'Client session required.' });

    const current = String(req.body.currentPassword || '');
    const next = String(req.body.newPassword || '');
    if (next.length < 8) {
      return res.status(400).json({ success: false, error: 'New password must be at least 8 characters.' });
    }
    // Requiring the current password is what stops a stolen session token from
    // being escalated into permanent account takeover.
    if (!current || !(await bcrypt.compare(current, me.password))) {
      return res.status(401).json({ success: false, error: 'Current password is incorrect.' });
    }
    if (await bcrypt.compare(next, me.password)) {
      return res.status(400).json({ success: false, error: 'New password must be different.' });
    }
    me.password = await bcrypt.hash(next, BCRYPT_ROUNDS);
    // Every other session ends: changing a password because someone else knows
    // it has to lock that person out. This one carries on with a new token.
    me.sessionsValidFrom = new Date();
    await me.save();
    res.json({ success: true, message: 'Password changed.', token: signClientToken(me) });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// CRUD for client accounts - superadmin only. Reading the list is also open to
// the till (pos.use / orders.view): the POS customer picker and the invoice's
// bill-to need it. Staff get only those fields - no contact details, credit
// settings or login name.
const TILL_CLIENT_FIELDS = { name: 1, clientCode: 1, paymentMethod: 1, isActive: 1, isAffiliate: 1, segments: 1, assignedSalesperson: 1,
  requiresQuote: 1, isVatRegistered: 1, registeredName: 1, tin: 1, registeredAddress: 1, createdAt: 1 };
app.get('/api/client-accounts', verifyToken, requireStaff, async (req, res) => {
  try {
    const isSuper = String(req.user?.role || '').toLowerCase() === 'superadmin';
    if (!isSuper && !hasPermission(req.user, 'pos.use') && !hasPermission(req.user, 'orders.view')) {
      return res.status(403).json({ success: false, error: 'Forbidden: missing permission "pos.use".' });
    }
    const clients = isSuper
      ? await ClientAccount.find({ mergedInto: { $in: [null, undefined] } }, { password: 0 }).sort({ createdAt: -1 })
      : await ClientAccount.find({ isActive: { $ne: false } }, TILL_CLIENT_FIELDS).sort({ name: 1 }).lean();
    res.json({ success: true, clients });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── THIS CLIENT'S SPECIAL PRICING ────────────────────────────────────────────
// Reverse lookup: the override lives on the PRODUCT (clientDiscounts /
// clientBulkBreaks are arrays keyed by clientId), so "what deals does this
// client have" isn't a single document read - it's every product that
// mentions them. Surfaced on the client's own account view so an owner can
// see the whole picture (base rate, and any volume price) without opening
// each product one at a time.
app.get('/api/client-accounts/:id/pricing', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Client not found.' });
    const clientId = String(req.params.id);
    const products = await Product.find(
      { $or: [{ 'clientDiscounts.clientId': clientId }, { 'clientBulkBreaks.clientId': clientId }] },
      { name: 1, category: 1, basePrice: 1, clientDiscounts: 1, clientBulkBreaks: 1 },
    ).sort({ name: 1 }).lean();

    const rows = products.map(p => {
      const flat = (p.clientDiscounts || []).find(d => String(d.clientId) === clientId);
      const breaks = (p.clientBulkBreaks || [])
        .filter(b => String(b.clientId) === clientId)
        .map(b => ({ minQty: b.minQty, price: b.price }))
        .sort((a, b) => a.minQty - b.minQty);
      const basePrice = Number(p.basePrice) || 0;
      const flatPrice = flat ? Math.round(basePrice * (1 - (Number(flat.percent) || 0) / 100) * 100) / 100 : null;
      return {
        productId: p._id, name: p.name, category: p.category || '', basePrice,
        flatPercent: flat ? Number(flat.percent) || 0 : null,
        flatPrice,
        breaks,
      };
    });

    res.json({ success: true, products: rows });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Light contact-field sanitizers. Email format is validated loosely (there's
// no server-side deliverability check - nothing here sends mail); an invalid
// one is rejected rather than silently stored, so the collections/CRM views
// don't surface garbage. Empty is always allowed - these are optional.
const cleanEmail = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return null; // sentinel: invalid
  return s.slice(0, 254);
};
const cleanPhone = (v) => String(v ?? '').trim().slice(0, 40);

// clients.create. With no username and password the client gets an onboarding
// link and sets their own login - the only way staff below superadmin can add
// one. Choosing a login for a client, and the credit line and terms, stay
// superadmin (credit otherwise goes through the credit-request approval).
app.post('/api/client-accounts', verifyToken, requireStaff, requirePermission('clients.create'), async (req, res) => {
  try {
    const isSuper = String(req.user?.role || '').toLowerCase() === 'superadmin';
    const { username, password, name, paymentMethod, segments, phone, email, contactNotes, requiresQuote, isVatRegistered, tin, registeredName, registeredAddress } = req.body;
    const creditLimit = isSuper ? req.body.creditLimit : null;
    const creditTermsDays = isSuper ? req.body.creditTermsDays : null;
    // Usernames are stored lowercase so "KasaLokal" and "kasalokal" are the same
    // account - mixed case here is the classic duplicate-login bug.
    let cleanUsername = lower(username);
    const cleanName = partyName(name);
    if (!cleanName) return res.status(400).json({ success: false, error: 'Client name is required.' });
    const withLogin = !!(cleanUsername || password);
    if (withLogin && !isSuper) return res.status(403).json({ success: false, error: "Only the owner sets a client's login. Leave it blank - the client sets their own on the link." });
    if (withLogin && (!cleanUsername || !password)) return res.status(400).json({ success: false, error: 'Give both a username and a password, or neither.' });
    if (await ClientAccount.exists({ name: { $regex: `^${escapeRegex(cleanName)}$`, $options: 'i' } })) {
      return res.status(409).json({ success: false, error: `"${cleanName}" already exists.` });
    }
    if (withLogin) {
      const exists = await ClientAccount.findOne({ username: cleanUsername });
      if (exists) return res.status(409).json({ success: false, error: 'Username already taken.' });
    }
    const hashed = await bcrypt.hash(withLogin ? String(password) : crypto.randomBytes(32).toString('hex'), BCRYPT_ROUNDS);
    // A sign-in link only where clients sign in (see clientLoginOnly).
    const token = withLogin || BUSINESS_TYPE !== 'log' ? null : crypto.randomBytes(24).toString('hex');
    // A price tier changes what the client pays - the owner's call, like credit.
    const cleanSegments = isSuper && Array.isArray(segments) ? [...new Set(segments.map(s => String(s).trim()).filter(Boolean))] : [];
    // Standard customer ID format: CUS-1000-A0000 ("1000" is a fixed segment;
    // "A0000" is the zero-padded sequence - same "prefix-A + digits" convention
    // used for client/product codes elsewhere, just with the fixed segment folded
    // into the prefix so generateNextSequence's `${prefix}-A${seq}` template fits).
    const clientCode = await generateNextSequence(ClientAccount, 'CUS-1000', 'clientCode');
    const emailVal = cleanEmail(email);
    if (emailVal === null) return res.status(400).json({ success: false, error: 'Email is not a valid address.' });
    if (!withLogin) cleanUsername = `_pending_${clientCode.toLowerCase()}`;
    const client = await ClientAccount.create({ clientCode, username: cleanUsername, password: hashed,
      ...(token ? { onboardingToken: token, onboardingTokenExpiresAt: null } : {}), name: cleanName, paymentMethod: paymentMethod || 'Cash', creditLimit: parseCreditLimit(creditLimit), creditTermsDays: parseTermsDays(creditTermsDays), segments: cleanSegments, phone: cleanPhone(phone), email: emailVal, contactNotes: String(contactNotes ?? '').trim().slice(0, 1000), requiresQuote: requiresQuote === true, isVatRegistered: isVatRegistered === true, tin: String(tin ?? '').trim().slice(0, 30), registeredName: String(registeredName ?? '').trim().slice(0, 200), registeredAddress: String(registeredAddress ?? '').trim().slice(0, 300) });
    await logAudit(req, { action: 'create', entity: 'ClientAccount', entityId: client._id, after: { clientCode, name: cleanName } });
    res.json({ success: true, ...(token ? { onboardingPath: `/client-onboard/${token}` } : {}), client: { _id: client._id, clientCode: client.clientCode, username: client.username, name: client.name, paymentMethod: client.paymentMethod, isActive: client.isActive, creditLimit: client.creditLimit, creditTermsDays: client.creditTermsDays, segments: client.segments, phone: client.phone, email: client.email, contactNotes: client.contactNotes } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Bulk onboarding of a client list from the downloaded template.
//
// Deliberately does NOT take usernames or passwords from the sheet. Handing a
// spreadsheet the power to mint logins means credentials living in a file that
// gets emailed around, and one column of copy-paste deciding who can sign in
// as whom. Each imported client instead gets an unusable password and its own
// onboarding link, and chooses its own username and password when it redeems
// it - the same path a client invited one at a time already takes.
//
// So this creates the RECORD - the name, the credit terms, the contact details
// - and hands back a link per client. Nobody can log in until they have used
// theirs.
const CLIENT_IMPORT_MAX_ROWS = 500;
app.post('/api/client-accounts/import', verifyToken, requireStaff, requirePermission('clients.create'), async (req, res) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) return res.status(400).json({ success: false, error: 'No rows to import.' });
    if (rows.length > CLIENT_IMPORT_MAX_ROWS) {
      return res.status(400).json({ success: false, error: `Too many rows (${rows.length}) - import at most ${CLIENT_IMPORT_MAX_ROWS} at a time.` });
    }

    // One read rather than a findOne per row.
    const existing = await ClientAccount.find({}, { name: 1 }).lean();
    const seen = new Set(existing.map(c => String(c.name || '').toLowerCase()));

    const created = [];
    const skipped = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      try {
        const cleanName = partyName(r.name ?? r.Name ?? '');
        if (!cleanName) throw new Error('Client name is required.');
        if (seen.has(cleanName.toLowerCase())) throw new Error(`"${cleanName}" already exists.`);
        seen.add(cleanName.toLowerCase());

        const emailVal = cleanEmail(r.email ?? r.Email ?? '');
        if (emailVal === null) throw new Error('Email is not a valid address.');

        const clientCode = await generateNextSequence(ClientAccount, 'CUS-1000', 'clientCode');
        // Unusable until they onboard: a random hash nobody holds the input to.
        const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), BCRYPT_ROUNDS);
        const token = crypto.randomBytes(24).toString('hex');

        // The same rules as creating one client: a credit line or terms need
        // pricing.approve, and a segment (which sets the price tier) needs
        // pricing.tiers. The import used to let clients.create alone set a
        // P5,000,000 limit on 365-day terms.
        const mayCredit = hasPermission(req.user, 'pricing.approve');
        const mayTier = hasPermission(req.user, 'pricing.tiers');
        const segments = mayTier ? String(r.segments ?? r.Segments ?? '')
          .split(',').map(x => x.trim()).filter(Boolean) : [];

        const client = await ClientAccount.create({
          clientCode,
          // A placeholder that cannot be typed at a login box; replaced by the
          // client's own choice when they redeem the link.
          username: `_pending_${clientCode.toLowerCase()}`,
          password, name: cleanName,
          paymentMethod: String(r.paymentMethod ?? r['Payment Method'] ?? 'Cash').trim() || 'Cash',
          ...(mayCredit ? {
            creditLimit: parseCreditLimit(r.creditLimit ?? r['Credit Limit']),
            creditTermsDays: parseTermsDays(r.creditTermsDays ?? r['Credit Terms (days)']),
          } : {}),
          segments: [...new Set(segments)],
          phone: cleanPhone(r.phone ?? r.Phone ?? ''),
          email: emailVal,
          contactNotes: String(r.contactNotes ?? r.Notes ?? '').trim().slice(0, 1000),
          // A sign-in link only where clients sign in (see clientLoginOnly).
          ...(BUSINESS_TYPE === 'log' ? { onboardingToken: token, onboardingTokenExpiresAt: null } : {}),
        });

        created.push({
          row: i + 1, clientCode: client.clientCode, name: client.name,
          // The operator sends this on; it is the only way into the account.
          // The route the app actually serves - see App.jsx. Getting this
          // wrong hands the operator a list of links that all 404.
          ...(BUSINESS_TYPE === 'log' ? { onboardingPath: `/client-onboard/${token}` } : {}),
        });
      } catch (e) {
        skipped.push({ row: i + 1, error: e.message, data: r });
      }
    }

    await logAudit(req, { action: 'import', entity: 'ClientAccount', entityId: 'bulk', after: { created: created.length, skipped: skipped.length } });
    res.json({
      success: true, created: created.length, skipped, clients: created,
      note: BUSINESS_TYPE === 'log'
        ? 'No passwords were set. Each client has a 7-day onboarding link and picks their own username and password.'
        : 'Added as customers to bill. A cafe has no client sign-in, so no links were made.',
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.patch('/api/client-accounts/:id', verifyToken, requireStaff, requirePermission('clients.edit'), async (req, res) => {
  try {
    const { username, password, name, paymentMethod, isActive, creditLimit, creditTermsDays, segments, phone, email, contactNotes, requiresQuote, isVatRegistered, tin, registeredName, registeredAddress, assignedSalesperson, vatExempt } = req.body;
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) return res.status(404).json({ success: false, error: 'Client account not found.' });
    const update = {};
    // clients.edit is for everyday details. Three things on this record are
    // more than that, and each keeps the guard it has everywhere else:
    //   the login      - a new password is the owner's reset, with their own
    //                    password re-entered (reset-password below)
    //   the credit line - an approver's decision (credit-request below)
    //   the price tier  - whoever manages tiers
    // Without these, anyone who could correct a phone number could also sign
    // in as the client, or raise their credit limit past its approval.
    const isSuper = String(req.user?.role || '').toLowerCase() === 'superadmin';
    if (!isSuper) {
      if (password || username) return res.status(403).json({ success: false, error: "Only the owner can change a client's username or password." });
      if ((creditLimit !== undefined || creditTermsDays !== undefined) && !hasPermission(req.user, 'pricing.approve')) {
        return res.status(403).json({ success: false, error: 'A credit limit or payment terms change needs approval - send it as a credit request.' });
      }
      if (Array.isArray(segments) && !hasPermission(req.user, 'pricing.tiers')) {
        return res.status(403).json({ success: false, error: "Changing a client's price tier needs the price tiers permission." });
      }
    }
    // Which buyers are quoted before they buy. Sent explicitly so it can be
    // switched off again, not just on.
    if (typeof requiresQuote === 'boolean') update.requiresQuote = requiresQuote;
    // A VAT-registered buyer's invoice details. Sent explicitly so they can be
    // cleared again; without a TIN their invoice cannot support an input-VAT claim.
    if (typeof isVatRegistered === 'boolean') update.isVatRegistered = isVatRegistered;
    if (typeof vatExempt === 'boolean') update.vatExempt = vatExempt;
    if (tin !== undefined) update.tin = String(tin ?? '').trim().slice(0, 30);
    if (registeredName !== undefined) update.registeredName = String(registeredName ?? '').trim().slice(0, 200);
    if (registeredAddress !== undefined) update.registeredAddress = String(registeredAddress ?? '').trim().slice(0, 300);
    if (username) update.username = lower(username);
    if (name) update.name = partyName(name);
    if (paymentMethod) update.paymentMethod = paymentMethod;
    if (typeof isActive === 'boolean') update.isActive = isActive;
    if (typeof req.body.isAffiliate === 'boolean') update.isAffiliate = req.body.isAffiliate;
    // Sent explicitly (including '' / null to clear it back to "no limit").
    if (creditLimit !== undefined) update.creditLimit = parseCreditLimit(creditLimit);
    if (creditTermsDays !== undefined) update.creditTermsDays = parseTermsDays(creditTermsDays);
    if (Array.isArray(segments)) update.segments = [...new Set(segments.map(s => String(s).trim()).filter(Boolean))];
    // Contact fields - sent explicitly (including '' to clear). Email validated.
    if (phone !== undefined) update.phone = cleanPhone(phone);
    if (email !== undefined) {
      const emailVal = cleanEmail(email);
      if (emailVal === null) return res.status(400).json({ success: false, error: 'Email is not a valid address.' });
      update.email = emailVal;
    }
    if (contactNotes !== undefined) update.contactNotes = String(contactNotes ?? '').trim().slice(0, 1000);
    if (assignedSalesperson !== undefined) update.assignedSalesperson = String(assignedSalesperson ?? '').trim().slice(0, 100);
    if (password) { update.password = await bcrypt.hash(password, BCRYPT_ROUNDS); update.sessionsValidFrom = new Date(); }
    const before = await ClientAccount.findById(req.params.id, { creditLimit: 1, creditTermsDays: 1, clientCode: 1, name: 1 }).lean();
    const client = await ClientAccount.findByIdAndUpdate(req.params.id, { $set: update }, { returnDocument: 'after', select: '-password' });
    if (!client) return res.status(404).json({ success: false, error: 'Client account not found.' });
    // A credit line changed directly (by a superadmin) lands in the same trail
    // an approved request does - it used to leave no record at all.
    for (const [field, action] of [['creditLimit', 'CLIENT_CREDIT_LIMIT_CHANGED'], ['creditTermsDays', 'CLIENT_CREDIT_TERMS_CHANGED']]) {
      if (field in update && String(before?.[field] ?? '') !== String(update[field] ?? '')) {
        await AuditLog.create({ userId: req.user?.name || 'System', action, targetReference: client.clientCode || String(client._id),
          details: { name: client.name, field, oldValue: before?.[field] ?? null, newValue: update[field] ?? null, approvedBy: req.user?.name || '', viaApproval: false } }).catch(() => {});
      }
    }
    res.json({ success: true, client });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, error: 'Username already taken.' });
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// A change to a client's credit line, asked for by someone who keeps the
// books but may not set it. It is filed for an approver (pricing.approve) in
// the same queue as price changes; someone who holds that permission applies
// it at once, recorded the same way.
app.post('/api/client-accounts/:id/credit-request', verifyToken, requireStaff, requirePermission('accounting.manage'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Client account not found.' });
    const existing = await ClientAccount.findById(req.params.id).lean();
    if (!existing) return res.status(404).json({ success: false, error: 'Client account not found.' });
    const update = {};
    if (req.body?.creditLimit !== undefined) update.creditLimit = parseCreditLimit(req.body.creditLimit);
    if (req.body?.creditTermsDays !== undefined) update.creditTermsDays = parseTermsDays(req.body.creditTermsDays);
    if (!Object.keys(update).length) return res.status(400).json({ success: false, error: 'Give the new credit limit or terms.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ success: false, error: 'Say why - the approver reads it.' });
    const canApprove = hasPermission(req.user, 'pricing.approve');
    const { apply, pending } = splitUpdate({ entity: 'ClientAccount', existing, update, canApprove });
    if (canApprove && Object.keys(apply).length) {
      await ClientAccount.updateOne({ _id: existing._id }, { $set: apply });
      for (const [field, action] of [['creditLimit', 'CLIENT_CREDIT_LIMIT_CHANGED'], ['creditTermsDays', 'CLIENT_CREDIT_TERMS_CHANGED']]) {
        if (field in apply && String(existing[field] ?? '') !== String(apply[field] ?? '')) {
          await AuditLog.create({ userId: req.user?.name || 'System', action, targetReference: existing.clientCode || String(existing._id),
            details: { name: existing.name, field, oldValue: existing[field] ?? null, newValue: apply[field] ?? null, reason, approvedBy: req.user?.name || '', viaApproval: false } }).catch(() => {});
        }
      }
      return res.json({ success: true, applied: true });
    }
    if (!pending.length) return res.json({ success: true, applied: false, message: 'That is already the current credit line.' });
    const changeRequest = await ChangeRequest.create({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      entity: 'ClientAccount', entityId: String(existing._id), entityName: existing.name || '',
      changes: pending, reason, requestedBy: req.user?.name || '',
    });
    emitToMgr?.('mgrAlert', { kind: 'changeRequest', ref: existing.name, message: `${req.user?.name || 'Someone'} requested a credit change for ${existing.name}: ${pending.map(c => `${c.label} ${c.oldValue ?? 'none'} -> ${c.newValue ?? 'none'}`).join(', ')}.` });
    res.status(202).json({ success: true, applied: false, changeRequest, message: 'Sent for approval.' });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// A client's password is bcrypt-hashed - there is no "reveal the existing
// password" that doesn't mean storing it in reversible form, which we don't
// do. This resets it to a new one instead: the caller re-enters THEIR OWN
// password (proving it's really them, not a hijacked session), and the new
// client password is generated here and returned exactly once, in this
// response. It is never retrievable again after this - write it down/share it
// now, or reset again later.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; // no 0/O/1/l/I - avoids misread-on-paper
function generateClientPassword(length = 12) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
  return out;
}

app.post('/api/client-accounts/:id/reset-password', clientLoginOnly, verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const confirmPassword = String(req.body?.confirmPassword || '');
    if (!confirmPassword) return res.status(400).json({ success: false, error: 'Re-enter your own password to confirm.' });

    const me = await User.findById(req.user._id);
    if (!me || !(await bcrypt.compare(confirmPassword, me.password))) {
      return res.status(401).json({ success: false, error: 'Your password is incorrect.' });
    }

    const client = await ClientAccount.findById(req.params.id);
    if (!client) return res.status(404).json({ success: false, error: 'Client account not found.' });

    const newPassword = generateClientPassword();
    client.password = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    client.sessionsValidFrom = new Date();   // whoever was signed in with the old one is signed out
    await client.save();

    await logAudit(req, { action: 'reset_password', entity: 'ClientAccount', entityId: client._id, after: { username: client.username } });
    // The only response that ever carries this in plaintext.
    res.json({ success: true, newPassword, client: { _id: client._id, username: client.username, name: client.name } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── Client links, to copy ─────────────────────────────────────────────────────
// For the office: every client's portal sign-in link, and the onboarding link
// an admin has already issued, while it is still valid. Nothing here creates,
// renews or changes a link - an onboarding link sets the client's username and
// password, so issuing one stays with the superadmin (onboard-link above).
app.get('/api/client-accounts/links', clientLoginOnly, verifyToken, requireStaff, requirePermission('clients.links'), async (req, res) => {
  try {
    const clients = await ClientAccount.find({}, { name: 1, clientCode: 1, username: 1, isActive: 1, onboardingToken: 1, onboardingTokenExpiresAt: 1 })
      .sort({ name: 1 }).lean();
    res.json({
      success: true,
      signInPath: '/client-login',
      clients: clients.map(c => {
        const live = !!c.onboardingToken;   // a setup link stays good until it is used
        return {
          _id: c._id, name: c.name, clientCode: c.clientCode || '',
          // A placeholder (_pos_…, _pending_…) cannot be typed at a login box.
          hasLogin: !!c.username && !String(c.username).startsWith('_'), isActive: c.isActive !== false,
          onboardingPath: live ? `/client-onboard/${c.onboardingToken}` : null,
          onboardingExpiresAt: null,
        };
      }),
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── New client from a name only ───────────────────────────────────────────────
// Needs clients.invite: creates the client with just a name and
// returns its onboarding link (good until used). The client sets their own username and
// password when they redeem it, so the office never chooses a login. Nothing
// else (credit line, terms, payment method) can be set here.
app.post('/api/client-accounts/invite', clientLoginOnly, verifyToken, requireStaff, requirePermission('clients.invite'), async (req, res) => {
  try {
    // The name is optional: left blank, the client types their own when they
    // open the link, and until then the account shows under a placeholder.
    const typedName = partyName(req.body?.name ?? '');
    if (typedName && await ClientAccount.exists({ name: { $regex: `^${escapeRegex(typedName)}$`, $options: 'i' } })) {
      return res.status(409).json({ success: false, error: `"${typedName}" already exists.` });
    }
    const clientCode = await generateNextSequence(ClientAccount, 'CUS-1000', 'clientCode');
    const cleanName = typedName || `NEW CLIENT ${clientCode}`;
    const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), BCRYPT_ROUNDS);
    const token = crypto.randomBytes(24).toString('hex');
    const client = await ClientAccount.create({
      clientCode, username: `_pending_${clientCode.toLowerCase()}`, password, name: cleanName,
      namePending: !typedName,
      onboardingToken: token,
      onboardingTokenExpiresAt: null,   // good until used (or replaced)
    });
    await logAudit(req, { action: 'onboard_link_created', entity: 'ClientAccount', entityId: client._id, after: { clientCode, name: cleanName, namePending: !typedName } });
    res.json({ success: true, client: { _id: client._id, clientCode, name: cleanName, namePending: !typedName, onboardingPath: `/client-onboard/${token}` } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── Self-service onboarding link (#10) ────────────────────────────────────────
// Generate: superadmin-only, from the Command Center. The client then opens
// the link with NO auth at all (that's the point - they don't have a login
// yet), fills in their own details, and sets their own username/password.
// Staff who may create client links (clients.invite) may also renew one that
// ran out - but only for a client who never set a login. A client with a
// login keeps it: a fresh setup link would let whoever holds it take over.
app.post('/api/client-accounts/:id/onboard-link', clientLoginOnly, verifyToken, requireStaff, async (req, res) => {
  try {
    const isOwner = req.user.role === 'superadmin';
    if (!isOwner && !hasPermission(req.user, 'clients.invite')) return res.status(403).json({ success: false, error: 'You need the "Create client links" permission.' });
    const client = await ClientAccount.findById(req.params.id);
    if (!client) return res.status(404).json({ success: false, error: 'Client account not found.' });
    const hasLogin = !!client.username && !String(client.username).startsWith('_');
    if (!isOwner && hasLogin) return res.status(403).json({ success: false, error: 'This client already has a login - only the owner can issue a new setup link.' });
    const token = crypto.randomBytes(24).toString('hex');
    client.onboardingToken = token;
    client.onboardingTokenExpiresAt = null;   // good until used or replaced by a new one
    await client.save();
    await logAudit(req, { action: 'onboard_link_created', entity: 'ClientAccount', entityId: client._id, after: { clientCode: client.clientCode } });
    res.json({ success: true, token, expiresAt: client.onboardingTokenExpiresAt });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Public - no auth. The token itself IS the proof of authorization (mailed/
// handed to the client directly), same trust model as a password-reset link.
app.get('/api/client-onboard/:token', clientLoginOnly, async (req, res) => {
  try {
    const client = await ClientAccount.findOne({ onboardingToken: req.params.token }, { name: 1, namePending: 1, clientCode: 1, phone: 1, email: 1, onboardingTokenExpiresAt: 1 });
    if (!client) {   // no expiry: the link works until the client finishes setup or a new link replaces it
      // Setup already finished with this link: send them to sign in.
      if (await ClientAccount.exists({ onboardingTokensUsed: usedTokenHash(req.params.token) })) {
        return res.status(410).json({ success: false, used: true, signInPath: '/client-login', error: 'This account is already set up. Sign in with your username and password.' });
      }
      return res.status(404).json({ success: false, error: 'This link is invalid or was already used. If you already set up your account, sign in below; otherwise ask the shop for a new link.' });
    }
    // A placeholder name is not shown: the client is asked for their own.
    res.json({ success: true, client: { name: client.namePending ? '' : client.name, nameRequired: !!client.namePending, clientCode: client.clientCode, phone: client.phone, email: client.email } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/client-onboard/:token', clientLoginOnly, async (req, res) => {
  try {
    const client = await ClientAccount.findOne({ onboardingToken: req.params.token });
    if (!client) {   // no expiry: the link works until the client finishes setup or a new link replaces it
      // Setup already finished with this link: send them to sign in.
      if (await ClientAccount.exists({ onboardingTokensUsed: usedTokenHash(req.params.token) })) {
        return res.status(410).json({ success: false, used: true, signInPath: '/client-login', error: 'This account is already set up. Sign in with your username and password.' });
      }
      return res.status(404).json({ success: false, error: 'This link is invalid or was already used. If you already set up your account, sign in below; otherwise ask the shop for a new link.' });
    }
    const { name, phone, email, username, password } = req.body || {};
    const cleanUsername = lower(username);
    if (!cleanUsername || !password) return res.status(400).json({ success: false, error: 'Username and password are required.' });
    // The same rules as changing them later in the portal.
    if (String(password).length < 8) return res.status(400).json({ success: false, error: 'Password must be at least 8 characters.' });
    if (cleanUsername.length < 3 || cleanUsername.length > 40) return res.status(400).json({ success: false, error: 'Username must be 3-40 characters.' });
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(cleanUsername)) return res.status(400).json({ success: false, error: 'Username may use letters, digits, dot, dash and underscore only, and must start with a letter or digit.' });
    // Whatever its case: sign-in ignores case, so two accounts differing only
    // by case could not be told apart at the login box.
    const clash = await ClientAccount.findOne({ username: { $regex: `^${escapeRegex(cleanUsername)}$`, $options: 'i' }, _id: { $ne: client._id } });
    if (clash) return res.status(409).json({ success: false, error: 'That username is already taken - pick another.' });
    const emailVal = cleanEmail(email);
    if (emailVal === null) return res.status(400).json({ success: false, error: 'Email is not a valid address.' });

    const newName = partyName(name ?? '');
    if (client.namePending && !newName) return res.status(400).json({ success: false, error: 'Please enter your name or business name.' });
    if (newName && newName !== client.name) {
      // The name is how the shop finds this account - two accounts under one
      // name could not be told apart on an invoice or a statement.
      const taken = await ClientAccount.exists({ _id: { $ne: client._id }, name: { $regex: `^${escapeRegex(newName)}$`, $options: 'i' } });
      if (taken) return res.status(409).json({ success: false, error: 'An account with that name already exists. Add something to tell yours apart (a branch or location), or ask the shop.' });
      client.name = newName;
    }
    if (newName) client.namePending = false;
    if (phone !== undefined) client.phone = cleanPhone(phone);
    client.email = emailVal;
    client.username = cleanUsername;
    client.password = await bcrypt.hash(String(password), BCRYPT_ROUNDS);
    client.source = 'portal'; // now has a real, usable login
    client.sessionsValidFrom = new Date();   // a login issued again ends the sessions of the old one
    client.onboardingTokensUsed = [...(client.onboardingTokensUsed || []), usedTokenHash(req.params.token)].slice(-5);
    client.onboardingToken = null;
    client.onboardingTokenExpiresAt = null;
    // Finishing setup is agreeing to the notice the page shows beside the button.
    client.privacyNoticeAcceptedAt = new Date();
    client.privacyNoticeVersion = PRIVACY_NOTICE_VERSION;
    await client.save();

    res.json({ success: true, client: { clientCode: client.clientCode, username: client.username, name: client.name } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// clients.delete - only a client with no history. Orders, deposits, quotes,
// reservations and a store-credit balance all point at the account; deleting
// it would leave them naming nobody. Deactivate one of those instead.
app.delete('/api/client-accounts/:id', verifyToken, requireStaff, requirePermission('clients.delete'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) return res.status(404).json({ success: false, error: 'Client account not found.' });
    const client = await ClientAccount.findById(req.params.id).lean();
    if (!client) return res.status(404).json({ success: false, error: 'Client account not found.' });
    const id = String(client._id);
    const M = (n) => mongoose.model(n);
    const [orders, advances, reservations, quotes] = await Promise.all([
      M('Order').exists({ $or: [{ clientId: id }, { clientAccountId: id }] }),
      M('Advance').exists({ clientId: id }),
      M('Reservation').exists({ clientId: id }),
      M('Quotation').exists({ clientAccountId: client._id }),
    ]);
    const why = [orders && 'orders', advances && 'deposits', reservations && 'reservations', quotes && 'quotations',
      Math.abs(Number(client.creditBalance) || 0) > 0.004 && 'a credit balance'].filter(Boolean);
    if (why.length) {
      return res.status(409).json({ success: false, error: `${client.name} has ${why.join(', ')} - it can't be deleted. Deactivate it instead.` });
    }
    await ClientAccount.deleteOne({ _id: client._id });
    await logAudit(req, { action: 'delete', entity: 'ClientAccount', entityId: client._id, before: { clientCode: client.clientCode, name: client.name } });
    res.json({ success: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});
}

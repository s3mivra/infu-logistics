// finance routes - moved verbatim from server.js (feature-driven restructure).
// All models/helpers/middleware still live in server.js and arrive via ctx.
/* eslint-disable no-unused-vars */
import { sheetDay, SHEET_DATE_HELP } from '../lib/sheetDate.js';
import { sameName } from '../lib/caps.js';
import { positiveMoney } from '../lib/normalize.js';
import { buildOpeningEntry } from '../lib/setupBooks.js';
import { ageingBuckets, ageingByClient, resolveCreditLimit, resolveClientKey, arBalance, withArBalance, DEFAULT_CREDIT_MODE, RECEIVABLE_STATUSES } from '../lib/credit.js';
import { businessDateStr } from '../lib/businessTime.js';
import { INPUT_VAT } from '../lib/vatPosting.js';
import { loadVatConfig } from '../lib/vatSettings.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { captureError } from '../lib/errorLog.js';
import { isModuleEnabled } from '../lib/optionalModules.js';
// Action permissions. Each route below changes data, and was guarded only by
// "is staff" - so a plain staff account could, through the API, do what the
// permission catalogue reserves for a role that holds the matching
// .manage key (see lib/authz.js PERMISSIONS). `permit` is the same
// requirePermission the context hands out, imported under a short name so
// it reads the same in every file.
import { requirePermission as permit, requireAnyPermission as permitAny, hasPermission } from '../lib/authz.js';
import { roundMoney } from '../lib/money.js';
import { AR_PAYMENT_METHOD_FILTER } from '../lib/ledger.js';

import { atomic } from '../lib/atomicRoute.js';
import { csvCell } from '../lib/csv.js';
export default function registerFinance(ctx) {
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
    ManualJournal,
    MANUAL_JOURNAL_STATUSES,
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
    issueCheckVoucher,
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
    Supplier,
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
    requirePermission,
  } = ctx;

  // Accounting domain gates (superadmin bypasses inside requirePermission).
  // requireStaff is the floor (client-hostile + role allowlist), then the
  // granular permission. Viewing the books ≠ posting to them.
  const canViewAcct = [requireStaff, requirePermission('accounting.view')];
  const canPostAcct = [requireStaff, requirePermission('accounting.manage')];

// Accounting Ledger / Journal Entries - requires accounting.view (superadmin/finance/admin)
// Sorted by transaction `date` (chronological ledger, not entry-order) - so a
// BACKDATED entry sorts below every more-recent one and can fall off the
// default page entirely once there are more entries than the page size. The
// UI's initial load has no way to reach it without either raising the limit
// or searching - `search` (reference/description, case-insensitive) lets any
// entry be found regardless of how far back its date sorts it.
app.get('/api/journal', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const pageNum = Math.max(1, parseInt(req.query.page) || 1);
    const pageSize = Math.min(500, parseInt(req.query.limit) || 50);
    const q = {};
    const search = String(req.query.search || '').trim();
    if (search) {
      const rx = { $regex: escapeRegex(search), $options: 'i' };
      q.$or = [{ reference: rx }, { description: rx }];
    }
    const [entries, total] = await Promise.all([
      JournalEntry.find(q).sort({ date: -1 }).skip((pageNum - 1) * pageSize).limit(pageSize).lean(),
      JournalEntry.countDocuments(q)
    ]);
    // Which of these have been corrected or voided (the Ledger Editor marks them).
    const reversed = new Set((await JournalEntry.find({ reverses: { $in: entries.map((e) => e._id) } }, { reverses: 1 }).lean()).map((r) => String(r.reverses)));
    for (const e of entries) if (reversed.has(String(e._id))) e.reversed = true;
    res.json({ success: true, entries, total, page: pageNum, pages: Math.ceil(total / pageSize) });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── MANUAL JOURNAL ENTRIES: prepare → approve → post ─────────────────────────
// Automatic entries come from transactions that were approved already. One
// typed by hand is approved before it reaches the ledger: an approver's own
// entry posts at once (recorded as approved by them); anyone else's is held
// as Pending until an approver posts or rejects it.
//
// The lines are checked here - every account real, every amount a positive
// number, debits equal to credits - so a Pending entry is one that WILL post.
const readJournalLines = (lines) => {
  if (!Array.isArray(lines) || lines.length < 2) return { error: 'A journal entry needs at least two lines.' };
  if (lines.length > 200) return { error: 'At most 200 lines per entry.' };
  const out = [];
  for (const [i, l] of lines.entries()) {
    const meta = acctMeta(String(l?.accountCode || ''));
    if (!meta) return { error: `Line ${i + 1}: "${l?.accountCode || ''}" is not an account.` };
    const debit = Number(l.debit || 0), credit = Number(l.credit || 0);
    if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0 || debit > 999_999_999.99 || credit > 999_999_999.99) {
      return { error: `Line ${i + 1}: amounts must be positive numbers.` };
    }
    if (debit > 0 && credit > 0) return { error: `Line ${i + 1}: a line is a debit or a credit, not both.` };
    if (!(debit > 0) && !(credit > 0)) continue;   // a blank line from the form
    out.push({ accountCode: String(l.accountCode), accountName: meta.name, debit: roundMoney(debit), credit: roundMoney(credit) });
  }
  if (out.length < 2) return { error: 'A journal entry needs at least two lines with an amount.' };
  const totalDebit = roundMoney(out.reduce((s, l) => s + l.debit, 0));
  const totalCredit = roundMoney(out.reduce((s, l) => s + l.credit, 0));
  if (Math.round(totalDebit * 100) !== Math.round(totalCredit * 100)) return { error: 'Debits must equal Credits' };
  return { lines: out, totalDebit, totalCredit };
};

// Posts an approved manual entry. Shared by "approver enters it" and
// "approver approves someone else's".
const postManualJournal = async (req, { description, lines, totalDebit, totalCredit, date, preparedBy }) => {
  const when = date ? new Date(date) : new Date();
  const lock = await periodLockFor(when);
  if (lock) {
    const e = new Error(`Period ${lock.year}-${String(lock.month).padStart(2, '0')} is closed. Reopen the period first.`);
    e.status = 423; throw e;
  }
  const reference = await mkSeqRef('JRN');
  const approvedBy = req.user?.name || '';
  const payload = {
    reference, lines, totalDebit, totalCredit,
    description: `${description || 'Manual journal entry'}${preparedBy && preparedBy !== approvedBy ? ` (prepared by ${preparedBy}, approved by ${approvedBy})` : ''}`,
  };
  if (date) payload.date = when;
  const entry = await JournalEntry.create(payload);
  await logAudit(req, { action: 'create', entity: 'JournalEntry', entityId: entry._id, after: { reference, description, totalDebit, preparedBy: preparedBy || approvedBy, approvedBy } });
  emitToMgr('erpUpdated');
  return entry;
};

app.post('/api/journal', verifyToken, ...canPostAcct, atomic(mongoose, async (req, res) => {
  try {
    const { description, lines, date: requestedDate } = req.body || {};
    const read = readJournalLines(lines);
    if (read.error) return res.status(400).json({ success: false, error: read.error });
    if (requestedDate && Number.isNaN(new Date(requestedDate).getTime())) return res.status(400).json({ success: false, error: 'Invalid date.' });
    // Refused now rather than after it has waited for approval.
    const lock = await periodLockFor(requestedDate || new Date());
    if (lock) return res.status(423).json({ success: false, error: `Period ${lock.year}-${String(lock.month).padStart(2,'0')} is closed. Reopen the period first.` });
    const clean = String(description || '').trim().slice(0, 500);

    if (hasPermission(req.user, 'journal.approve')) {
      const entry = await postManualJournal(req, { description: clean, ...read, date: requestedDate });
      return res.json({ success: true, entry, pending: false });
    }
    const draft = await ManualJournal.create({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      draftNumber: await mkSeqRef('MJ'),
      date: requestedDate ? new Date(requestedDate) : null,
      description: clean, ...read,
      preparedBy: req.user?.name || '', preparedById: String(req.user?._id || ''),
    });
    await logAudit(req, { action: 'prepare', entity: 'ManualJournal', entityId: draft._id, after: { draftNumber: draft.draftNumber, totalDebit: read.totalDebit } });
    emitToMgr('erpUpdated');
    res.status(202).json({ success: true, pending: true, draft, message: `Saved as ${draft.draftNumber} - it posts once an approver signs off.` });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ success: false, error: err.message });
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

app.get('/api/journal/drafts', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const status = MANUAL_JOURNAL_STATUSES.includes(req.query.status) ? req.query.status : 'Pending';
    const drafts = await ManualJournal.find({ businessType: BUSINESS_TYPE, ...tenantScope(req), status }).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ success: true, drafts });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.post('/api/journal/drafts/:id/approve', verifyToken, requireStaff, permit('journal.approve'), atomic(mongoose, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
    // Claimed atomically: two approvers clicking at once post it once.
    const draft = await ManualJournal.findOneAndUpdate(
      { _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Pending' },
      { $set: { status: 'Posted', approvedBy: req.user?.name || '', approvedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!draft) return res.status(409).json({ success: false, error: 'This entry is no longer pending.' });
    const entry = await postManualJournal(req, {
      description: draft.description, lines: draft.lines.map(l => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.debit, credit: l.credit })),
      totalDebit: draft.totalDebit, totalCredit: draft.totalCredit, date: draft.date, preparedBy: draft.preparedBy,
    });
    draft.postedReference = entry.reference;
    await draft.save();
    res.json({ success: true, draft, entry });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ success: false, error: err.message });
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

app.post('/api/journal/drafts/:id/reject', verifyToken, requireStaff, permit('journal.approve'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
    const reason = String(req.body?.reason || '').trim();
    if (!reason) return res.status(400).json({ success: false, error: 'Give the preparer a reason.' });
    const draft = await ManualJournal.findOneAndUpdate(
      { _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Pending' },
      { $set: { status: 'Rejected', rejectedBy: req.user?.name || '', rejectedAt: new Date(), rejectionReason: reason.slice(0, 500) } },
      { returnDocument: 'after' },
    );
    if (!draft) return res.status(409).json({ success: false, error: 'This entry is no longer pending.' });
    await logAudit(req, { action: 'reject', entity: 'ManualJournal', entityId: draft._id, after: { draftNumber: draft.draftNumber, reason } });
    emitToMgr('erpUpdated');
    res.json({ success: true, draft });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── LEDGER EDITOR (superadmin) ───────────────────────────────────────────────
// The ledger is append-only, so "editing" an entry posts two new ones: a
// reversal dated on the original's date (that period nets to zero), then the
// corrected entry on the date chosen. Voiding posts the reversal alone. The
// original stays, so every printed or exported report can still be traced.
// Closed months are allowed on purpose - only the superadmin can do this, and
// each change is in the audit log with its reason.
const loadEditable = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) return { status: 404, error: 'Not found' };
  const orig = await JournalEntry.findById(id).lean();
  if (!orig) return { status: 404, error: 'Not found' };
  if (orig.reverses) return { status: 409, error: 'This is a reversal. Change the entry it reverses instead.' };
  if (await JournalEntry.exists({ reverses: orig._id })) return { status: 409, error: 'This entry was already corrected or voided. Change the newest version instead.' };
  return { orig };
};

const postReversal = async (req, orig, reason) => JournalEntry.create({
  date: orig.date, reference: await mkSeqRef('REV'),
  description: `Reversal of ${orig.reference || 'entry'}: ${reason}`,
  lines: orig.lines.map((l) => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit, credit: l.debit })),
  supplierId: orig.supplierId || null, supplierName: orig.supplierName || '',
  reverses: orig._id, changeReason: reason,
});

app.get('/api/journal/:id/history', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
    const id = new mongoose.Types.ObjectId(req.params.id);
    const related = await JournalEntry.find({ $or: [{ reverses: id }, { correctionOf: id }] }).sort({ createdAt: 1 }).lean();
    res.json({ success: true, related });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.post('/api/journal/:id/correct', verifyToken, requireSuperAdmin, atomic(mongoose, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (!reason) return res.status(400).json({ success: false, error: 'Say why the entry is being changed.' });
    const read = readJournalLines(req.body?.lines);
    if (read.error) return res.status(400).json({ success: false, error: read.error });
    const when = req.body?.date ? new Date(req.body.date) : null;
    if (when && Number.isNaN(when.getTime())) return res.status(400).json({ success: false, error: 'Invalid date.' });
    const found = await loadEditable(req.params.id);
    if (found.error) return res.status(found.status).json({ success: false, error: found.error });
    const { orig } = found;
    const reversal = await postReversal(req, orig, reason);
    const corrected = await JournalEntry.create({
      date: when || orig.date, reference: await mkSeqRef('COR'),
      description: String(req.body?.description ?? orig.description ?? '').trim().slice(0, 500) || `Correction of ${orig.reference}`,
      lines: read.lines, supplierId: orig.supplierId || null, supplierName: orig.supplierName || '',
      correctionOf: orig._id, changeReason: reason,
    });
    await logAudit(req, { action: 'correct', entity: 'JournalEntry', entityId: orig._id,
      before: { reference: orig.reference, date: orig.date, description: orig.description, lines: orig.lines },
      after: { reversal: reversal.reference, corrected: corrected.reference, date: corrected.date, description: corrected.description, lines: corrected.lines, reason } });
    emitToMgr('erpUpdated');
    res.json({ success: true, reversal, corrected });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ success: false, error: err.message });
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

app.post('/api/journal/:id/void', verifyToken, requireSuperAdmin, atomic(mongoose, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (!reason) return res.status(400).json({ success: false, error: 'Say why the entry is being voided.' });
    const found = await loadEditable(req.params.id);
    if (found.error) return res.status(found.status).json({ success: false, error: found.error });
    const reversal = await postReversal(req, found.orig, reason);
    await logAudit(req, { action: 'void', entity: 'JournalEntry', entityId: found.orig._id,
      before: { reference: found.orig.reference, lines: found.orig.lines }, after: { reversal: reversal.reference, reason } });
    emitToMgr('erpUpdated');
    res.json({ success: true, reversal });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
}));

// ── OPENING BALANCES ─────────────────────────────────────────────────────────
// Onboarding a business that already has a history: its balance sheet has to
// be carried in before day-to-day posting means anything. POST /api/journal
// can technically do this, but it makes someone hand-build a balanced
// multi-line entry, which is the whole difficulty. Here each account is given
// its NATURAL balance as a positive number (assets debit, liabilities and
// equity credit) and the entry is assembled and balanced server-side.
//
// P&L accounts are refused on purpose: an opening balance sheet carries
// accumulated results in equity (Retained Earnings), never as revenue or
// expense in the new books, which would restate this period's profit.
app.get('/api/finance/opening-balances', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const entry = await JournalEntry.findOne({ reference: /^OPEN-/ }).sort({ createdAt: 1 }).lean();
    res.json({ success: true, entry: entry || null });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/finance/opening-balances', verifyToken, ...canPostAcct, atomic(mongoose, async (req, res) => {
  try {
    const { date: requestedDate, lines, note, referenceNumber, force } = req.body || {};
    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ success: false, error: 'At least one opening balance line is required.' });
    }

    // Opening balances are a once-per-business event. Posting a second set
    // silently doubles every carried-in balance, so it takes an explicit force.
    const existing = await JournalEntry.findOne({ reference: /^OPEN-/ }).lean();
    if (existing && !force) {
      return res.status(409).json({ success: false, error: `Opening balances were already posted (${existing.reference}). Re-posting would double every carried-in balance - pass force to override.` });
    }

    const lock = await periodLockFor(requestedDate || new Date());
    if (lock) return res.status(423).json({ success: false, error: `Period ${lock.year}-${String(lock.month).padStart(2, '0')} is closed. Reopen the period first.` });

    // Each account's NATURAL balance as a positive number (a negative flips it,
    // which is how a contra balance like accumulated depreciation comes in);
    // whatever does not balance is, by definition, the owner's stake in what
    // was carried in, and is plugged to Owner's Capital - see lib/setupBooks.js.
    const built = buildOpeningEntry(lines, acctMeta);
    if (built.error) return res.status(400).json({ success: false, error: built.error });
    const { jeLines, totalDebit, totalCredit } = built;
    const diff = built.plug;

    const reference = await mkSeqRef('OPEN');
    assertBalanced(jeLines, reference);
    const payload = {
      reference,
      description: `Opening balances${note ? ` - ${note}` : ''}${referenceNumber ? ` [ref: ${referenceNumber}]` : ''}`,
      lines: jeLines,
      totalDebit: Math.round(totalDebit * 100) / 100,
      totalCredit: Math.round(totalCredit * 100) / 100,
    };
    if (requestedDate) payload.date = new Date(requestedDate);
    const entry = await JournalEntry.create(payload);
    await logAudit(req, { action: 'create', entity: 'JournalEntry', entityId: entry._id, after: { reference, openingBalance: true, totalDebit: payload.totalDebit } });

    emitToMgr('erpUpdated');
    res.json({ success: true, entry, balancingEntry: Math.abs(diff) > 0.01 ? Math.abs(diff) : 0 });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

app.get('/api/finance/balances', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    // Aggregate at MongoDB level - no full collection load, OOM-safe at scale
    // Match BEFORE unwinding, so the { lines.accountCode, date } index picks out
    // only the entries that touch cash. Unwinding first read every journal entry
    // ever posted, on each call - and the owner's dashboard calls this after
    // every order (2026-11 audit, M112).
    const agg = await JournalEntry.aggregate([
      { $match: { 'lines.accountCode': '111000' } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '111000' } },
      { $group: {
          _id: null,
          totalDebit:  { $sum: { $ifNull: ['$lines.debit',  0] } },
          totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } }
      }}
    ]);
    const row = agg[0] || { totalDebit: 0, totalCredit: 0 };
    const cashOnHand = (row.totalDebit || 0) - (row.totalCredit || 0);
    res.json({ success: true, cashOnHand });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── TRIAL BALANCE ─────────────────────────────────────────────────────────────
// Every account with its net debit/credit balance; total debits must equal total
// credits when the books are balanced. Optional ?start&end date range.
app.get('/api/reports/trial-balance', verifyToken, ...canViewAcct, requirePermission('screen.ledger.trial'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const match = {};
    if (start || end) {
      match.date = {};
      if (start) match.date.$gte = dayStart(start);
      if (end) { match.date.$lte = dayEnd(end); }
    }
    const agg = await JournalEntry.aggregate([
      ...(Object.keys(match).length ? [{ $match: match }] : []),
      { $unwind: '$lines' },
      { $group: {
          _id: '$lines.accountCode',
          name:   { $first: '$lines.accountName' },
          debit:  { $sum: { $ifNull: ['$lines.debit', 0] } },
          credit: { $sum: { $ifNull: ['$lines.credit', 0] } },
      } },
      { $sort: { _id: 1 } },
    ]);
    const rows = agg.map((a) => {
      const meta = acctMeta(a._id);
      const net = (a.debit || 0) - (a.credit || 0);
      return {
        code: a._id,
        name: meta?.name || a.name || a._id,
        debit:  net > 0 ? +net.toFixed(2) : 0,
        credit: net < 0 ? +(-net).toFixed(2) : 0,
      };
    }).filter((r) => r.debit || r.credit);
    const totalDebit  = +rows.reduce((s, r) => s + r.debit, 0).toFixed(2);
    const totalCredit = +rows.reduce((s, r) => s + r.credit, 0).toFixed(2);
    res.json({ success: true, rows, totalDebit, totalCredit, balanced: Math.abs(totalDebit - totalCredit) < 0.01 });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// EXPENSE ENTRY - operator-facing expense bookkeeping
// Categories defined in lib/chartOfAccounts.js
// ============================================================
// Every account an expense can actually be booked to.
//
// EXPENSE_CATEGORIES is a hand-written list of twelve. Using it as THE set of
// expense accounts had two consequences: real accounts in the chart could not
// be selected at all (Employee Benefits, Transportation & Delivery,
// Depreciation, Interest Expense...), and any custom sub-account an operator
// added - "Electricity" under Utilities, say - was both unselectable here AND
// invisible in the expense list below, so money spent through it silently
// disappeared from "what have we spent".
//
// Derived from the live chart instead. The hand-written list is kept only for
// its friendlier labels ("Utilities (Electricity / Water / Internet)" reads
// better than "Utilities Expense"). Parents are excluded - posting to a rollup
// double-counts it against its own children - and so is COGS, which is driven
// by sales, not by someone filing a receipt.
// Withholding only applies where the business has switched the module on. A
// rate sent by a client that has it off is ignored rather than rejected: the
// expense is still a valid expense, it just is not withheld against.
async function resolveWithholdingRate(rate) {
  const pct = Number(rate);
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  if (!(await isModuleEnabled(Settings, 'withholdingTax'))) return 0;
  // The BIR's expanded-withholding rates run from 1% to 15%; anything outside
  // that is a typo (a 500 in the percent box), not a rate.
  return Math.min(15, pct);
}

const expenseCategoryList = () => {
  const friendly = new Map(EXPENSE_CATEGORIES.map(c => [c.code, c.label]));
  const rows = [];
  const consider = (code, meta, custom) => {
    if (!meta || meta.type !== 'expense' || meta.isParent || meta.cogs) return;
    if (custom && meta.isActive === false) return;
    rows.push({ code, label: friendly.get(code) || meta.name, custom: !!custom });
  };
  for (const [code, meta] of Object.entries(ACCOUNTS)) consider(code, meta, false);
  for (const [code, meta] of CUSTOM_META.entries()) if (!ACCOUNTS[code]) consider(code, meta, true);
  return rows.sort((a, b) => a.code.localeCompare(b.code));
};

app.get('/api/expenses/categories', verifyToken, ...canViewAcct, async (req, res) => {
  res.json({ success: true, categories: expenseCategoryList() });
});

// Recent expenses + a per-category summary for the range.
// Expenses aren't their own collection - they're journal entries whose debit
// side is an expense account. Reading them back that way keeps one source of
// truth (the ledger) rather than a parallel list that could drift from it.
app.get('/api/expenses', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    // The same derived set the picker offers, so an expense can never be
    // bookable but unreadable - which is what hid custom sub-accounts.
    const codes = expenseCategoryList().map(c => c.code);
    const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit) || 50));   // 5000: a report's whole range

    // Optional range; defaults to the current month, which is what an operator
    // checking "what have we spent" almost always means.
    const now = new Date();
    const start = req.query.start ? dayStart(req.query.start) : new Date(now.getFullYear(), now.getMonth(), 1);
    let end = req.query.end ? dayEnd(req.query.end) : now;
    if (!req.query.end) end = dayEnd(businessDateStr());

    const rows = await JournalEntry.aggregate([
      { $match: { date: { $gte: start, $lte: end } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': { $in: codes }, 'lines.debit': { $gt: 0 } } },
      { $group: {
        _id: '$_id',
        date:        { $first: '$date'        },
        reference:   { $first: '$reference'   },
        description: { $first: '$description' },
        categoryCode: { $first: '$lines.accountCode' },
        categoryName: { $first: '$lines.accountName' },
        amount:      { $sum: '$lines.debit'   },
      }},
      { $sort: { date: -1, _id: -1 } },
      { $limit: limit },
    ]);

    // Category totals span the whole range, not just the page of rows above -
    // a truncated list must not silently understate the totals.
    const byCategoryAgg = await JournalEntry.aggregate([
      { $match: { date: { $gte: start, $lte: end } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': { $in: codes }, 'lines.debit': { $gt: 0 } } },
      { $group: { _id: '$lines.accountCode', name: { $first: '$lines.accountName' }, total: { $sum: '$lines.debit' }, count: { $sum: 1 } } },
      { $sort: { total: -1 } },
    ]);

    const byCategory = byCategoryAgg.map(c => ({
      code: c._id, name: c.name, total: +(c.total || 0).toFixed(2), count: c.count,
    }));
    const total = +byCategory.reduce((s, c) => s + c.total, 0).toFixed(2);

    res.json({
      success: true, expenses: rows, byCategory, total,
      range: { start: start.toISOString(), end: end.toISOString() },
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Shared by the single-entry route below AND the bulk Excel importer -
// exactly one place that knows how an expense row becomes a balanced journal
// entry, so the two paths can never quietly drift apart. Returns
// { ok:true, je } or { ok:false, error } instead of throwing/writing to
// `res` itself, so the importer can collect one error per row without a bad
// row aborting the whole batch.
async function createExpenseEntry(req, { amount, categoryCode, paymentMethod, description, vendor, refNo, date, withholdingRate, withholdingAccount, claimInputVat }) {
  // A closed month is closed to expenses too. Without this an expense dated
  // into a reported month posted freely, and the month's figures moved after
  // they had been signed off - the manual journal route guarded against
  // exactly this, and the expense form went around it.
  const periodLock = await periodLockFor(date || new Date());
  if (periodLock) {
    return { ok: false, error: `Period ${periodLock.year}-${String(periodLock.month).padStart(2, '0')} is closed. Reopen the period first.` };
  }
  const amt = parseFloat(amount);
  if (!amt || amt <= 0) return { ok: false, error: 'Amount must be > 0.' };
  // An expense above a billion pesos is a typo or an attack, not a bill; it
  // used to reach the ledger and fail there as an "unbalanced" 500.
  if (!Number.isFinite(amt) || amt > 999_999_999.99) return { ok: false, error: 'Amount is too large.' };
  // Validated against the same derived set the picker offers. Checking the
  // hand-written twelve here would have rejected every account the picker had
  // just started offering.
  // A spreadsheet hands the code over as the number 610000 (or "610000.0");
  // the accounts are keyed by the text "610000". Without this every imported
  // expense was refused as an invalid category.
  categoryCode = String(categoryCode ?? '').trim().replace(/\.0+$/, '');
  // The same for every text field: a reference number such as 4250897002
  // arrives as a number, and `.trim()` on it threw - failing the whole import.
  const asText = (v) => (v === undefined || v === null ? v : String(v));
  description = asText(description); vendor = asText(vendor); refNo = asText(refNo); paymentMethod = asText(paymentMethod);
  const cat = expenseCategoryList().find(c => c.code === categoryCode);
  if (!cat) return { ok: false, error: 'Invalid expense category.' };
  if (!description?.trim()) return { ok: false, error: 'Description required.' };

  // Pick the credit-side account via the configurable payment-method map.
  // Manager can route "GCash" to a custom sub-account (e.g. BPI E-Wallet 113001) via Ledger UI.
  const credAcct = accountForPaymentMethod(paymentMethod);
  if (credAcct.fallback) {
    emitToMgr('mgrAlert', { kind: 'unmappedTender', method: paymentMethod || '(none)', account: credAcct.code, message: `Expense payment method "${paymentMethod || '(none)'}" has no account route - booked against Unassigned Receipts. Configure it in Payment Routing.` });
    try { await logAudit(req, { action: 'unmappedTender', entity: 'PaymentMethodMap', entityId: paymentMethod || '(none)', after: { account: credAcct.code, context: 'expense' } }); } catch { /* non-fatal */ }
  }

  // acctMeta, not ACCOUNTS: a custom sub-account exists only in CUSTOM_META,
  // so the raw chart lookup returned undefined and the next line threw a 500
  // the moment anyone expensed one.
  const acct = acctMeta(categoryCode);
  if (!acct) return { ok: false, error: 'Invalid expense category.' };
  const reference = await mkSeqRef('EXP');
  const entryDate = date ? new Date(date) : new Date();
  if (date && Number.isNaN(entryDate.getTime())) return { ok: false, error: 'Invalid date.' };

  // Withholding tax, when this business withholds (the module is off by
  // default). The expense is the FULL amount - the service was worth what it
  // was worth - but the supplier is paid less, and the difference is money the
  // business is holding on the BIR's behalf until it is remitted. Booking the
  // expense net instead would understate costs and lose the liability.
  //
  //   DR expense           10,000   (the full value received)
  //   CR withholding tax      500   (held, owed to the BIR)
  //   CR cash               9,500   (what the supplier actually got)
  const whRate = await resolveWithholdingRate(withholdingRate);
  const whAccount = String(withholdingAccount || '230100');
  if (whRate > 0 && !acctMeta(whAccount)) return { ok: false, error: 'Invalid withholding tax account.' };
  const withheld = whRate > 0 ? Math.round(amt * whRate) / 100 : 0;
  if (withheld > amt) return { ok: false, error: 'Withholding cannot exceed the amount.' };
  const netPaid = Math.round((amt - withheld) * 100) / 100;

  // VAT charged by a VAT-registered supplier is creditable, not a cost: it is
  // split out of the amount and held in 170300 until the return offsets it
  // against output VAT. Withholding is computed on the full amount either way -
  // it is withheld from what the supplier is paid, VAT included.
  const vatCfg = await loadVatConfig(Settings);
  const inputVat = claimInputVat && vatCfg.enabled ? Math.round((amt - amt / (1 + vatCfg.rate)) * 100) / 100 : 0;
  const netCost = Math.round((amt - inputVat) * 100) / 100;

  const lines = [
    { accountCode: categoryCode, accountName: acct.name, debit: netCost, credit: 0 },
  ];
  if (inputVat > 0) lines.push({ accountCode: INPUT_VAT.code, accountName: INPUT_VAT.name, debit: inputVat, credit: 0 });
  if (withheld > 0) {
    lines.push({ accountCode: whAccount, accountName: acctMeta(whAccount)?.name || 'Withholding Tax Payable', debit: 0, credit: withheld });
  }
  lines.push({ accountCode: credAcct.code, accountName: credAcct.name, debit: 0, credit: netPaid });
  assertBalanced(lines, reference);

  // Expenses aren't their own collection (see the GET route above) - vendor
  // and the caller's own reference number both fold into the description,
  // same way vendor always has, so there's nothing extra to keep in sync.
  const tag = [vendor?.trim() && `Paid to: ${vendor.trim()}`, refNo?.trim() && `Ref: ${refNo.trim()}`].filter(Boolean).join(', ');
  const je = await JournalEntry.create({
    reference,
    description: `${cat.label}: ${description.trim()}${tag ? ` (${tag})` : ''}`,
    lines,
    totalDebit: amt,
    totalCredit: amt,
    date: entryDate,
  });

  // The document for the money going out. Declined automatically when the
  // expense was put on account rather than paid - nothing left the drawer.
  const voucher = await issueCheckVoucher(req, {
    payeeType: 'other',
    payeeName: vendor?.trim() || description.trim(),
    amount: netPaid, purpose: 'expense', sourceAccount: credAcct.code,
    referenceNumber: refNo?.trim() || '',
    notes: `${cat.label}: ${description.trim()}`,
    journalEntryRef: reference, date: entryDate,
  });
  return { ok: true, je, voucher };
}

// What has been withheld and not yet remitted.
//
// This is the number that has to be paid over to the BIR, and the one an
// auditor asks about first: tax deducted from someone else's money that the
// business is holding. Grouped by month because that is how it is remitted.
app.get('/api/reports/withholding-tax', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    if (!(await isModuleEnabled(Settings, 'withholdingTax'))) {
      return res.status(404).json({ success: false, error: 'Withholding Tax is not switched on for this business. Turn it on in Settings first.' });
    }
    const start = req.query.start ? dayStart(req.query.start) : new Date(0);
    const end = req.query.end ? dayEnd(req.query.end) : new Date();

    const rows = await JournalEntry.aggregate([
      { $match: { date: { $gte: start, $lte: end } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': { $in: ['230100', '230200'] } } },
      { $group: {
        _id: {
          ym: { $dateToString: { format: '%Y-%m', date: '$date' } },
          code: '$lines.accountCode',
        },
        withheld: { $sum: { $ifNull: ['$lines.credit', 0] } },
        remitted: { $sum: { $ifNull: ['$lines.debit', 0] } },
        entries: { $push: { reference: '$reference', description: '$description', date: '$date', amount: '$lines.credit' } },
      } },
      { $sort: { '_id.ym': -1 } },
    ]);

    const periods = rows.map(r => ({
      month: r._id.ym,
      accountCode: r._id.code,
      accountName: acctMeta(r._id.code)?.name || r._id.code,
      withheld: +(r.withheld || 0).toFixed(2),
      remitted: +(r.remitted || 0).toFixed(2),
      // What is still held. A positive number here is money owed to the BIR.
      outstanding: +((r.withheld || 0) - (r.remitted || 0)).toFixed(2),
      entries: (r.entries || []).filter(e => e.amount > 0),
    }));

    res.json({
      success: true,
      period: { start, end },
      periods,
      totals: {
        withheld: +periods.reduce((s, p) => s + p.withheld, 0).toFixed(2),
        remitted: +periods.reduce((s, p) => s + p.remitted, 0).toFixed(2),
        outstanding: +periods.reduce((s, p) => s + p.outstanding, 0).toFixed(2),
      },
    });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.post('/api/expenses', verifyToken, ...canPostAcct, atomic(mongoose, async (req, res) => {
  try {
    const result = await createExpenseEntry(req, req.body || {});
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    emitToMgr('erpUpdated');
    res.json({ success: true, entry: result.je });
  } catch (err) {
    log.error({ err }, 'POST /api/expenses failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// Bulk Excel import - the client has already parsed/validated/previewed the
// file (see AdminDashboard.jsx's parseExpenseImportExcel); this just creates
// one balanced entry per row, same as filing them one at a time through the
// form above, and reports back which rows actually landed. A bad row is
// skipped, not fatal to the batch - one typo shouldn't lose 40 good rows.
// Capped so one runaway file can't flood the ledger with thousands of entries.
const EXPENSE_IMPORT_MAX_ROWS = 500;
app.post('/api/expenses/import', verifyToken, ...canPostAcct, atomic(mongoose, async (req, res) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (!rows.length) return res.status(400).json({ success: false, error: 'No rows to import.' });
    if (rows.length > EXPENSE_IMPORT_MAX_ROWS) {
      return res.status(400).json({ success: false, error: `Too many rows (${rows.length}) - import at most ${EXPENSE_IMPORT_MAX_ROWS} at a time.` });
    }

    let created = 0;
    let totalAmount = 0;
    const skipped = [];
    for (let i = 0; i < rows.length; i++) {
      // The date as a spreadsheet gives it (lib/sheetDate.js), not as JavaScript
      // guesses it: a bare Excel date number used to post the expense in 1970.
      const day = sheetDay(rows[i]?.date);
      if (day === null) { skipped.push({ row: i + 1, error: `"${rows[i].date}" is not a date. ${SHEET_DATE_HELP}`, data: rows[i] }); continue; }
      const result = await createExpenseEntry(req, { ...rows[i], date: day });
      if (result.ok) { created++; totalAmount += Number(result.je.totalDebit) || 0; }
      else skipped.push({ row: i + 1, error: result.error, data: rows[i] });
    }

    if (created > 0) emitToMgr('erpUpdated');
    try { await logAudit(req, { action: 'import', entity: 'Expense', entityId: 'bulk', after: { created, skipped: skipped.length, totalAmount: +totalAmount.toFixed(2) } }); } catch { /* non-fatal */ }
    res.json({ success: true, created, totalAmount: +totalAmount.toFixed(2), skipped });
  } catch (err) {
    log.error({ err }, 'POST /api/expenses/import failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// Outstanding A/R list (delivery orders, Completed, not yet settled)
app.get('/api/finance/ar-outstanding', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const rows = await Order.find({
      businessType: BUSINESS_TYPE,
      status: { $in: RECEIVABLE_STATUSES },
      paymentMethod: AR_PAYMENT_METHOD_FILTER,
      isComplimentary: { $ne: true }, // comps collect no money - never an A/R
      arSettled: { $ne: true }, paidAtSale: { $ne: true }
      // paymentReference / paymentCheckDate carry the check details captured at
      // the sale, so collecting the receivable can pre-fill them instead of
      // making someone read the check number off the paper a second time.
    }, { orderNumber: 1, billingNumber: 1, importRef: 1, customerName: 1, table: 1, total: 1, paymentMethod: 1, createdAt: 1, arTermsDays: 1, arDueDate: 1, arPaidAmount: 1, refundedAmount: 1, arPayments: 1, paymentReference: 1, paymentCheckDate: 1, clientId: 1, clientAccountId: 1, status: 1, isBackdated: 1, cashier: 1, orderNotes: 1, arAccount: 1, transferCost: 1, 'items.name': 1, 'items.quantity': 1, 'items.price': 1 })
      .sort({ createdAt: -1 }).limit(500).lean();

    // Stored credit the client is sitting on (from a past overpayment). Attached
    // here so the A/R table can offer "apply credit" against a specific invoice
    // without a lookup per row - see POST /api/client-accounts/:id/credit/apply.
    const clientIds = [...new Set(rows.map(r => r.clientId).filter(Boolean).map(String))];
    // Which of these are owed by a related business (a satellite or affiliate),
    // so the screen can total them apart from what outside customers owe. By
    // either link an order carries: its portal client or its billed account.
    const linkedIds = [...new Set(rows.flatMap(r => [r.clientId, r.clientAccountId]).filter(Boolean).map(String))]
      .filter(id => mongoose.Types.ObjectId.isValid(id));
    const affiliateIds = new Set(linkedIds.length
      ? (await ClientAccount.find({ _id: { $in: linkedIds }, isAffiliate: true }, { _id: 1 }).lean()).map(c => String(c._id))
      : []);
    // Whose account each is on, so a row under a name but on nobody's account shows.
    const accountOf = new Map(linkedIds.length
      ? (await ClientAccount.find({ _id: { $in: linkedIds } }, { name: 1, clientCode: 1 }).lean()).map(c => [String(c._id), { _id: String(c._id), name: c.name, clientCode: c.clientCode || '' }])
      : []);
    const creditByClient = new Map();
    if (clientIds.length) {
      const withCredit = await ClientAccount.find(
        { _id: { $in: clientIds }, creditBalance: { $gt: 0 } },
        { creditBalance: 1 },
      ).lean();
      for (const c of withCredit) creditByClient.set(String(c._id), c.creditBalance);
    }
    // Flag each receivable overdue when its snapshotted terms date has passed.
    // Orders booked before terms existed carry no arDueDate and are never overdue.
    const now = Date.now();
    let overdueTotal = 0, overdueCount = 0;
    // `balance` is what is still owed; `total` stays the invoice face value so
    // the UI can show "P200 left of P1,700". Everything that sums A/R exposure
    // works off balance - a partly collected invoice must not keep counting at
    // full value.
    const orders = rows.map((r) => {
      const overdue = r.arDueDate ? new Date(r.arDueDate).getTime() < now : false;
      const balance = arBalance(r);
      if (overdue) { overdueTotal += balance; overdueCount += 1; }
      return {
        ...r, overdue, balance,
        paid: Math.round(((Number(r.arPaidAmount) || 0)) * 100) / 100,
        paymentCount: (r.arPayments || []).length, arPayments: undefined,
        clientCredit: creditByClient.get(String(r.clientId)) || 0,
        account: accountOf.get(String(r.clientAccountId || '')) || accountOf.get(String(r.clientId || '')) || null,
        source: r.arAccount === '170300' ? 'Stock transfer (owed at cost)' : r.status !== 'Completed' ? 'Opening balance' : r.importRef ? 'Imported' : r.isBackdated ? 'Backdated by hand' : 'Till / portal',
        // Stock sent on a transfer is owed by a branch / affiliate, at cost.
        stockTransfer: r.arAccount === '170300',
        ...(r.arAccount === '170300' ? { total: Number(r.transferCost) || 0 } : {}),
        affiliate: r.arAccount === '170300' || affiliateIds.has(String(r.clientAccountId || '')) || affiliateIds.has(String(r.clientId || '')),
      };
    });
    const totalOutstanding = orders.reduce((s, r) => s + (r.balance || 0), 0);
    const affiliateOutstanding = Math.round(orders.filter(r => r.affiliate).reduce((s, r) => s + (r.balance || 0), 0) * 100) / 100;
    res.json({
      success: true, orders, totalOutstanding, overdueTotal, overdueCount,
      // The same total, split: related businesses, and everyone else.
      affiliateOutstanding, tradeOutstanding: Math.round((totalOutstanding - affiliateOutstanding) * 100) / 100,
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// A/R AGEING - the same receivables as ar-outstanding, split into 30/60/90 buckets
// and grouped per client, plus each client's credit limit and headroom.
// "How much does this client owe me, and how old is it?" is a three-tab question
// today; this answers it in one call.
app.get('/api/finance/ar-ageing', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const rows = await Order.find({
      businessType: BUSINESS_TYPE,
      status: { $in: RECEIVABLE_STATUSES },
      paymentMethod: AR_PAYMENT_METHOD_FILTER,
      isComplimentary: { $ne: true },
      arSettled: { $ne: true }, paidAtSale: { $ne: true },
    }, { customerName: 1, total: 1, createdAt: 1, clientAccountId: 1, clientId: 1, arPaidAmount: 1, refundedAmount: 1 }).lean()
      .then(withArBalance);

    const [modeRow, globalRow, clients] = await Promise.all([
      Settings.findOne({ key: 'creditLimitMode' }).lean(),
      Settings.findOne({ key: 'globalCreditLimit' }).lean(),
      ClientAccount.find({}, { name: 1, creditLimit: 1 }).lean(),
    ]);
    const mode = modeRow?.value || DEFAULT_CREDIT_MODE;
    const globalLimit = globalRow?.value ?? null;
    // Shared with collections.js's resolveClientKeys() - the same grouping key
    // both A/R views must agree on, or they'd disagree about who owes what.
    const { keyOf } = resolveClientKey(clients);

    // Committed exposure - everything on account that isn't cancelled/void, INCLUDING
    // orders still in flight. This is what the credit gate spends, and it differs
    // from the aged A/R above (which counts only Completed = a real book
    // receivable). Reporting only the accounting figure would leave an owner
    // asking why a client showing ₱0 owing can't place an order.
    const committed = await Order.find({
      businessType: BUSINESS_TYPE,
      status: { $nin: ['Cancelled', 'Voided', 'Refunded', 'Parked'] },
      isParked: { $ne: true },
      paymentMethod: AR_PAYMENT_METHOD_FILTER,
      isComplimentary: { $ne: true },
      arSettled: { $ne: true }, paidAtSale: { $ne: true },
    }, { customerName: 1, total: 1, clientAccountId: 1, clientId: 1, arPaidAmount: 1, refundedAmount: 1 }).lean()
      .then(withArBalance);

    const exposureByClient = new Map();
    for (const r of committed) {
      const k = keyOf(r);
      exposureByClient.set(k, (exposureByClient.get(k) || 0) + (Number(r.total) || 0));
    }

    const totals = ageingBuckets(rows);
    const seen = new Set();
    const perClient = ageingByClient(rows, keyOf).map((row) => {
      seen.add(row.client);
      const match = clients.find(c => sameName(c.name, row.client));
      const limit = resolveCreditLimit({ mode, globalLimit, clientLimit: match?.creditLimit });
      const exposure = Math.round((exposureByClient.get(row.client) || 0) * 100) / 100;
      return {
        ...row,
        exposure,
        creditLimit: limit,
        available: limit === null ? null : Math.max(0, Math.round((limit - exposure) * 100) / 100),
        overLimit: limit !== null && exposure > limit,
      };
    });

    // Clients with committed orders but no aged receivable yet would otherwise be
    // invisible here - exactly the ones consuming credit right now.
    for (const [client, exposure] of exposureByClient) {
      if (seen.has(client)) continue;
      const match = clients.find(c => sameName(c.name, client));
      const limit = resolveCreditLimit({ mode, globalLimit, clientLimit: match?.creditLimit });
      perClient.push({
        client, current: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0, count: 0,
        exposure: Math.round(exposure * 100) / 100,
        creditLimit: limit,
        available: limit === null ? null : Math.max(0, Math.round((limit - exposure) * 100) / 100),
        overLimit: limit !== null && exposure > limit,
      });
    }
    perClient.sort((a, b) => (b.total || b.exposure) - (a.total || a.exposure));

    res.json({ success: true, mode, globalLimit, totals, clients: perClient, asOf: new Date().toISOString() });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// ACCOUNTS PAYABLE - outstanding balance + recent entries + payment
// Payables are journal lines with accountCode '220000':
//   DR 1500 Inventory / CR 2000 AP  → when goods received on credit
//   DR 2000 AP / CR 1000 Cash       → when supplier is paid
// ──────────────────────────────────────────────────────────────────────────────
app.get('/api/finance/ap-outstanding', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const agg = await JournalEntry.aggregate([
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '220000' } },
      { $group: {
        _id: null,
        totalCredit: { $sum: '$lines.credit' }, // AP incurred
        totalDebit:  { $sum: '$lines.debit'  }, // AP paid
      }}
    ]);
    const bal = agg[0] || { totalCredit: 0, totalDebit: 0 };
    const outstandingBalance = +(bal.totalCredit - bal.totalDebit).toFixed(2);

    // Recent AP journal entries (both directions), now carrying the supplier so
    // the history reads "who" rather than only "how much".
    const recent = await JournalEntry.aggregate([
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '220000' } },
      { $group: {
        _id: '$_id',
        date:         { $first: '$date'         },
        reference:    { $first: '$reference'    },
        description:  { $first: '$description'  },
        supplierId:   { $first: '$supplierId'   },
        supplierName: { $first: '$supplierName' },
        credit:      { $sum: { $cond: [{ $gt: ['$lines.credit', 0] }, '$lines.credit', 0] } },
        debit:       { $sum: { $cond: [{ $gt: ['$lines.debit',  0] }, '$lines.debit',  0] } },
      }},
      { $sort: { date: -1, _id: -1 } },
      // all=1 is for the Excel: every entry, so it adds up to the balance.
      { $limit: req.query.all === '1' ? 50000 : 50 }
    ]);

    // Per-supplier balance: credits (goods received on account) minus debits
    // (payments made). Entries written before supplier attribution existed have
    // no supplierId and group under "Unattributed" rather than being dropped -
    // silently hiding real debt would be worse than showing it unlabelled.
    const bySupplierAgg = await JournalEntry.aggregate([
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '220000' } },
      { $group: {
        _id: { $ifNull: ['$supplierId', null] },
        name:    { $first: '$supplierName' },
        credit:  { $sum: '$lines.credit' },
        debit:   { $sum: '$lines.debit'  },
        entries: { $sum: 1 },
      }},
    ]);
    const bySupplier = bySupplierAgg
      .map(s => ({
        supplierId: s._id ? String(s._id) : null,
        // The null group must NEVER borrow a name - $first there returns whichever
        // unattributed entry happened to sort first, which would print another
        // supplier's name over debt that isn't theirs.
        supplier: s._id ? (s.name || 'Unknown supplier') : 'Unattributed',
        incurred: +(s.credit || 0).toFixed(2),
        paid:     +(s.debit  || 0).toFixed(2),
        balance:  +((s.credit || 0) - (s.debit || 0)).toFixed(2),
        entries:  s.entries,
      }))
      // A fully-settled supplier isn't a payable any more; keep the list to who
      // is actually owed (or overpaid, which is worth seeing).
      .filter(s => Math.abs(s.balance) >= 0.01)
      .sort((a, b) => b.balance - a.balance);

    res.json({ success: true, outstandingBalance, recent, bySupplier, totalCredit: bal.totalCredit, totalDebit: bal.totalDebit });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// VENDOR STATEMENT - one supplier's A/P activity over a date range: opening
// balance carried in from before the range, every invoice/payment inside it,
// and the resulting closing balance. Same 220000-AP lines ap-outstanding reads,
// just scoped to one supplierId and split into a running balance instead of a
// single aggregate total.
app.get('/api/finance/vendor-statement/:supplierId', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const supplier = await Supplier.findOne({ _id: req.params.supplierId, ...tenantScope(req) }).lean();
    if (!supplier) return res.status(404).json({ success: false, error: 'Supplier not found.' });

    // The business's own calendar, not UTC's: at 07:00 in Manila the UTC date
    // is still yesterday, which dropped today's entries and started the month
    // on the last day of the previous one.
    const todayStr = businessDateStr();
    const start = req.query.start || `${todayStr.slice(0, 8)}01`;
    const end = req.query.end || todayStr;
    const range = validateDateRange(start, end);
    if (!range.ok) return res.status(400).json({ success: false, error: range.error });
    const { startDate, endDate } = range;

    const supplierIdStr = String(req.params.supplierId);

    const openingAgg = await JournalEntry.aggregate([
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '220000', supplierId: supplierIdStr, date: { $lt: startDate } } },
      { $group: { _id: null, credit: { $sum: '$lines.credit' }, debit: { $sum: '$lines.debit' } } },
    ]);
    const openingBalance = +(((openingAgg[0]?.credit || 0) - (openingAgg[0]?.debit || 0)).toFixed(2));

    const entriesAgg = await JournalEntry.aggregate([
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '220000', supplierId: supplierIdStr, date: { $gte: startDate, $lte: endDate } } },
      { $group: {
        _id: '$_id',
        date:        { $first: '$date' },
        reference:   { $first: '$reference' },
        description: { $first: '$description' },
        credit:      { $sum: { $cond: [{ $gt: ['$lines.credit', 0] }, '$lines.credit', 0] } },
        debit:       { $sum: { $cond: [{ $gt: ['$lines.debit',  0] }, '$lines.debit',  0] } },
      }},
      { $sort: { date: 1 } },
    ]);

    let running = openingBalance;
    const entries = entriesAgg.map(e => {
      running = +((running + (e.credit || 0) - (e.debit || 0)).toFixed(2));
      return {
        date: e.date, reference: e.reference || '', description: e.description || '',
        invoiceAmount: +(e.credit || 0).toFixed(2), paymentAmount: +(e.debit || 0).toFixed(2),
        runningBalance: running,
      };
    });
    const closingBalance = entries.length ? entries[entries.length - 1].runningBalance : openingBalance;

    res.json({
      success: true,
      vendor: { id: String(supplier._id), name: supplier.name },
      period: { start: startDate.toISOString(), end: endDate.toISOString() },
      openingBalance, entries, closingBalance,
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// POST /api/finance/ap-payment - record a supplier payment (DR 2000 AP / CR cash account)
app.post('/api/finance/ap-payment', verifyToken, ...canPostAcct, atomic(mongoose, async (req, res) => {
  try {
    const { amount, payFromAccount, description, vendorName, supplierId, referenceNumber } = req.body;
    const amt = positiveMoney(amount);
    if (Number.isNaN(amt)) return res.status(400).json({ success: false, error: 'Enter a positive amount up to ₱999,999,999.99.' });

    // Resolve the supplier server-side so the stored name is the canonical record,
    // not whatever the client typed. vendorName remains accepted for ad-hoc payees
    // that have no supplier record.
    let supplier = null;
    if (supplierId && mongoose.Types.ObjectId.isValid(String(supplierId))) {
      supplier = await Supplier.findById(supplierId).lean();
      if (!supplier) return res.status(404).json({ success: false, error: 'Supplier not found.' });
    }
    const payeeName = supplier?.name || vendorName || '';

    // Accept any cash/bank/e-wallet account (canonical or custom sub-account).
    const isCashLike = (c) => /^(111|112|113)/.test(String(c || ''));
    const srcMeta = acctMeta(payFromAccount);
    const srcCode = (srcMeta && isCashLike(payFromAccount)) ? payFromAccount : '111000';
    const srcName = acctMeta(srcCode)?.name || 'Cash on Hand';

    const desc = (description?.trim() || `AP payment${payeeName ? ` to ${payeeName}` : ''}`) + (referenceNumber ? ` [ref: ${referenceNumber}]` : '');
    const reference = await mkSeqRef('AP-PAY');

    const lines = [
      { accountCode: '220000', accountName: 'Accounts Payable', debit: amt, credit: 0 },
      { accountCode: srcCode, accountName: srcName,           debit: 0,   credit: amt },
    ];
    assertBalanced(lines, reference);
    const je = await JournalEntry.create({
      date: new Date(), reference, description: desc, lines,
      totalDebit: amt, totalCredit: amt,
      supplierId: supplier ? String(supplier._id) : null,
      supplierName: payeeName,
    });

    await AuditLog.create({
      userId: req.user?.name || 'System',
      action: 'AP_PAYMENT',
      targetReference: reference,
      details: { amount: amt, payFromAccount: srcCode, referenceNumber: referenceNumber || '', vendorName: payeeName, supplierId: supplier ? String(supplier._id) : null, recordedBy: req.user?.name }
    });

    emitToMgr('erpUpdated'); // auto-refresh the general ledger
    res.json({ success: true, journalEntry: je });
  } catch (err) {
    log.error({ err }, 'POST /api/finance/ap-payment failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// ============================================================
// JOURNAL CSV EXPORT
// ============================================================
app.get('/api/journal/export', verifyToken, ...canViewAcct, async (req, res) => {
  // Bounded + streamed: a date range is required and capped at one quarter, and rows
  // are streamed straight from a DB cursor so we never build the whole ledger as one
  // in-memory string. Validation runs before any header/byte is written.
  const { start, end } = req.query;
  const range = validateDateRange(start, end); // default cap: 92 days (one quarter)
  if (!range.ok) {
    return res.status(400).json({ success: false, error: range.error });
  }

  // Formula-safe (lib/csv.js): descriptions carry typed text.
  const esc = csvCell;

  const fileName = `journal_${start}_to_${end}.csv`.replace(/[^a-zA-Z0-9._-]/g, '_');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.write('Date,Reference,Description,AccountCode,AccountName,Debit,Credit\n');

  try {
    const cursor = JournalEntry
      .find({ date: { $gte: range.startDate, $lte: range.endDate } })
      .sort({ date: 1, reference: 1 })
      .lean()
      .cursor();
    for await (const e of cursor) {
      const dateStr = businessDateStr(e.date);
      for (const line of e.lines) {
        res.write([
          esc(dateStr), esc(e.reference), esc(e.description),
          esc(line.accountCode), esc(line.accountName),
          (line.debit || 0).toFixed(2), (line.credit || 0).toFixed(2)
        ].join(',') + '\n');
      }
    }
    res.end();
  } catch (err) {
    log.error({ err }, 'Journal export failed');
    // Headers/body already streaming - can't switch to a JSON error; just end the stream.
    if (!res.headersSent) (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    else res.end();
  }
});

// --- BANK DEPOSIT ROUTES ---
app.post('/api/bank-deposits', verifyToken, requireStaff, permitAny('pos.use', 'accounting.manage'), atomic(mongoose, async (req, res) => {
  try {
    const { shiftId, amount, reference, sourceAccount: rawSrc, destAccount: rawDest } = req.body;
    const depositAmount = positiveMoney(amount);
    if (Number.isNaN(depositAmount))
      return res.status(400).json({ success: false, error: 'Invalid deposit amount.' });

    const shift = await Shift.findById(shiftId);
    if (!shift) return res.status(404).json({ success: false, error: 'Shift not found.' });
    if (shift.status === 'Open')
      return res.status(400).json({ success: false, error: 'Close the shift before posting a deposit.' });

    const cashOnHand = (shift.actualCash || 0) - (shift.depositedAmount || 0);
    const maxDeposit = cashOnHand - shift.startingCash;

    if (depositAmount > cashOnHand + 0.01)
      return res.status(400).json({ success: false, error: `Amount exceeds Cash on Hand (₱${cashOnHand.toFixed(2)}).` });
    if (depositAmount > maxDeposit + 0.01)
      return res.status(400).json({ success: false, error: `Cannot reduce drawer below starting fund (₱${shift.startingCash.toFixed(2)}).` });

    // Resolve source (cash) and destination (bank) accounts from COA.
    // Source MUST be a cash account (111xxx); dest MUST be a bank account (112xxx).
    const isCashSrc  = (c) => /^111/.test(String(c || ''));
    const isBankDest = (c) => /^112/.test(String(c || ''));
    const srcMeta  = acctMeta(rawSrc);
    const destMeta = acctMeta(rawDest);
    const srcCode  = (srcMeta  && isCashSrc(rawSrc))   ? rawSrc  : '111000';
    const destCode = (destMeta && isBankDest(rawDest)) ? rawDest : '112000';
    const srcName  = acctMeta(srcCode)?.name  || 'Cash on Hand';
    const destName = acctMeta(destCode)?.name || 'Cash in Bank';

    const depRef = reference ? reference : await mkSeqRef('DEP');
    const je = await JournalEntry.create({
      reference: depRef,
      description: `Bank deposit: ${shift.cashierName}${reference ? ` (${reference})` : ''}`,
      lines: [
        { accountCode: destCode, accountName: destName, debit: depositAmount, credit: 0 },
        { accountCode: srcCode,  accountName: srcName,  debit: 0, credit: depositAmount },
      ],
      totalDebit: depositAmount,
      totalCredit: depositAmount,
    });

    shift.depositedAmount = (shift.depositedAmount || 0) + depositAmount;
    const drawerBalanceAfter = (shift.actualCash || 0) - shift.depositedAmount;
    const isReconciled = Math.abs(drawerBalanceAfter - shift.startingCash) < 0.01;
    if (isReconciled) { shift.isReconciled = true; shift.status = 'Reconciled'; }
    await shift.save();

    const deposit = await BankDeposit.create({
      shiftId: shift._id,
      amount: depositAmount,
      depositedBy: req.user.name,
      reference: depRef,
      journalEntryId: je._id,
      drawerBalanceAfter,
      isDrawerReconciled: isReconciled,
    });

    await logAudit(req, { action: 'deposit', entity: 'BankDeposit', entityId: depRef, after: { amount: depositAmount, drawerBalanceAfter, isReconciled } });
    emitToMgr('erpUpdated'); // auto-refresh the general ledger (bank deposit)
    res.json({ success: true, deposit, shift, drawerBalanceAfter, isReconciled });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// Deposits are recorded at the till and listed on Shifts & Cash - readable by
// the people who use either, and by accounting; not by every signed-in staff.
app.get('/api/bank-deposits', verifyToken, requireStaff, permitAny('pos.use', 'shifts.view', 'accounting.view'), async (req, res) => {
  try {
    // String() coercion: req.query.shiftId can arrive as a nested object
    // (e.g. ?shiftId[$exists]=true, parsed by express's extended query
    // parser) - without this, an operator object reaches the filter unscoped.
    const filter = req.query.shiftId ? { shiftId: String(req.query.shiftId) } : {};
    const deposits = await BankDeposit.find(filter).sort({ createdAt: -1 });
    res.json({ success: true, deposits });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.get('/api/accounts', verifyToken, requireStaff, async (req, res) => {
  try {
    const accounts = await Account.find().sort({ code: 1 });
    res.json({ success: true, accounts });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Full chart: canonical headers/leaves merged with user-created custom children.
app.get('/api/coa', verifyToken, requireStaff, async (req, res) => {
  try {
    const custom = await Account.find({ custom: true }).sort({ code: 1 }).lean();
    const canonical = Object.entries(ACCOUNTS).map(([code, a]) => ({
      code, name: a.name, type: a.type, parent: a.parent || null,
      isParent: !!a.isParent, custom: false,
    }));
    const customMapped = custom.map(a => ({
      _id: a._id, code: a.code, name: a.name, type: a.type,
      parent: a.parent || null, isParent: false, custom: true,
      isActive: a.isActive !== false, externalCode: a.externalCode || null,
    }));
    res.json({ success: true, accounts: [...canonical, ...customMapped] });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Create a custom child account under a chosen parent (superadmin only).
app.post('/api/accounts', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const { parentCode, name } = req.body;
    const parent = ACCOUNTS[parentCode];
    if (!parent) return res.status(400).json({ success: false, error: 'Choose a valid parent account.' });
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Account name is required.' });

    // Generate a unique child code: parent's first 3 digits + 3-digit sequence
    // (e.g. parent 640000 → 640001, 640002 …). Sorts directly under the parent.
    const base = String(parentCode).slice(0, 3);
    const taken = new Set([
      ...Object.keys(ACCOUNTS),
      ...(await Account.find({ code: { $regex: `^${base}` } }, { code: 1 }).lean()).map(a => a.code),
    ]);
    const nextFree = () => {
      for (let i = 1; i <= 999; i++) {
        const cand = base + String(i).padStart(3, '0');
        if (!taken.has(cand)) return cand;
      }
      return null;
    };

    // Two people adding a sub-account under the same parent at the same moment
    // both read the same free code, and the code is unique, so the second one
    // used to fail with a server error. Losing that race now just means taking
    // the next code along.
    let account = null;
    for (let attempt = 0; attempt < 5 && !account; attempt++) {
      const code = nextFree();
      if (!code) return res.status(400).json({ success: false, error: 'No free code under this parent.' });
      try {
        account = await Account.create({
          code, name: name.trim(), type: parent.type, parent: parentCode,
          custom: true, normalBalance: normalBalanceForCode(code),
        });
      } catch (e) {
        if (e?.code !== 11000) throw e;
        taken.add(code);
      }
    }
    if (!account) return res.status(409).json({ success: false, error: 'Could not reserve an account code - try again.' });
    await refreshCustomMeta();
    // Event-driven invalidation: every connected POS/portal/QR-menu client
    // holds its OWN payment-method list in local state (no polling). This is
    // the only signal that tells them to refetch - see GET
    // /api/payment-methods/active for what they refetch and why it's cheap.
    emitToAll('paymentMethodsUpdated');
    res.json({ success: true, account });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Rename a custom child account (canonical accounts are immutable).
app.put('/api/accounts/:id', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Account name is required.' });
    const acct = await Account.findById(req.params.id);
    if (!acct || !acct.custom) return res.status(404).json({ success: false, error: 'Custom account not found.' });
    acct.name = name.trim();
    await acct.save();
    await refreshCustomMeta();
    emitToAll('paymentMethodsUpdated');
    res.json({ success: true, account: acct });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Delete a custom child account - blocked if any journal entry already posted to it.
app.delete('/api/accounts/:id', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const acct = await Account.findById(req.params.id);
    if (!acct || !acct.custom) return res.status(404).json({ success: false, error: 'Custom account not found.' });
    const used = await JournalEntry.exists({ 'lines.accountCode': acct.code });
    if (used) return res.status(409).json({ success: false, error: 'Account has posted journal entries; cannot delete. It can be left unused.' });
    const before = acct.toObject();
    await Account.deleteOne({ _id: acct._id });
    await refreshCustomMeta();
    emitToAll('paymentMethodsUpdated');
    await logAudit(req, { action: 'delete', entity: 'Account', entityId: acct._id, before });
    res.json({ success: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Toggle a custom sub-account in/out of the payment-method list WITHOUT
// deleting it. This is the escape hatch delete can't offer once a journal
// entry has posted to the code (delete is then permanently blocked, and
// rightly so - the ledger history must not lose its account) - a discontinued
// tender ("we stopped taking GoTyme") still needs to come off the POS/portal
// picker while its past transactions keep resolving correctly.
app.patch('/api/accounts/:id/active', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const { isActive } = req.body;
    if (typeof isActive !== 'boolean') return res.status(400).json({ success: false, error: 'isActive must be true or false.' });
    const acct = await Account.findById(req.params.id);
    if (!acct || !acct.custom) return res.status(404).json({ success: false, error: 'Custom account not found.' });
    const before = { isActive: acct.isActive };
    acct.isActive = isActive;
    await acct.save();
    await refreshCustomMeta();
    emitToAll('paymentMethodsUpdated');
    await logAudit(req, { action: isActive ? 'activate' : 'deactivate', entity: 'Account', entityId: acct._id, before, after: { isActive } });
    res.json({ success: true, account: acct });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── CLOSED PERIODS - list, close, reopen ──────────────────────────────────────
app.get('/api/periods', verifyToken, requireStaff, async (req, res) => {
  try {
    const periods = await ClosedPeriod.find().sort({ year: -1, month: -1 }).lean();
    res.json({ success: true, periods });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/periods/close', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const year = parseInt(req.body.year, 10);
    const month = parseInt(req.body.month, 10);
    if (!year || !month || month < 1 || month > 12) {
      return res.status(400).json({ success: false, error: 'year (YYYY) and month (1-12) required.' });
    }
    const notes = (req.body.notes || '').slice(0, 500);
    // Refuse if a future month or current month before EOM
    const now = new Date();
    const lastDay = new Date(year, month, 0, 23, 59, 59);
    if (lastDay > now) return res.status(400).json({ success: false, error: 'Cannot close a period that has not ended yet.' });

    // The closing checklist (features/closing.js). Two of its steps block the
    // close outright: an unapproved manual entry would be locked out of its
    // own month, and an unbalanced trial balance means the month is wrong.
    // The rest are shown as warnings on the checklist.
    if (typeof ctx.closingChecklist === 'function') {
      const cl = await ctx.closingChecklist(req, { year, month, from: new Date(year, month - 1, 1, 0, 0, 0, 0), to: new Date(year, month, 0, 23, 59, 59, 999) });
      if (cl.blocking.length) return res.status(409).json({ success: false, error: `Not closed - first: ${cl.blocking.join('; ')}.`, blocking: cl.blocking });
    }

    const upsert = await ClosedPeriod.findOneAndUpdate(
      { year, month },
      { year, month, isOpen: false, closedBy: req.user?.name || 'system', closedAt: new Date(), notes },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    await logAudit(req, { action: 'close', entity: 'Period', entityId: `${year}-${String(month).padStart(2,'0')}`, after: { year, month }, notes });
    res.json({ success: true, period: upsert });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Reopening a closed month lets it be posted to again, so it takes the same
// sign-off as a manual journal entry, and it is recorded.
app.post('/api/periods/:id/reopen', verifyToken, requireStaff, permit('journal.approve'), async (req, res) => {
  try {
    const p = await ClosedPeriod.findById(req.params.id);
    if (!p) return res.status(404).json({ success: false, error: 'Period not found.' });
    if (p.isOpen) return res.json({ success: true, period: p });
    p.isOpen = true;
    p.reopenedBy = req.user?.name || 'system';
    p.reopenedAt = new Date();
    await p.save();
    await logAudit(req, { action: 'reopen', entity: 'Period', entityId: p._id, after: { year: p.year, month: p.month } });
    res.json({ success: true, period: p });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── PAYMENT METHOD → ACCOUNT MAP CRUD ────────────────────────────────────────
// GET returns the live effective map (defaults + overrides).
app.get('/api/payment-method-map', verifyToken, requireStaff, async (req, res) => {
  try {
    const overrides = await PaymentMethodMap.find().lean();
    res.json({
      success: true,
      defaults: DEFAULT_PAYMENT_ACCOUNT_MAP,
      overrides: Object.fromEntries(overrides.map(o => [o.method, o.accountCode])),
      effective: { ...ctx.PAYMENT_MAP_CACHE },
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Upsert a single mapping. Validates the code resolves against the COA.
app.put('/api/payment-method-map', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const { method, accountCode } = req.body;
    if (!method || !accountCode) return res.status(400).json({ success: false, error: 'method and accountCode are required.' });
    if (!acctMeta(accountCode)) return res.status(400).json({ success: false, error: `Unknown account code ${accountCode}.` });
    const before = await PaymentMethodMap.findOne({ method }).lean();
    const doc = await PaymentMethodMap.findOneAndUpdate(
      { method },
      { method, accountCode, updatedBy: req.user?.name || 'system' },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    await refreshPaymentMap();
    await logAudit(req, { action: 'update', entity: 'PaymentMethodMap', entityId: method, before, after: doc });
    res.json({ success: true, mapping: doc, effective: { ...ctx.PAYMENT_MAP_CACHE } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Reset a single mapping back to its default.
app.delete('/api/payment-method-map/:method', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const before = await PaymentMethodMap.findOneAndDelete({ method: req.params.method }).lean();
    await refreshPaymentMap();
    await logAudit(req, { action: 'delete', entity: 'PaymentMethodMap', entityId: req.params.method, before });
    res.json({ success: true, effective: { ...ctx.PAYMENT_MAP_CACHE } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// GET all active funds - any clocked-in staff, not just accounting.view. This
// is name/balance only (no journal detail), and staff need to see a fund
// exists to request a disbursement against it or to see one they had approved
// - gating it behind accounting.view meant an approved fund was invisible to
// the very staff it was created for.
app.get('/api/revolving-funds', verifyToken, requireStaff, async (req, res) => {
  try {
    const funds = await RevolvingFund.find({ isActive: true }).sort({ createdAt: -1 });
    res.json({ success: true, funds });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// POST create a new fund - superadmin only, immediate (no approval needed for
// superadmin's own action). Everyone else must go through a Requisition Slip
// (type: 'new-fund' in requisitions.js) so fund creation gets the same
// approval gate disbursements already have - this route used to be reachable
// by anyone with accounting.manage despite the comment already saying
// "superadmin only", which is exactly the gap that let a staff account create
// a fully-funded fund with no approval step at all.
app.post('/api/revolving-funds', verifyToken, requireSuperAdmin, atomic(mongoose, async (req, res) => {
  try {
    const { name, initialAmount, description, sourceAccount } = req.body;
    if (!name || !initialAmount || Number(initialAmount) <= 0)
      return res.status(400).json({ success: false, error: 'Fund name and a positive initial amount are required.' });

    // "Paid from" - any cash/bank/e-wallet account (canonical or custom sub-account).
    const isCashLike = (c) => /^(111|112|113)/.test(String(c || ''));
    const srcMeta = acctMeta(sourceAccount);
    const srcCode = (srcMeta && isCashLike(sourceAccount)) ? sourceAccount : '111000';
    const srcName = acctMeta(srcCode)?.name || 'Cash on Hand';
    const amt = Number(initialAmount);

    const fund = await RevolvingFund.create({
      name, initialAmount: amt,
      currentBalance: amt,
      description: description || '',
      createdBy: req.user?.name,
    });

    // Opening journal entry: DR 1050 Petty Cash / CR <chosen source account>
    const je = await JournalEntry.create({
      date: new Date(), description: `Revolving Fund established: ${name} (from ${srcName})`,
      lines: [
        { accountCode: '114000', accountName: 'Petty Cash / Revolving Fund', debit: amt, credit: 0 },
        { accountCode: srcCode, accountName: srcName,                      debit: 0, credit: amt },
      ],
      totalDebit: amt, totalCredit: amt,
      reference: await mkSeqRef('RF-OPEN'),
    });

    // The float came out of a real account, so it is documented like any
    // other payment out of it.
    await issueCheckVoucher(req, {
      payeeType: 'other', payeeName: `Petty cash: ${name}`,
      amount: amt, purpose: 'petty-cash', sourceAccount: srcCode,
      notes: 'Fund opened', journalEntryRef: je.reference || '',
    });

    // Record opening tx
    await RevolvingFundTx.create({
      fundId: fund._id, type: 'replenishment',
      amount: Number(initialAmount),
      description: 'Fund opened: initial amount',
      performedBy: req.user?.name, balanceAfter: Number(initialAmount),
      journalRef: je._id,
    });

    emitToMgr('erpUpdated'); // auto-refresh the general ledger (fund opened)
    res.json({ success: true, fund });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// POST disburse from a fund - for those given "Spend from a revolving fund".
// Everyone else files a petty-cash requisition slip, which waits for approval.
// Deliberately NOT approval-gated here: an expense against a revolving fund is
// capped by its own currentBalance (can never overdraw it) and reflects
// immediately - see 'fund-replenish' below for why money going the OTHER
// way (topping the fund back up) is held for approval instead.
app.post('/api/revolving-funds/:id/disburse', verifyToken, requireStaff, permit('funds.spend'), atomic(mongoose, async (req, res) => {
  try {
    const fund = await RevolvingFund.findById(req.params.id);
    if (!fund || !fund.isActive) return res.status(404).json({ success: false, error: 'Fund not found.' });

    const { amount, description, categoryCode } = req.body;
    const payee = String(req.body.payee || '').trim().slice(0, 120);
    const refNo = String(req.body.refNo || '').trim().slice(0, 60);
    const amt = Number(amount);
    if (!amt || amt <= 0) return res.status(400).json({ success: false, error: 'Amount must be a positive number.' });
    if (!description?.trim()) return res.status(400).json({ success: false, error: 'Description is required.' });
    if (amt > fund.currentBalance)
      return res.status(400).json({ success: false, error: `Insufficient fund balance. Available: ₱${fund.currentBalance.toFixed(2)}` });

    const expCode = categoryCode || '760000';
    const { ACCOUNTS } = await import('../lib/chartOfAccounts.js');
    const expName  = ACCOUNTS[expCode]?.name || 'Other Operating Expenses';

    fund.currentBalance = +(fund.currentBalance - amt).toFixed(2);
    await fund.save();

    // DR expense / CR 1050 Petty Cash
    const je = await JournalEntry.create({
      date: new Date(), description: `Revolving Fund disbursement (${fund.name}): ${description}`,
      lines: [
        { accountCode: expCode, accountName: expName,                    debit: amt, credit: 0 },
        { accountCode: '114000',  accountName: 'Petty Cash / Revolving Fund', debit: 0, credit: amt },
      ],
      totalDebit: amt, totalCredit: amt,
      reference: await mkSeqRef('RF-OUT'),
    });

    await issueCheckVoucher(req, {
      payeeType: 'other', payeeName: payee || description.trim() || `Petty cash: ${fund.name}`,
      amount: amt, purpose: 'petty-cash', sourceAccount: '114000',
      notes: `Paid out of ${fund.name}`, journalEntryRef: je.reference || '',
    });
    const tx = await RevolvingFundTx.create({
      fundId: fund._id, type: 'disbursement', amount: amt,
      description, categoryCode: expCode, payee, refNo,
      performedBy: req.user?.name,
      balanceAfter: fund.currentBalance,
      journalRef: je._id,
    });

    emitToMgr('erpUpdated'); // auto-refresh the general ledger (fund disbursement)
    res.json({ success: true, fund, tx });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// Replenishing a fund used to be immediate here (superadmin/accounting.manage
// only). It now ALWAYS requires approval - unlike a disbursement (capped by
// currentBalance, reflects immediately, see /disburse above), a replenishment
// draws down a real cash/bank account, so it goes through the same
// request → approve flow as petty-cash and procurement: file via
// POST /api/requisition-slips { type: 'fund-replenish', fundId, amount?,
// sourceAccount?, note? }, then POST /api/requisition-slips/:id/approve
// (requisitions.approve) actually moves the money. See requisitions.js.

// GET transaction history for a fund
app.get('/api/revolving-funds/:id/transactions', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const total = await RevolvingFundTx.countDocuments({ fundId: req.params.id });
    const txs   = await RevolvingFundTx.find({ fundId: req.params.id })
      .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit);
    res.json({ success: true, txs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// A spend rejected before rejecting put the money back (it was charged to the
// custodian as an advance): put it back into the fund now, once.
app.post('/api/revolving-funds/:id/transactions/:txId/return', verifyToken, requireSuperAdmin, atomic(mongoose, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.txId || '')) return res.status(400).json({ success: false, error: 'Invalid transaction.' });
    const tx = await RevolvingFundTx.findOne({ _id: req.params.txId, fundId: req.params.id });
    if (!tx || tx.type !== 'disbursement' || tx.validation?.status !== 'Rejected') return res.status(404).json({ success: false, error: 'Rejected spend not found in this fund.' });
    if (tx.validation.returnedRef) return res.status(409).json({ success: false, error: 'This one is already back in the fund.' });
    const fund = await RevolvingFund.findById(tx.fundId);
    if (!fund) return res.status(404).json({ success: false, error: 'Fund not found.' });
    const reference = await mkSeqRef('RF-RET');
    const je = await JournalEntry.create({
      date: new Date(), description: `Rejected spend put back into ${fund.name}: ${tx.description}`,
      lines: [
        { accountCode: '114000', accountName: 'Petty Cash / Revolving Fund', debit: tx.amount, credit: 0 },
        { accountCode: '170100', accountName: 'Advances to Employees', debit: 0, credit: tx.amount },
      ],
      totalDebit: tx.amount, totalCredit: tx.amount, reference,
    });
    fund.currentBalance = +((Number(fund.currentBalance) || 0) + tx.amount).toFixed(2);
    await fund.save();
    const back = await RevolvingFundTx.create({ fundId: fund._id, type: 'replenishment', amount: tx.amount,
      description: `Returned - rejected: ${tx.description}`.slice(0, 200), categoryCode: tx.categoryCode, performedBy: req.user?.name,
      balanceAfter: fund.currentBalance, journalRef: je._id });
    tx.set('validation.returnedRef', reference);
    await tx.save();
    await logAudit(req, { action: 'return', entity: 'RevolvingFundTx', entityId: tx._id, after: { amount: tx.amount, reference } });
    emitToMgr('erpUpdated');
    res.json({ success: true, fund, returned: back, reference });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// ── VALIDATION ────────────────────────────────────────────────────────────────
// Spending from a fund posts at once (see /disburse), but the fund is not
// topped up again until every spend has been checked against its receipt.
// Validated: the receipt supports it. Rejected: it does not - the amount comes
// back off the expense and is owed by the person who spent it (Advances to
// Employees), to be settled like any other advance.
const txForValidation = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.txId || '')) { res.status(400).json({ success: false, error: 'Invalid transaction.' }); return null; }
  const tx = await RevolvingFundTx.findOne({ _id: req.params.txId, fundId: req.params.id });
  if (!tx || tx.type !== 'disbursement') { res.status(404).json({ success: false, error: 'Spend not found in this fund.' }); return null; }
  if (tx.validation?.status !== 'Unvalidated') { res.status(409).json({ success: false, error: `This spend is already ${tx.validation?.status || 'settled'}.` }); return null; }
  // Nobody checks their own receipts.
  if (tx.performedBy && tx.performedBy === req.user?.name && String(req.user?.role || '').toLowerCase() !== 'superadmin') {
    res.status(403).json({ success: false, error: 'Someone other than the person who spent it has to validate this.' }); return null;
  }
  return tx;
};

// Every spend still waiting for that check, across all funds - what the
// Approvals page lists, so nobody has to open each fund to find them.
app.get('/api/revolving-funds/unvalidated', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    const txs = await RevolvingFundTx.find({ type: 'disbursement', 'validation.status': 'Unvalidated' }).sort({ date: 1 }).limit(500).lean();
    const funds = new Map((await RevolvingFund.find({ _id: { $in: txs.map(t => t.fundId) } }, { name: 1 }).lean()).map(f => [String(f._id), f.name]));
    res.json({
      success: true,
      rows: txs.map(t => ({
        _id: t._id, fundId: t.fundId, fundName: funds.get(String(t.fundId)) || 'Fund', date: t.date, amount: t.amount,
        description: t.description, payee: t.payee || '', refNo: t.refNo || '', spentBy: t.performedBy || '',
        account: acctMeta(t.categoryCode)?.name || t.categoryCode || '',
      })),
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/revolving-funds/:id/transactions/:txId/validate', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const tx = await txForValidation(req, res); if (!tx) return;
    tx.validation = { status: 'Validated', by: req.user?.name || '', at: new Date(), reason: '', reversalRef: '' };
    await tx.save();
    await logAudit(req, { action: 'validate', entity: 'RevolvingFundTx', entityId: tx._id, after: { amount: tx.amount, description: tx.description } });
    res.json({ success: true, tx });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/revolving-funds/:id/transactions/:txId/reject', verifyToken, ...canPostAcct, atomic(mongoose, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    if (!reason) return res.status(400).json({ success: false, error: 'Say why the receipt is not accepted.' });
    const tx = await txForValidation(req, res); if (!tx) return;
    // Stock bought from the fund is on the shelf; taking it off the books
    // here would leave the stock count and the ledger disagreeing.
    if (!/^[5-9]/.test(String(tx.categoryCode || ''))) {
      return res.status(400).json({ success: false, error: 'This spend bought stock. Return or adjust the stock instead of rejecting the receipt.' });
    }
    // The money goes back into the fund as an IN: the spend is undone.
    const fund = await RevolvingFund.findById(tx.fundId);
    const expName = acctMeta(tx.categoryCode)?.name || tx.categoryCode;
    const reference = await mkSeqRef('RF-REJ');
    const je = await JournalEntry.create({
      date: new Date(),
      description: `Revolving fund spend rejected (${fund?.name || 'fund'}): ${tx.description} - back into the fund. ${reason}`,
      lines: [
        { accountCode: '114000', accountName: 'Petty Cash / Revolving Fund', debit: tx.amount, credit: 0 },
        { accountCode: tx.categoryCode, accountName: expName, debit: 0, credit: tx.amount },
      ],
      totalDebit: tx.amount, totalCredit: tx.amount, reference,
    });
    tx.validation = { status: 'Rejected', by: req.user?.name || '', at: new Date(), reason: reason.slice(0, 500), reversalRef: reference, returnedRef: reference };
    await tx.save();
    let back = null;
    if (fund) {
      fund.currentBalance = +((Number(fund.currentBalance) || 0) + tx.amount).toFixed(2);
      await fund.save();
      back = await RevolvingFundTx.create({ fundId: fund._id, type: 'replenishment', amount: tx.amount,
        description: `Returned - rejected: ${tx.description}`.slice(0, 200), categoryCode: tx.categoryCode, performedBy: req.user?.name,
        balanceAfter: fund.currentBalance, journalRef: je._id });
    }
    await logAudit(req, { action: 'reject', entity: 'RevolvingFundTx', entityId: tx._id, after: { amount: tx.amount, reason, reference } });
    emitToMgr('erpUpdated');
    res.json({ success: true, tx, reference, fund, returned: back });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// ── LIQUIDATION REPORT ────────────────────────────────────────────────────────
// The revolving-fund liquidation sheet the office already fills in by hand:
// every spend in the period with its payee, account, particulars and amount,
// the share of the fund still left after each one, and the total to
// replenish. Oldest first, the way the sheet reads. Defaults to the last 7 days.
app.get('/api/revolving-funds/:id/liquidation', verifyToken, ...canViewAcct, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id || '')) return res.status(400).json({ success: false, error: 'Invalid fund.' });
    const fund = await RevolvingFund.findById(req.params.id).lean();
    if (!fund) return res.status(404).json({ success: false, error: 'Fund not found.' });
    const end = req.query.end ? dayEnd(req.query.end) : new Date();
    const start = req.query.start ? dayStart(req.query.start) : new Date(end.getTime() - 6 * 86400000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return res.status(400).json({ success: false, error: 'Give a valid start and end date.' });
    }
    const txs = await RevolvingFundTx.find({ fundId: fund._id, type: 'disbursement', date: { $gte: start, $lte: end } })
      .sort({ date: 1, createdAt: 1 }).lean();
    const float = Number(fund.initialAmount) || 0;
    let remaining = float;
    const rows = txs.map((t) => {
      // A rejected spend that went back into the fund no longer counts.
      const back = t.validation?.status === 'Rejected' && !!t.validation?.returnedRef;
      if (!back) remaining = +(remaining - t.amount).toFixed(2);
      const meta = acctMeta(t.categoryCode);
      return {
        _id: t._id, date: t.date, refNo: t.refNo || '', payee: t.payee || '',
        account: `${t.categoryCode}${meta ? ` - ${meta.name}` : ''}`,
        particulars: t.description, amount: t.amount,
        pctRemaining: float ? +(remaining / float).toFixed(5) : 0,
        runningBalance: remaining,
        spentBy: t.performedBy || '',
        status: t.validation?.status || 'Validated',
        validatedBy: t.validation?.by || '', reason: t.validation?.reason || '', returned: back,
      };
    });
    const sum = (list) => +list.reduce((s, r) => s + r.amount, 0).toFixed(2);
    res.json({
      success: true,
      fund: { _id: fund._id, name: fund.name, float, currentBalance: fund.currentBalance },
      period: { start, end },
      rows,
      totals: {
        spent: sum(rows),
        validated: sum(rows.filter(r => r.status === 'Validated')),
        unvalidated: sum(rows.filter(r => r.status === 'Unvalidated')),
        rejected: sum(rows.filter(r => r.status === 'Rejected')),
        // What the fund needs to be whole again, whatever the period shows.
        toReplenish: +(float - fund.currentBalance).toFixed(2),
      },
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// PATCH deactivate a fund (superadmin only)
app.patch('/api/revolving-funds/:id/close', verifyToken, ...canPostAcct, async (req, res) => {
  try {
    const fund = await RevolvingFund.findByIdAndUpdate(req.params.id, { isActive: false }, { returnDocument: 'after' });
    if (!fund) return res.status(404).json({ success: false, error: 'Fund not found.' });
    res.json({ success: true, fund });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── ACTIVE PAYMENT METHODS (POS / Customer Portal / QR Menu / Online Shop) ────
// The single source of truth every ordering surface reads to build its
// tender picker. Nothing here touches the database: it is assembled from the
// same in-memory maps accountForPaymentMethod() itself reads (DEFAULT_PAYMENT_
// ACCOUNT_MAP + CUSTOM_META, refreshed on every COA mutation), so serving it
// costs microseconds and there is no polling story to worry about - clients
// fetch it once, cache it locally, and only refetch when the
// 'paymentMethodsUpdated' socket event tells them the set actually changed
// (emitted from the /api/accounts CRUD routes above).
//
// Two kinds of entry:
//   'canonical' - the built-in tenders (Cash, Bank Transfer, Check, QR, GCash,
//     Maya, Maribank, Other E-Wallet, On Account). These are wired into core
//     app logic (EOD cash reconciliation, arSettled semantics, credit-limit
//     gating) and are always present - they are not something this screen can
//     turn off. Delivery-partner tenders (Grab/Foodpanda/Lalamove/Manual
//     Delivery/Pickup) are deliberately excluded: those are operational
//     dispatch channels a cashier picks, not something a customer selects.
//   'custom' - a sub-account someone added under a payment-relevant parent in
//     the Routing screen (e.g. "GoTyme" under 113000). Selectable by name,
//     toggleable via PATCH /api/accounts/:id/active, and only disappears from
//     this list when deactivated - never silently, since deleting is blocked
//     the moment it has a real journal entry against it.
// PUBLIC, same as GET /api/products - a customer picking a tender on the QR
// menu or the client portal has no staff/client session to present yet at the
// point this is needed (it drives the picker BEFORE checkout). Nothing here
// is sensitive: just tender names and which COA bucket they route to, the
// same account codes already visible on any printed receipt.
app.get('/api/payment-methods/active', async (req, res) => {
  try {
    const GROUP_BY_PARENT = {
      '111000': 'In-Store', '112000': 'In-Store', '115000': 'In-Store',
      '113000': 'E-Wallets',
      '220000': 'Credit',
    };
    // Canonical tenders customers/cashiers actually select. Keeping this list
    // separate from DEFAULT_PAYMENT_ACCOUNT_MAP's full keyset is what excludes
    // the delivery-partner channels described above.
    const CANONICAL_SELECTABLE = ['Cash', 'Bank Transfer', 'Check', 'QR', 'GCash', 'Maya', 'Maribank', 'Other E-Wallet', 'On Account'];
    // Seeded at boot (see SEED_SUB_ACCOUNTS) as custom COA children so
    // dispatch channels get their own GL bucket, but they are NOT something a
    // customer picks as a tender - a cashier assigns the delivery channel
    // separately. Excluded by name so they don't leak into the picker list.
    const DELIVERY_CHANNEL_NAMES = new Set(['Grab Delivery', 'Foodpanda', 'Lalamove', 'Manual Delivery', 'Pickup']);

    const methods = CANONICAL_SELECTABLE.map(name => {
      const code = DEFAULT_PAYMENT_ACCOUNT_MAP[name];
      return { name, code, parent: code, kind: 'canonical', group: GROUP_BY_PARENT[code] || 'In-Store' };
    });

    for (const [code, meta] of CUSTOM_META.entries()) {
      if (!GROUP_BY_PARENT[meta.parent]) continue;         // not under a payment-relevant parent
      if (meta.isActive === false) continue;                // deactivated - see PATCH .../active
      // A custom child whose name collides with a canonical one (the
      // auto-bind case in accountForPaymentMethod) is a ROUTE for that
      // existing tender, not a new one - don't list it twice.
      if (CANONICAL_SELECTABLE.some(n => n.toLowerCase() === String(meta.name).trim().toLowerCase())) continue;
      if (DELIVERY_CHANNEL_NAMES.has(meta.name)) continue;
      methods.push({ name: meta.name, code, parent: meta.parent, kind: 'custom', group: GROUP_BY_PARENT[meta.parent] });
    }

    res.json({ success: true, methods });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Cash taken out of the till for a purchase is an expense, and the shift route
// files it through this same function - one way of recording an expense, not
// two that can drift apart.
ctx.createExpenseEntry = createExpenseEntry;

}
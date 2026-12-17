// orders routes - moved verbatim from server.js (feature-driven restructure).
// All models/helpers/middleware still live in server.js and arrive via ctx.
/* eslint-disable no-unused-vars */
import { resolveCreditLimit, checkCreditAvailable, arBalance, isFullySettled, isReceivableStatus, OPENING_AR_STATUS } from '../lib/credit.js';
import { sameName, nameKeyOf } from '../lib/caps.js';
import { businessDateStr, businessTimeZone } from '../lib/businessTime.js';
import { title, partyName, MONEY_MAX, roundCentavo } from '../lib/normalize.js';
import { roundMoney } from '../lib/money.js';
import { withOptionalTransaction } from '../lib/txn.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { releaseCancelledOrderNumber, releaseCancelledOrderNumbers } from '../lib/orderNumbers.js';
import { captureError } from '../lib/errorLog.js';
import { seriesPrefix, normalizePrefix } from '../lib/docSeries.js';
import { loadTierContext, resolveEffectiveDiscountPercent } from '../lib/discounts.js';
import { resolveTierPercent, resolveTierUnitPrice } from '../lib/priceTiers.js';
import { buildSalePriceMap, saleUnitPrice, activeSalesQuery } from '../lib/salePricing.js';
import { saleRevenueLines, vatShare, vatFromInclusive, deliveryFeeVat, OUTPUT_VAT } from '../lib/vatPosting.js';
import { loadVatConfig as loadVatConfigShared } from '../lib/vatSettings.js';
import { isAnonymousCustomerName } from '../lib/customerName.js';
// Action permissions. Each route below changes data, and was guarded only by
// "is staff" - so a plain staff account could, through the API, do what the
// permission catalogue reserves for a role that holds the matching
// .manage key (see lib/authz.js PERMISSIONS). `permit` is the same
// requirePermission the context hands out, imported under a short name so
// it reads the same in every file.
import { requirePermission as permit, requireAnyPermission as permitAny, hasPermission } from '../lib/authz.js';
import { checkApproval, orderIsPaid } from '../lib/approval.js';
import { AR_PAYMENT_METHOD_FILTER } from '../lib/ledger.js';

import { atomic } from '../lib/atomicRoute.js';
import { saleMoney, refundFrom, spread, tookNoStock, waitingCostOf, waitingCostLines } from '../lib/backdatedReturn.js';
import { unrefundedLines, partlyReturned, refundsTurnedAround, netLines } from '../lib/voidAfterRefund.js';
import { closeDayOrders } from '../lib/dayClose.js';
import { overStock, overStockMessage, committedStock, oneAtATime } from '../lib/clientStock.js';
import { settleBatchPayment } from '../lib/batchReceivable.js';
import { stockMovesFrom, movesToReturn, hasStockMoves, roundQty } from '../lib/stockMoves.js';
import { syncTransferBooking } from '../lib/stockTransfer.js';
import { readNegativeStockMode, saleStockFilter, blockedNote, flagBelowZero } from '../lib/negativeStock.js';
import { missingReference } from '../lib/paymentRef.js';
import { paidInFull } from '../lib/orderHold.js';
export default function registerOrders(ctx) {
  // Every completed sale used to tell every open screen - dashboards, QR
  // phones, portals - to reload the catalogue (2026-11 audit, M112). The stock
  // it changed matters, so the signal still goes, but at most once in
  // MENU_REFRESH_MS however many sales complete: one refresh for a rush, not
  // one per order. Products going unavailable still announce themselves at once.
  const MENU_REFRESH_MS = 10_000;
  let menuTimer = null;
  const menuUpdatedSoon = () => {
    if (menuTimer) return;
    menuTimer = setTimeout(() => { menuTimer = null; ctx.emitToAll('menuUpdated'); }, MENU_REFRESH_MS);
    menuTimer.unref?.();
  };
  const {
    app,
    io,
    currentTokenVersion,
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
    computeOrderVat,
    normaliseVatRate,
    DEFAULT_VAT_RATE,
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
    currentBranchCode,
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
    Sale,
    Quotation,
    hasPermission,
    OrderSchema,
    Order,
    QRSessionSchema,
    QRSession,
    InventorySchema,
    Inventory,
    JournalEntrySchema,
    JournalEntry,
    TenantStatsSchema,
    TenantStats,
    STATS_SHARDS,
    ProductStatsSchema,
    ProductStats,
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
    PriceTier,
    RefreshSessionSchema,
    RefreshSession,
    RoleSchema,
    Role,
    AuditLogSchema,
    AuditLog,
    CheckVoucher,
    issueCheckVoucher,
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
    requirePermission,
    verifyOrderAuth,
    requireAnyPermission,
  } = ctx;

// Small randomized backoff between WriteConflict retries on the completion/
// void/refund/partial-fulfill/drop-remaining transactions. Every one of them
// now writes the same singleton TenantStats doc (see applyStatsDelta below),
// so a burst of truly-simultaneous requests retrying with zero delay tends to
// re-collide with each other on the very next attempt - a short jittered
// pause spaces the retries out and lets one of them land.
const STATS_RETRY_ATTEMPTS = 6;
const statsRetryDelayMs = (attempt) => (15 + Math.floor(Math.random() * 55)) * attempt;
const statsRetryDelay = (attempt) => new Promise((r) => setTimeout(r, statsRetryDelayMs(attempt)));

// Shared by every route whose handler writes to the hot sharded TenantStats/
// ProductStats documents (complete/void/partial-fulfill/drop-remaining/refund).
// `onceFn(req, res, mayRetry)` returns `true` to ask for another attempt (a
// transient WriteConflict with nothing sent yet) or falsy once it has either
// succeeded or already written a response - see each *Once function's own
// catch block for the transient-error check that produces this signal.
async function runWithStatsRetry(onceFn, req, res) {
  for (let attempt = 1; attempt <= STATS_RETRY_ATTEMPTS; attempt++) {
    const retry = await onceFn(req, res, attempt < STATS_RETRY_ATTEMPTS);
    if (retry !== true) return;
    await statsRetryDelay(attempt);
  }
}

// The registered receipt serial, issued as the sale completes: an unfinished or
// cancelled order never had a receipt, and spending a serial on one would leave
// a gap in the series that has to be explained to an examiner.
//
// Deliberately NOT inside the completion transaction. The counter is a single
// document every completing sale touches, and adding it to a transaction that
// already contends on the stats counters made two tills completing at the same
// instant collide often enough to exhaust the retries and fail the sale. It
// runs after the commit instead, as its own atomic increment, so a serial is
// spent only by a sale that really did complete.
// A delivery receipt for what just left, numbered after the save committed
// (like the OR) so a retried transaction never burns a number. Logistics only:
// a café hands the goods over the counter.
const issueDeliveryReceipt = async (order, lines) => {
  if (BUSINESS_TYPE !== 'log' || !order?._id || !lines?.length) return '';
  try {
    const drNumber = await mkSeqRef('DR');
    await Order.updateOne({ _id: order._id }, { $set: { drNumber }, $push: { deliveryReceipts: { drNumber, at: new Date(), lines } } });
    order.drNumber = drNumber;
    return drNumber;
  } catch (err) { log.error({ err }, 'delivery receipt numbering failed'); return ''; }
};
const drLine = (it, index, qty) => ({ index, name: it.name, itemCode: it.productCode || '', qty });

const assignOrNumber = async (order, attempt = 1) => {
  if (!order || order.orNumber || order.isComplimentary) return order?.orNumber || '';
  try {
    const [prefixRow, startRow] = await Promise.all([
      Settings.findOne({ key: 'orPrefix' }).lean(),
      Settings.findOne({ key: 'orStartNumber' }).lean(),
    ]);
    // Normalised through the same registry as every other series, so a prefix
    // typed as "OR-" and one typed as "OR" both print OR-00001251.
    const prefix = normalizePrefix(prefixRow?.value, 'OR');
    const start = Math.max(0, parseInt(startRow?.value, 10) || 0);
    const counter = await Counter.findOneAndUpdate(
      { _id: 'OR-SERIAL' },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' },
    );
    const orNumber = `${prefix}-${String(start + (counter?.seq || 0)).padStart(8, '0')}`;
    // Guarded on the field still being empty, so a concurrent writer can never
    // stamp a second number over the first.
    const wrote = await Order.updateOne({ _id: order._id, $or: [{ orNumber: '' }, { orNumber: { $exists: false } }] }, { $set: { orNumber } });
    if (wrote.modifiedCount > 0) { order.orNumber = orNumber; return orNumber; }
    const fresh = await Order.findById(order._id, { orNumber: 1 }).lean();
    order.orNumber = fresh?.orNumber || '';
    // Nobody else stamped one either, so the write simply did not land - the
    // serial just taken is spent, and another attempt takes the next one.
    if (!order.orNumber && attempt < 3) return assignOrNumber(order, attempt + 1);
    return order.orNumber;
  } catch (err) {
    // The sale itself is already committed and a completed order is immutable,
    // so nothing downstream will get another chance at this - but failing the
    // sale over a receipt number would be far worse than a receipt that has to
    // be numbered by hand. Logged loudly so it is not silent.
    console.error('[OR SERIAL] could not assign a receipt number:', err?.message || err);
    captureError?.(null, err);
    return '';
  }
};

// Is this a MongoDB transaction error worth retrying (another writer collided
// with us on the same document) rather than a real failure? Shared by every
// *Once function's catch block above so the classification can't drift
// between the 5 stats-writing routes.
function isTransientTxnError(err) {
  const msg = String(err?.errorLabels || err?.message || '');
  return (err?.errorLabels || []).includes('TransientTransactionError') || /WriteConflict|Write conflict/i.test(msg);
}

// Mirrors exactly what the old unbounded Order.aggregate() dashboard queries
// computed (see reports.js), but as an O(1) running total kept in TenantStats/
// ProductStats and updated atomically, in the SAME transaction, wherever an
// order's status flips to/from 'Completed'. sign=+1 when an order newly becomes
// Completed (main completion, unvoid, partial-fulfill's final round, drop-
// remaining); sign=-1 when a Completed order stops being Completed (void,
// refund - both full and partial refunds move status off 'Completed', so both
// fully reverse the counters, same as the old aggregation would simply stop
// counting them). Complimentary orders never contribute to ProductStats,
// mirroring reports.js's `isComplimentary: { $ne: true }` filter on that query.
async function applyStatsDelta(order, sign, session) {
  const orderRevenue = order.isComplimentary ? 0 : (order.total || 0);
  const orderComp = order.isComplimentary ? (order.subtotal || 0) : 0;

  // Random shard: spreads concurrent writers across STATS_SHARDS documents
  // instead of all colliding on one (see the schema comment in server.js for
  // why these are sharded rather than true singletons).
  const tenantShard = Math.floor(Math.random() * STATS_SHARDS);
  await TenantStats.findOneAndUpdate(
    { businessType: BUSINESS_TYPE, shard: tenantShard },
    { $inc: {
        cumulativeRevenue: sign * orderRevenue,
        cumulativeComp: sign * orderComp,
        cumulativeOrderCount: sign * 1,
        cumulativeNonCompCount: sign * (order.isComplimentary ? 0 : 1),
      } },
    { session, upsert: true }
  );

  if (order.isComplimentary) return;

  const byName = new Map();
  for (const item of (order.items || [])) {
    const qty = item.quantity || 0;
    const rev = (item.price || 0) * qty;
    const prev = byName.get(item.name) || { qty: 0, rev: 0 };
    byName.set(item.name, { qty: prev.qty + qty, rev: prev.rev + rev });
  }
  // One round trip for every distinct product on the order, instead of one
  // findOneAndUpdate per product awaited sequentially inside this transaction.
  const ops = [];
  for (const [name, { qty, rev }] of byName) {
    const productShard = Math.floor(Math.random() * STATS_SHARDS);
    ops.push({
      updateOne: {
        filter: { businessType: BUSINESS_TYPE, productName: name, shard: productShard },
        update: { $inc: { cumulativeQty: sign * qty, cumulativeRevenue: sign * rev } },
        upsert: true,
      },
    });
  }
  if (ops.length) await ProductStats.bulkWrite(ops, { session });
}

// Recipe ingredients snapshot an Inventory _id at build time (baseRecipe/
// sizes.recipe/addOns.recipe - see the ProductSchema comment in server.js).
// That reference goes dangling the instant the linked inventory doc is
// deleted and recreated (Purge Data, or just re-adding the item) even though
// an item with the exact same name now exists - the product would then look
// "in stock" (products.js already falls back to name matching for that) but
// every deduction/restock site below was still querying the dead _id
// directly and silently doing nothing. Every one of those sites now resolves
// through here first instead of trusting ing.invId - falls back to a live
// name match, returns null (same as "unresolvable" today) if neither hits.
// Which recipe an add-on takes, for a sale AND for every path that puts a
// sale back - void, refund, partial refund. They used to resolve it five times
// over, each on its own, which is how a reversal can return less than the sale
// took. One rule now:
//   1. the product's own recipe for that add-on, when it carries one - an
//      extra shot can be a different amount on a different drink;
//   2. a modifier option ("Milk: Oat") from the product's modifier groups;
//   3. the add-on's own recipe, set once in Menu Setup's Add-Ons. The copy a
//      product keeps when an add-on is attached is created empty, so without
//      this an extra shot never took any coffee.
async function resolveAddOnRecipe(product, addOnName, session) {
  const name = String(addOnName || '');
  const own = product?.addOns?.find(a => sameName(a.name, name))?.recipe;
  if (own?.length) return own;
  if (name.includes(': ')) {
    const [grpName, optName] = name.split(': ');
    const grp = (product?.modifierGroups || []).find(g => g && sameName(g.name, grpName));
    return grp?.options?.find(o => sameName(o.name, optName))?.recipe || [];
  }
  const addOn = await AddOn.findOne({ name }, { recipe: 1 }).session(session ?? null).lean();
  return addOn?.recipe || [];
}

async function resolveIngInvId(ing, session) {
  // A non-stock ingredient never resolves to inventory, whatever it is called.
  // Without this the name fallback below would silently start deducting the day
  // somebody happened to create a stock item called "FILTERED WATER" - the
  // recipe would not have changed, but every sale would begin draining it.
  if (ing?.nonStock) return null;
  if (ing?.invId) {
    const byId = await Inventory.findById(ing.invId, { _id: 1 }).session(session);
    if (byId) return ing.invId;
  }
  if (ing?.name) {
    const byName = await Inventory.findOne({ itemName: ing.name }, { _id: 1 }).session(session);
    if (byName) return String(byName._id);
  }
  return null;
}

// The business's VAT registration, read fresh per order. Deliberately not cached:
// flipping the toggle must take effect on the very next sale, and one extra
// indexed lookup is nothing next to the writes an order already performs.
//
// Absent settings mean a non-VAT business, which is how every install behaved
// before VAT existed - so an untouched system keeps its current totals exactly.
// VAT configuration lives in lib/vatSettings.js - shared with the backdated
// sale path and the VAT return, so every posting reads one set of rules.
const loadVatConfig = () => loadVatConfigShared(Settings);


// Repeat-walk-in auto-promotion: a POS sale with a real (non-"Guest") customerName
// that isn't already tied to a ClientAccount. Once the same name has 3 Completed
// orders, they're "our client" - get their own CUS-1000-Axxxx code instead of
// sharing WALK_IN_CUSTOMER_CODE. The promoted account has no usable login (staff
// can add one later via /api/client-accounts if the client wants portal access).
// Fire-and-forget after the triggering request has already responded - never let
// this delay or fail an order completion.
async function maybePromoteWalkInClient(order) {
  try {
    if (order.clientAccountId || order.placedByClient) return;
    const name = (order.customerName || '').trim();
    // A stand-in ("Guest", "Walk-in") is not a customer, so it is never counted
    // towards promotion - see lib/customerName.js for what went wrong without it.
    if (isAnonymousCustomerName(name)) return;

    const nameRegex = new RegExp(`^${escapeRegex(name)}$`, 'i');

    // Any client already under this name - one with a portal login included -
    // takes the sale; a second record is never made beside it.
    let account = await ClientAccount.findOne({ name: new RegExp(`^\\s*${name.split(/\s+/).map(escapeRegex).join('\\s+')}\\s*$`, 'i'), mergedInto: { $in: [null, undefined] } }).sort({ source: 1 });
    if (!account) {
      const count = await Order.countDocuments({
        businessType: BUSINESS_TYPE,
        customerName: nameRegex,
        status: 'Completed',
        clientAccountId: { $in: [null, ''] },
      });
      if (count < 3) return; // "bought more than 2" == promote on the 3rd

      const clientCode = await generateNextSequence(ClientAccount, 'CUS-1000', 'clientCode');
      const placeholderUsername = `_pos_${clientCode.toLowerCase()}`;
      const placeholderPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), BCRYPT_ROUNDS);
      account = await ClientAccount.create({
        clientCode, name, username: placeholderUsername, password: placeholderPassword,
        isActive: true, source: 'pos',
      });
      log.info({ clientCode, name }, 'Auto-promoted repeat walk-in to client');

      // Backfill this customer's past walk-in orders so ledger/reports roll up under one code.
      await Order.updateMany(
        { businessType: BUSINESS_TYPE, customerName: nameRegex, clientAccountId: { $in: [null, ''] } },
        { $set: { clientAccountId: String(account._id) } }
      );
    } else {
      await Order.updateOne({ _id: order._id }, { $set: { clientAccountId: String(account._id) } });
    }
  } catch (err) {
    log.error({ err }, 'Walk-in client auto-promotion failed');
  }
}

// Orders
app.get('/api/orders', verifyToken, requireStaff, async (req, res) => {
  try {
    const { page, limit, search, status, start, end } = req.query;
    // Tenancy filter - businessType: undefined still matches via $in so that any
    // unbackfilled docs (shouldn't exist after startup migration) still show up.
    const baseFilter = { isArchived: false, isParked: { $ne: true }, businessType: BUSINESS_TYPE, ...tenantScope(req) };
    // Cancelled orders over a date range, archived days included, so a
    // cancellation can be traced back after the day was closed.
    if (status === 'Cancelled' && (start || end)) {
      delete baseFilter.isArchived;
      baseFilter.status = 'Cancelled';
      baseFilter.createdAt = {};
      if (start) baseFilter.createdAt.$gte = dayStart(start);
      if (end) baseFilter.createdAt.$lte = dayEnd(end);
    }
    // Completed sales the same way, and the refunded ones among them: by the
    // day the sale was completed, so a closed day's order can be refunded.
    if (status === 'Completed' && (start || end)) {
      delete baseFilter.isArchived;
      baseFilter.status = { $in: ['Completed', 'Refunded'] };
      const when = {};
      if (start) when.$gte = dayStart(start);
      if (end) when.$lte = dayEnd(end);
      baseFilter.$and = [{ $or: [{ completedAt: when }, { completedAt: null, createdAt: when }] }];
    }
    if (search && search.trim()) {
      const rx = { $regex: escapeRegex(search.trim()), $options: 'i' };
      baseFilter.$or = [{ customerName: rx }, { orderNumber: rx }, { table: rx }];
    }
    const query = Order.find(baseFilter).sort({ createdAt: -1 }).lean();
    // An SC/PWD cardholder's ID number is sensitive personal information: the
    // order board shows its last four digits to anyone without the books
    // (2026-11 audit, M74). The full number stays on the order for the BIR.
    const seesIds = hasPermission(req.user, 'accounting.view');
    const maskIds = (list) => (seesIds ? list : list.map((o) => (o.scPwdIdNumber
      ? { ...o, scPwdIdNumber: `****${String(o.scPwdIdNumber).slice(-4)}` } : o)));
    if (page && limit) {
      const pageNum = Math.max(1, parseInt(page, 10));
      const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
      query.skip((pageNum - 1) * limitNum).limit(limitNum);
      const [orders, total] = await Promise.all([query, Order.countDocuments(baseFilter)]);
      return res.json({ success: true, orders: maskIds(orders), total, page: pageNum, limit: limitNum });
    }
    // Unpaginated callers (the live order board) get the most recent 2,000.
    // The end-of-day archive keeps the active set far below that; the cap is
    // what stops a register left un-archived for months from returning its
    // whole history in one response.
    const orders = await query.limit(2000);
    res.json({ success: true, orders: maskIds(orders) });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Orders the midnight close cancelled, for the superadmin to bring back through
// Backdated Sales. One already brought back is left out.
app.get('/api/orders/auto-closed', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(end)) || start > end) return res.status(400).json({ success: false, error: 'A valid start and end date are both required.' });
    const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const found = await Order.find({ ...scope, status: 'Cancelled', createdAt: { $gte: dayStart(start), $lte: dayEnd(end) }, isComplimentary: { $ne: true }, $or: [{ autoClosed: true }, { cancelledBy: /^midnight auto-close$/i }] },
      { orderNumber: 1, customerName: 1, clientId: 1, clientAccountId: 1, createdAt: 1, paymentMethod: 1, paymentReference: 1, total: 1, subtotal: 1, discount: 1, deliveryFee: 1, items: 1 }).sort({ createdAt: 1 }).limit(5000).lean();
    const back = new Set(await Order.distinct('importRef', { ...scope, isBackdated: true, importRef: { $in: found.map(o => o.orderNumber) } }));
    const refOf = (o) => String(o.clientAccountId || o.clientId || '');
    const ids = [...new Set(found.map(refOf))].filter(id => id && mongoose.Types.ObjectId.isValid(id));
    const codes = new Map((await ClientAccount.find({ _id: { $in: ids } }, { clientCode: 1 }).lean()).map(c => [String(c._id), c.clientCode]));
    // Entered again after the close: the same customer and amount on a sale from
    // that day to 3 days later. Marked, not left out - a customer may well order
    // the same again - so the import starts with it set to "don't import".
    const left = found.filter(o => !back.has(o.orderNumber));
    const names = [...new Set(left.map(o => String(o.customerName || '').trim()).filter(Boolean))];
    const later = names.length ? await Order.find({ ...scope, status: { $nin: ['Cancelled', 'Voided', 'Refunded', 'Parked'] }, isParked: { $ne: true },
      customerName: { $in: names.map(n => new RegExp(`^${escapeRegex(n)}$`, 'i')) }, createdAt: { $gte: dayStart(start), $lte: new Date(dayEnd(end).getTime() + 3 * 86400000) } },
      { orderNumber: 1, customerName: 1, total: 1, createdAt: 1, status: 1 }).lean() : [];
    const againOf = (o) => later.find(x => String(x.customerName || '').trim().toLowerCase() === String(o.customerName || '').trim().toLowerCase()
      && Math.abs((Number(x.total) || 0) - (Number(o.total) || 0)) < 0.01 && x.createdAt >= o.createdAt && x.createdAt - o.createdAt <= 3 * 86400000 + 86400000);
    const orders = []; const enteredAgain = [];
    for (const o of left) {
      const again = againOf(o);
      if (again) enteredAgain.push({ orderNumber: o.orderNumber, customerName: o.customerName, total: o.total, as: again.orderNumber, status: again.status });
      orders.push({ ...o, day: businessDateStr(o.createdAt), clientCode: codes.get(refOf(o)) || '', ...(again ? { enteredAgainAs: again.orderNumber } : {}) });
    }
    res.json({ success: true, orders, alreadyBack: back.size, enteredAgain });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.get('/api/orders/archives', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { search, start, end, page = 1, limit: lim = 200 } = req.query;
    const filter = { isArchived: true, businessType: BUSINESS_TYPE, ...tenantScope(req) };
    if (search?.trim()) {
      const rx = { $regex: escapeRegex(search.trim()), $options: 'i' };
      filter.$or = [{ customerName: rx }, { orderNumber: rx }, { cashier: rx }, { table: rx }];
    }
    if (start || end) {
      filter.createdAt = {};
      if (start) filter.createdAt.$gte = dayStart(start);
      if (end) { filter.createdAt.$lte = dayEnd(end); }
    }
    const pageNum = Math.max(1, parseInt(page) || 1);
    const pageSize = Math.min(500, parseInt(lim) || 200);
    const [archives, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).skip((pageNum - 1) * pageSize).limit(pageSize).lean(),
      Order.countDocuments(filter)
    ]);
    res.json({ success: true, archives, total, page: pageNum });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── PARKED ORDERS / OPEN TABS ────────────────────────────────────────────────
// IMPORTANT: these literal paths MUST be registered before '/api/orders/:id',
// otherwise Express matches ':id' first and treats "parked"/"park" as an order id.
app.post('/api/orders/park', verifyToken, requireStaff, permit('pos.use'), async (req, res) => {
  try {
    const { items, customerName, table, orderNotes, guestCount } = req.body;
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ success: false, error: 'Cannot park an empty cart.' });
    const subtotal = items.reduce((s, i) => s + ((i.price || 0) + (i.selectedAddOns || []).reduce((a, x) => a + Number(x.price || 0), 0)) * (i.quantity || 1), 0);
    const year = new Date().getFullYear();
    const orderNumber = await generateNextSequence(Order, `ORD-${year}`, 'orderNumber', 'ORD');
    const parked = await Order.create({
      orderNumber, items, customerName: customerName || 'Guest', table: table || 'Dine-In',
      orderNotes: (orderNotes || '').trim().slice(0, 300), guestCount: Math.max(1, parseInt(guestCount) || 1),
      subtotal, total: subtotal, status: 'Parked', isParked: true, cashier: req.user?.name || 'System',
    });
    res.json({ success: true, order: parked });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.get('/api/orders/parked', verifyToken, requireStaff, async (req, res) => {
  try {
    const parked = await Order.find({ isParked: true, isArchived: false, businessType: BUSINESS_TYPE, ...tenantScope(req) }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, parked });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.delete('/api/orders/parked/:id', verifyToken, requireStaff, permit('pos.use'), async (req, res) => {
  try {
    const order = await Order.findOne({ _id: req.params.id, isParked: true });
    if (!order) return res.status(404).json({ success: false, error: 'Parked order not found.' });
    await Order.findByIdAndDelete(req.params.id);
    res.json({ success: true, order });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Fetch a single order by ID (Used for Customer Status Lock)
app.get('/api/orders/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "Order not found" });
    // Access control: staff/admin and authenticated clients get the full document.
    // Anonymous callers (QR status polling) get a PII-SAFE projection so order ids
    // can't be enumerated to harvest customer phone / delivery address.
    // "Privileged" used to mean any valid token with a role - and a client
    // portal token has one ("client"). So one signed-in customer could read
    // any other customer's whole order, phone and delivery address included,
    // by its id. Staff see every order in full; a client sees their OWN in
    // full and anyone else's the way an anonymous visitor would.
    let isPrivileged = false;
    try {
      const raw = req.headers.authorization?.replace(/^Bearer /, '') || '';
      if (raw) {
        const d = jwt.verify(raw, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        const isClient = d?.aud === 'client' || String(d?.role || '').toLowerCase() === 'client';
        if (isClient) {
          const clientId = String(d.clientId || d._id || '');
          isPrivileged = !!clientId && !!(await Order.exists({ _id: req.params.id, clientId }));
        } else if (d?.aud === 'staff' && d._id && hasPermission(d, 'orders.view')) {
          // A current staff session that may see orders - not any signed token
          // with a role: a revoked or demoted person's token kept full access.
          isPrivileged = (Number(d.tv) || 0) >= await currentTokenVersion(d._id);
        }
      }
    } catch { /* invalid/expired token → treat as anonymous */ }
    // Anonymous (QR status page): only with the order's view key.
    if (!isPrivileged) {
      const keyed = await Order.findById(req.params.id, { viewKey: 1 }).select('+viewKey').lean();
      const key = String(req.query.key || '');
      if (!keyed?.viewKey || !key || key !== keyed.viewKey) return res.status(404).json({ success: false, message: "Order not found" });
    }
    const safeProjection = {
      orderNumber: 1, status: 1, dispatchStatus: 1, isParked: 1, table: 1,
      // No customerName: an order id is all an anonymous caller has, and the
      // QR status page shows the order, never who placed it.
      total: 1, createdAt: 1, scheduledTime: 1,
      'items.name': 1, 'items.quantity': 1, 'items.itemStatus': 1, 'items.department': 1,
    };
    const order = await Order.findById(req.params.id, isPrivileged ? undefined : safeProjection);
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });
    res.json(order); // sent as the raw order object so the frontend can read it directly
  } catch (error) {
    captureError(req, error);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// Per-line discount and VAT classification for a set of order lines, from the
// product records and the buyer's client/segment/tier context. Shared by order
// creation and order amendment so an amended line is priced by exactly the
// same rules it was first rung up under - a quantity cut that drops below a
// bulk break loses that break, and nothing else changes.
const buildLinePricing = async (req, items, { buyerClientId = '', buyerSegments = [] } = {}) => {
  const _prodIds = items.map(i => i.productId).filter(Boolean);
  const _prodNames = items.map(i => i.name).filter(Boolean);
  const _discProds = await Product.find(
    { $or: [{ _id: { $in: _prodIds } }, { name: { $in: _prodNames } }] },
    { _id: 1, name: 1, basePrice: 1, discountPercent: 1, clientDiscounts: 1, segmentDiscounts: 1, bulkBreaks: 1, clientBulkBreaks: 1, vatExempt: 1 }
  ).lean();
  const _discById = new Map(_discProds.map(p => [String(p._id), p]));
  const _discByName = new Map(_discProds.map(p => [nameKeyOf(p.name), p]));
  // The buyer's price-tier context, and the per-product discount decision
  // itself, both come from the shared resolver (lib/discounts.js) - the
  // SAME function the pre-checkout price display (products.js) uses, so a
  // buyer is never shown one price and charged a different one.
  const { tierDefaultPct: _tierDefaultPct, perProductTiers: _perProductTiers } = await loadTierContext({
    PriceTier, businessType: BUSINESS_TYPE, tenantScope, req, buyerSegments: buyerSegments,
  });
  const productDiscPct = (item) => {
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    return resolveEffectiveDiscountPercent(p, {
      buyerClientId: buyerClientId, buyerSegments: buyerSegments,
      tierDefaultPct: _tierDefaultPct, perProductTiers: _perProductTiers,
    });
  };
  // Quantity-break bulk pricing, independent of clientDiscounts/segmentDiscounts
  // above - combined via Math.max where it's applied, never stacked.
  const bulkQtyDiscPct = (item) => {
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    const breaks = p?.bulkBreaks || [];
    if (!breaks.length) return 0;
    const qty = Number(item.quantity || 0);
    const qualifying = breaks.filter(b => qty >= Number(b.minQty || 0));
    if (!qualifying.length) return 0;
    return Math.max(0, Math.min(100, Math.max(...qualifying.map(b => Number(b.percent || 0)))));
  };
  // Per-CLIENT quantity breaks, unlike bulkQtyDiscPct above which applies to
  // any buyer. These are quoted as a real PRICE ("once you order 50+, it's
  // PHP 180 each"), not a discount percent, so the tier's price is converted
  // to an equivalent percent-off-basePrice here - same conversion PriceTier's
  // per_product mode already does - and then combined into the same Math.max
  // as every other discount. A buyer who isn't this named client never sees it.
  const clientBulkQtyDiscPct = (item) => {
    if (!buyerClientId) return 0;
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    const breaks = (p?.clientBulkBreaks || []).filter(b => String(b.clientId) === String(buyerClientId));
    if (!breaks.length) return 0;
    const qty = Number(item.quantity || 0);
    const qualifying = breaks.filter(b => qty >= Number(b.minQty || 0));
    if (!qualifying.length) return 0;
    const base = Number(p?.basePrice) || 0;
    if (base <= 0) return 0;
    // The best (lowest) quoted price among qualifying tiers, converted to
    // the discount percent that would produce it.
    const bestPrice = Math.max(0, Math.min(...qualifying.map(b => Math.max(0, Number(b.price) || 0))));
    return Math.max(0, Math.min(100, +(100 - (bestPrice / base) * 100).toFixed(4)));
  };
  // TIER-scoped quantity breaks - unlike clientBulkQtyDiscPct above (one
  // named client) and bulkQtyDiscPct (any buyer), this applies to every
  // client tagged into a per_product tier the buyer belongs to. "Anyone in
  // Kape Sinukuan Price who orders 20+ of this pays ₱550 each." resolveTier
  // Percent already knows how to pick the better of the tier's flat rate and
  // a qualifying break (lib/priceTiers.js) - this just supplies the
  // quantity it needs, which the static pricing table never has.
  const tierBulkQtyDiscPct = (item) => {
    if (!_perProductTiers.length) return 0;
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    if (!p) return 0;
    const qty = Number(item.quantity || 0);
    const pcts = _perProductTiers.map(t => resolveTierPercent(p, t, qty)).filter(v => v !== null);
    return pcts.length ? Math.max(0, Math.min(100, Math.max(...pcts))) : 0;
  };

  // Server-authoritative VAT classification, same rule as the discount lookup:
  // never trust a client-supplied flag, resolve it from the product record.
  const productIsExempt = (item) => {
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    return p?.vatExempt === true;
  };
  const linePercent = (item) => Math.max(productDiscPct(item), bulkQtyDiscPct(item), clientBulkQtyDiscPct(item), tierBulkQtyDiscPct(item));
  // The buyer's exact tier price for a line sold at the product's own price
  // (not a size) - see resolveTierUnitPrice. Used when an order is amended.
  const tierUnitPrice = (item) => {
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    if (!p || !sameName(item.name, p.name)) return null;
    return resolveTierUnitPrice(p, _perProductTiers, { buyerClientId, qty: Number(item.quantity || 0) });
  };
  const listPriceOf = (item) => {
    const p = item.productId ? _discById.get(String(item.productId)) : _discByName.get(nameKeyOf(item.name));
    return p ? Number(p.basePrice) || 0 : null;
  };
  return { linePercent, productIsExempt, tierUnitPrice, listPriceOf };
};

// Unit prices come from the catalogue, never from the request.
//
// The POS, the client portal and the public QR menu all send a `price` on each
// line because that is what they display - and until this existed, the order
// was charged exactly that. Anyone holding a portal login or a table QR could
// post a ₱1 sack. Every line is now re-priced from the records:
//
//   combo line        the combo's own price
//   product line      the size price if a size was picked, else the active
//                     sale price, else the base price
//   add-ons           the product's own add-on, a global add-on, or a
//                     "Group: Option" modifier choice - by name
//   accepted quote    a client ordering what they accepted pays the quoted
//                     price for that product (and no discount on top of it -
//                     the quote already is the agreed number)
//
// A line that matches nothing in the catalogue is a staff-entered open item
// and keeps its price when staff ring it up; from a client or a QR menu it is
// refused. Returns { error } or { quoteIds } (quotations to link to the order).
// ── Money levers at the till ─────────────────────────────────────────────────
// A price other than the catalogue's, a manual discount and a comp each need
// orders.override - or, for a cashier without it, a manager's PIN approval for
// this order (lib/approval.js, the same as cancelling a paid order). Before,
// any till account could sell at P0, give 100% off, or comp an order naming
// any approver it liked. The statutory SC/PWD discount is the cashier's to
// give and needs no approval.
const SC_PWD_MAX_PERCENT = 20;
const overrideOk = (req, target) => {
  if (hasPermission(req.user, 'orders.override')) return { approverName: req.user?.name || '', approverId: String(req.user?._id || '') };
  return checkApproval(req.body?.approval, { permission: 'orders.override', requestedBy: req.user?._id, target: String(target) });
};
const needsOverride = (res, what) => res.status(403).json({
  success: false, needsApproval: 'orders.override',
  error: `${what} needs a manager's approval.`,
});
const manualDiscount = (percent, flat, scPwd) =>
  (Number(flat) || 0) > 0 || ((Number(percent) || 0) > 0 && !(scPwd && Number(percent) <= SC_PWD_MAX_PERCENT));

const resolveCatalogPrices = async (req, items, { selfService, buyerClientId, tierBuyerId = '', tierBuyerSegments = [] }) => {
  const Sale = mongoose.model('Sale');
  const Quotation = mongoose.model('Quotation');
  const ids = [...new Set(items.map(i => String(i.productId || '')).filter(id => mongoose.Types.ObjectId.isValid(id)))];
  const names = [...new Set(items.filter(i => !i.productId).map(i => i.name).filter(Boolean))];
  const [prods, combos, globalAddOns, groups, sales, quotes] = await Promise.all([
    Product.find({ $or: [{ _id: { $in: ids } }, { name: { $in: names } }] }, { name: 1, basePrice: 1, baseSize: 1, sizes: 1, addOns: 1, isArchived: 1, isAvailable: 1, clientDiscounts: 1, clientBulkBreaks: 1 }).lean(),
    Combo.find({ _id: { $in: ids } }, { name: 1, price: 1, items: 1 }).lean(),
    AddOn.find({}, { name: 1, price: 1 }).lean(),
    ModifierGroup.find({}, { name: 1, options: 1 }).lean(),
    Sale.find(activeSalesQuery()).lean(),
    buyerClientId
      ? Quotation.find({ clientAccountId: String(buyerClientId), status: 'Accepted', $or: [{ orderId: null }, { orderId: { $exists: false } }] }).lean()
      : [],
  ]);
  const prodById = new Map(prods.map(p => [String(p._id), p]));
  const prodByName = new Map(prods.map(p => [nameKeyOf(p.name), p]));
  const comboById = new Map(combos.map(c => [String(c._id), c]));
  const { map: saleMap } = buildSalePriceMap(sales);

  // Accepted, not-yet-ordered quote lines this client may order at the quoted price.
  const quoted = new Map(); // key (productId or name) -> { price, quoteId }
  for (const q of quotes) {
    if (q.validUntil && new Date(q.validUntil) < new Date()) continue;
    for (const l of (q.lines || [])) {
      if (l.quotedPrice == null) continue;
      const key = l.productId ? `id:${l.productId}` : `name:${l.name}`;
      quoted.set(key, { price: Number(l.quotedPrice), quantity: Number(l.quantity) || 1, quoteId: String(q._id) });
    }
  }
  // The buyer's per-product tiers - a tier's set price is the unit price (priceTiers.js).
  const { perProductTiers: markupTiers } = tierBuyerSegments.length
    ? await loadTierContext({ PriceTier, businessType: BUSINESS_TYPE, tenantScope, req, buyerSegments: tierBuyerSegments })
    : { perProductTiers: [] };
  const quoteIds = new Set();
  // Self-service lines always take the catalogue price. Staff at the till may
  // ring up a different one (a negotiated price, a quote read off paper), but
  // every such override is returned: the caller requires orders.override or a
  // manager's approval for it (see overrideOk) and writes it to the audit log.
  // `kind` says whether it is the line's own price or an add-on's.
  const overrides = [];
  const badPrice = (v) => !Number.isFinite(v) || v < 0 || v > MONEY_MAX;
  const setPrice = (target, label, catalogue, kind = 'item') => {
    const entered = Number(target.price);
    if (selfService || target.price === undefined || target.price === null || target.price === '') { target.price = catalogue; return null; }
    if (badPrice(entered)) return `Invalid price for ${label}.`;
    if (Math.abs(entered - catalogue) > 0.005) overrides.push({ item: label, catalogue, charged: entered, kind });
    return null;
  };

  const addOnPrice = (product, addOnName) => {
    const own = (product?.addOns || []).find(a => sameName(a.name, addOnName));
    if (own) return Number(own.price) || 0;
    const global = globalAddOns.find(a => sameName(a.name, addOnName));
    if (global) return Number(global.price) || 0;
    for (const g of groups) {
      const prefix = `${g.name}: `;
      if (addOnName.startsWith(prefix)) {
        const opt = (g.options || []).find(o => sameName(o.name, addOnName.slice(prefix.length)));
        if (opt) return Number(opt.price) || 0;
      }
    }
    return null;
  };

  for (const item of items) {
    const qKey = item.productId ? `id:${item.productId}` : `name:${item.name}`;
    if (quoted.has(qKey)) {
      const hit = quoted.get(qKey);
      // A quote prices the quantity that was asked for. Ordering 50 against a
      // quote for 1 used to charge the quoted unit price for all 50.
      if ((Number(item.quantity) || 0) > hit.quantity + 1e-9) {
        return { error: `${item.name}: the accepted quote covers ${hit.quantity}. Ask for a new quote to order more at that price.` };
      }
      item.price = hit.price;
      item.selectedAddOns = [];
      item._quoted = true;
      quoteIds.add(hit.quoteId);
      continue;
    }
    if (item.isCombo) {
      const combo = comboById.get(String(item.productId));
      if (!combo) {
        if (selfService) return { error: `The combo "${item.name}" is no longer available.` };
        // Not a catalogue combo: an open item, with no components to take
        // from stock (a typed-in component list is never trusted).
        item.isCombo = false;
        item.comboItems = [];
        if (badPrice(Number(item.price))) return { error: `Invalid price for ${item.name}.` };
        continue;
      }
      item.listPrice = Number(combo.price) || 0;
      // What is IN the combo comes from the combo record, never the request: a
      // P25 combo sent as "10x ribeye" printed on the ticket and took 10
      // ribeyes from stock with their cost.
      item.comboItems = (combo.items || []).map(c => ({
        productId: c.productId ? String(c.productId) : '', name: c.name || '', sizeName: c.sizeName || '', quantity: Number(c.quantity) || 1,
      }));
      const err = setPrice(item, item.name, Number(combo.price) || 0);
      if (err) return { error: err };
      continue;
    }
    const product = item.productId ? prodById.get(String(item.productId)) : prodByName.get(nameKeyOf(item.name));
    if (!product) {
      if (selfService) return { error: `"${item.name}" is not on the menu.` };
      // Staff open item - keeps its entered price, which must be a real amount.
      if (badPrice(Number(item.price))) return { error: `Invalid price for ${item.name}.` };
      continue;
    }
    if (selfService && (product.isArchived || product.isAvailable === false)) {
      return { error: `${product.name} is not available right now.` };
    }
    // A size is identified by sizeName, or by the "Name (Size)" label the POS builds.
    const sizeName = item.sizeName
      || (nameKeyOf(item.name).startsWith(`${nameKeyOf(product.name)} (`) && String(item.name).trim().endsWith(')') ? String(item.name).trim().slice(nameKeyOf(product.name).length + 2, -1) : '');
    const size = sizeName ? (product.sizes || []).find(s => sameName(s.name, sizeName)) : null;
    // The menu offers the base size as its own choice ("Regular", or the
    // product's baseSize) - that is the base price, not an extra size.
    const isBaseSize = sizeName && !size && (sameName(sizeName, (product.baseSize || 'Regular')) || sameName(sizeName, 'Regular'));
    if (sizeName && !size && !isBaseSize && selfService) return { error: `${product.name} does not come in ${sizeName}.` };
    const sale = saleUnitPrice(product, saleMap[String(product._id)]);
    // A tier's set price is this buyer's exact price for the product itself
    // (not a size, and not while it is on sale) - no percent comes off it.
    const tierUnit = !size && sale == null
      ? resolveTierUnitPrice(product, markupTiers, { buyerClientId: tierBuyerId, qty: Number(item.quantity) || 0 })
      : null;
    item.listPrice = size ? Number(size.price) || 0 : (Number(product.basePrice) || 0);
    if (tierUnit != null) {
      item._tierPriced = true;
      // A till that sent the plain list price has not negotiated anything -
      // the buyer's tier price applies. A different typed price still stands.
      if (Math.abs(Number(item.price) - (Number(product.basePrice) || 0)) < 0.005) item.price = tierUnit;
    }
    const lineErr = setPrice(item, item.name, size ? Number(size.price) || 0 : (sale != null ? sale : (tierUnit ?? (Number(product.basePrice) || 0))));
    if (lineErr) return { error: lineErr };

    if ((item.selectedAddOns || []).length) {
      for (const a of item.selectedAddOns) {
        const price = addOnPrice(product, a.name);
        if (price == null) {
          if (selfService) return { error: `The option "${a.name}" is not available for ${product.name}.` };
          // An add-on that is not in the catalogue is priced by whoever typed
          // it: a price override like any other. A negative one used to cut
          // the order total with no trace (112 became 12).
          const entered = Number(a.price);
          if (badPrice(entered)) return { error: `Invalid price for ${item.name} + ${a.name}.` };
          if (entered > 0) overrides.push({ item: `${item.name} + ${a.name}`, catalogue: null, charged: entered, kind: 'addon' });
          continue;
        }
        const addErr = setPrice(a, `${item.name} + ${a.name}`, price, 'addon');
        if (addErr) return { error: addErr };
      }
    }
  }
  return { quoteIds: [...quoteIds], overrides };
};

app.post('/api/orders', orderLimiter, verifyOrderAuth, async (req, res) => {
  // Declared outside the try block on purpose: the E11000 handler in catch{}
  // below needs it, and a try{}-scoped const is NOT visible inside its own
  // catch{} block (separate lexical scope) - referencing it there throws a
  // ReferenceError, which as an uncaught rejection in an async handler hangs
  // the request with no response instead of erroring cleanly.
  const idempotencyKey = req.headers['idempotency-key'];
  // The key was globally unique and treated as proof of ownership: anyone who
  // repeated another caller's key was handed that caller's whole order
  // (customer, address, totals). Replays now go only to the original sender.
  const idempotencyOwner = req.qrSession ? `q:${req.qrSession.sessionId}`
    : (req.user?.aud === 'client' || String(req.user?.role || '').toLowerCase() === 'client')
      ? `c:${req.user.clientId || req.user._id || ''}`
      : `u:${req.user?._id || ''}`;
  const replayDuplicate = async () => {
    const existingOrder = await Order.findOne({ idempotencyKey }).select('+idempotencyOwner');
    if (!existingOrder) return false;
    if (existingOrder.idempotencyOwner !== idempotencyOwner) {
      res.status(409).json({ success: false, error: 'This request key has already been used. Please try again.' });
      return true;
    }
    const order = existingOrder.toObject();
    delete order.idempotencyOwner;
    res.status(200).json({ success: true, order, message: "Duplicate prevented." });
    return true;
  };
  try {
    // 1. IDEMPOTENCY CHECK
    if (idempotencyKey && await replayDuplicate()) return undefined;

    let { items, discountPercent = 0, discountFlat = 0, table, customerName, sessionId, isComplimentary = false, employeeName = '', orderNotes = '', guestCount = 1, payments: paymentsInput, paymentMethod: bodyPaymentMethod, termsOfPayment, reserveOnly = false, location = '', reservedFor = null } = req.body;
    // Delivery fields (logistics/delivery orders). These were previously never
    // read here at all - the client has always sent deliveryFee on every POS
    // order, but it was silently dropped: never saved on the Order, never
    // folded into `total`. Every delivery order's recorded total therefore
    // undercounted by exactly the fee, which is why it never reconciled
    // against what was actually collected/quoted.
    // Bounded and rounded: Infinity or a 3-decimal fee used to reach the books.
    const deliveryFee = roundCentavo(Math.min(MONEY_MAX, Math.max(0, Number(req.body.deliveryFee) || 0)));
    const deliveryAddress = String(req.body.deliveryAddress || '').trim().slice(0, 300);
    const customerPhone = String(req.body.customerPhone || '').trim().slice(0, 40);
    const scheduledTime = String(req.body.scheduledTime || '').trim().slice(0, 40);
    const dispatchStatus = String(req.body.dispatchStatus || '').trim().slice(0, 40);

    // Canonicalize the buyer's name. It is printed on receipts, billing
    // statements and delivery receipts, and it is the key that repeat walk-ins
    // are matched on - so "acme trading corp" and "ACME Trading Corp" must not
    // become two different customers, nor go onto a printed DR in lower case.
    if (typeof customerName === 'string' && customerName.trim()) customerName = partyName(customerName);

    // Block QR-originated orders when kitchen has toggled off (staff POS unaffected)
    if (req.qrSession) {
      const qrSetting = await Settings.findOne({ key: 'isAcceptingQROrders' }).lean();
      const isOpen = qrSetting ? qrSetting.value !== false : true;
      if (!isOpen) return res.status(403).json({ success: false, error: 'Kitchen is currently closed. Please see staff at the counter.' });
    }

    // Client account ordering (logistics mode): extract pre-set payment method and identity
    const isClientOrder = req.user?.role === 'client';
    const clientPresetPayment = isClientOrder ? req.user.paymentMethod : null;
    const cashier = isClientOrder ? (req.user.username || req.user.name || 'Client') : (req.user?.name || 'System');

    // Admin POS on-behalf: an admin/staff can attach a client account to an
    // order they're placing in person (`clientAccountId` in the body). When set,
    // we resolve per-product per-client discount overrides as if that client
    // bought it themselves. Ignored when the caller IS already a client (the
    // JWT identity is canonical and can't be overridden client-side).
    let onBehalfClientId = '';
    let onBehalfSegments = [];
    let buyerRep = '';   // the client's assigned salesperson, if any
    if (!isClientOrder && req.body.clientAccountId) {
      try {
        const cli = await ClientAccount.findById(req.body.clientAccountId).lean();
        if (cli && cli.isActive) { onBehalfClientId = String(cli._id); onBehalfSegments = cli.segments || []; buyerRep = cli.assignedSalesperson || ''; }
      } catch { /* invalid id - ignore, fall back to default discount */ }
    }

    // A price tier picked at the till (Manual Order's tier picker). None - the
    // default - is SRP: list price, plus whatever tier the chosen client already
    // has. A picked tier prices THIS sale instead of the client's own tags, the
    // same way a client in that tier would be charged. It is a lower price than
    // SRP, so it needs pricing.tiers or orders.override, or a manager's PIN.
    let pickedTier = '';
    if (!isClientOrder && String(req.body.priceTier || '').trim()) {
      const wanted = String(req.body.priceTier).trim();
      const tier = await PriceTier.findOne(
        { businessType: BUSINESS_TYPE, ...tenantScope(req), isActive: true, name: { $regex: `^${escapeRegex(wanted)}$`, $options: 'i' } },
        { name: 1 },
      ).lean();
      if (!tier) return res.status(400).json({ success: false, error: `There is no active price tier called "${wanted}".` });
      const target = `tier:${tier.name}`;
      if (!hasPermission(req.user, 'pricing.tiers') && !overrideOk(req, target)) {
        return res.status(403).json({ success: false, needsApproval: 'orders.override', target, error: `Charging the ${tier.name} price tier needs a manager's approval.` });
      }
      pickedTier = tier.name;
      onBehalfSegments = [tier.name];
    }

    // SC/PWD is a property of the SALE, not of the business's VAT registration -
    // the cashier marks it per order and the POS already sends the flag. A non-VAT
    // business still labels the discount SC/PWD; it simply has no VAT to strip.
    let isVatExempt = req.body.isVatExempt === true;

    // Order-level discounts, SC/PWD and complimentary are the cashier's call,
    // never the buyer's. A QR diner or a client-portal account used to be able
    // to send discountPercent: 100 or isComplimentary: true and have it booked.
    // Their prices and product/client discounts are resolved server-side below;
    // anything order-level they send is dropped.
    const selfServiceOrder = isClientOrder || req.user?.aud === 'client' || !!req.qrSession;
    // A salesperson named at the till must be someone on the staff list - the
    // Commissions report pays by this name.
    if (!selfServiceOrder && req.body.salesperson) {
      const name = String(req.body.salesperson).trim().slice(0, 100);
      // Only the owner credits a sale to someone else; everyone else sells as themselves.
      if (String(req.user?.role || '').toLowerCase() !== 'superadmin' && name !== cashier) {
        return res.status(403).json({ success: false, error: 'Only the owner can choose the salesperson.' });
      }
      if (!(await User.exists({ name }))) return res.status(400).json({ success: false, error: `"${name}" is not on the staff list.` });
    }
    if (selfServiceOrder) {
      discountPercent = 0;
      discountFlat = 0;
      isComplimentary = false;
      isVatExempt = false;
    } else if (isComplimentary === true && !hasPermission(req.user, 'orders.comp')) {
      return res.status(403).json({ success: false, error: 'Forbidden: missing permission "orders.comp".' });
    }
    isComplimentary = isComplimentary === true;
    discountPercent = Math.min(100, Math.max(0, Number(discountPercent) || 0));
    discountFlat = Math.min(MONEY_MAX, Math.max(0, Number(discountFlat) || 0));
    // A manual discount or a comp: orders.override, or a manager's approval
    // for this new order (target 'new').
    let overrideBy = null;
    if (!selfServiceOrder && (isComplimentary || manualDiscount(discountPercent, discountFlat, isVatExempt))) {
      overrideBy = overrideOk(req, 'new');
      if (!overrideBy) return needsOverride(res, isComplimentary ? 'A complimentary order' : 'A manual discount');
    }

    // An order rung up while the tablet was offline is replayed when the WiFi
    // returns, and it belongs to the day it was TAKEN: replayed after midnight
    // it used to land on the next business day's report, EOD and shift. The
    // claimed time is honoured only for a staff replay (it carries the queue's
    // idempotency key), only within the last 72 hours, and never into a day
    // that has been closed (EOD locked or period closed) - those fall back to
    // now, exactly as before.
    let placedAt = null;
    const claimedAt = req.body.placedAt ? new Date(req.body.placedAt) : null;
    // The window is 72 hours only for someone who may backdate sales. For
    // everyone else it is 12 hours - long enough for a sale rung up offline
    // during a shift, not long enough to move a sale into an earlier day's
    // shift and cash count (any key at all used to buy three days).
    const replayWindowMs = (hasPermission(req.user, 'sales.backdate') ? 72 : 12) * 60 * 60 * 1000;
    if (claimedAt && !selfServiceOrder && idempotencyKey && !Number.isNaN(claimedAt.getTime())) {
      const age = Date.now() - claimedAt.getTime();
      if (age > 0 && age <= replayWindowMs) {
        const eod = await EODRecord.findOne({ dateString: businessDateStr(claimedAt) }).lean();
        const closed = eod?.status === 'LOCKED' || await periodLockFor(claimedAt);
        if (!closed) placedAt = claimedAt;
      }
    }
    // FIX 1: Safely default to Takeout if the table is null or empty
    if (!table) table = 'Takeout';

    // A counter-only product is not on the QR menu, and a QR order cannot carry
    // one either - a saved page or an edited request must not get around it.
    // Checked BEFORE the session is burned below, so a refused order leaves
    // the customer's session alive to fix their cart and send again.
    if (req.qrSession && Array.isArray(items)) {
      const ids = items.map(i => i?.productId).filter(id => mongoose.Types.ObjectId.isValid(id));
      const hidden = ids.length ? await Product.find({ _id: { $in: ids }, showOnQr: false }, { name: 1 }).lean() : [];
      if (hidden.length) {
        return res.status(400).json({ success: false, error: `${hidden.map(h => h.name).join(', ')} can only be ordered at the counter.` });
      }
    }

    // Kill QR session - already validated by verifyOrderAuth; burn it before processing to prevent replay
    if (req.qrSession) {
      req.qrSession.isActive = false;
      await req.qrSession.save();
    }

    if (!items || items.length === 0) {
      throw Object.assign(new Error("Cart is empty"), { status: 400 });
    }

    for (const item of items) {
      if (!item.quantity || item.quantity <= 0) {
        throw Object.assign(new Error(`Invalid quantity for item: ${item.name || item.productId}`), { status: 400 });
      }
      if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) > 100000) {
        throw Object.assign(new Error(`Invalid quantity for item: ${item.name || item.productId}`), { status: 400 });
      }
      // Logistics sells whole packs - the same rule the amend route applies.
      // 1.5 cartons would take 1.5 packs of stock that cannot physically leave.
      if (BUSINESS_TYPE === 'log' && !Number.isInteger(Number(item.quantity))) {
        throw Object.assign(new Error(`Whole units only for ${item.name || item.productId}.`), { status: 400 });
      }
      // A print name is the till's to set (see the Order schema) - never a
      // client's or a QR menu's.
      item.printName = (isClientOrder || req.qrSession) ? '' : String(item.printName || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      item.listPrice = null;   // set from the catalogue below, never taken from the request
      if (item.price === undefined || !(Number(item.price) >= 0)) {
        throw Object.assign(new Error(`Invalid price for item: ${item.name || item.productId}`), { status: 400 });
      }
    }

    // A client never orders more than there is. Checked here as well as on their
    // screen: theirs may be old, or hold a cart from yesterday.
    // Staff too (logistics) when selling below zero is set to Block: the till is cut to what is left.
    // Not an offline sale sent late - it already happened at the counter.
    if (isClientOrder || (BUSINESS_TYPE === 'log' && !req.body.placedAt && !reserveOnly && (await readNegativeStockMode(Settings)) === 'block')) {
      await oneAtATime(res);
      res.on('finish', () => { if (res.statusCode < 400) menuUpdatedSoon(); });   // the others' screens have less to offer
      const taken = await committedStock({ mongoose, scope: { businessType: BUSINESS_TYPE, ...tenantScope(req) }, unitsPerSale: baseUnitsPerSale });
      const over = await overStock(items.map(it => ({ ...it, productCode: '' })), {
        productOf: (id) => (mongoose.isValidObjectId(id) ? Product.findById(id).lean() : null),
        inventoryOf: (id) => (mongoose.isValidObjectId(id) ? Inventory.findById(id).lean() : null),
        linkedOf: (product, code) => resolveLinkedInventory(product, code), unitsPerSale: baseUnitsPerSale,
      }, taken);
      if (over.length) return res.status(409).json({ success: false, error: `Not enough stock. ${overStockMessage(over)}`, stockLimits: over });
    }

    // Re-price every line from the catalogue (see resolveCatalogPrices).
    const _tierBuyerId = isClientOrder ? String(req.user.clientId || req.user._id || '') : (onBehalfClientId || '');
    let _tierBuyerSegments = onBehalfSegments;
    if (isClientOrder && _tierBuyerId) {
      try { _tierBuyerSegments = (await ClientAccount.findById(_tierBuyerId, { segments: 1 }).lean())?.segments || []; }
      catch { _tierBuyerSegments = []; }
    }
    const priced = await resolveCatalogPrices(req, items, {
      selfService: isClientOrder || !!req.qrSession,
      // Staff ordering on a client's behalf get that client's accepted quotes too.
      buyerClientId: isClientOrder ? String(req.user.clientId || req.user._id || '') : (onBehalfClientId || ''),
      tierBuyerId: _tierBuyerId, tierBuyerSegments: _tierBuyerSegments,
    });
    if (priced.error) return res.status(400).json({ success: false, error: priced.error });
    if (priced.overrides?.length && !selfServiceOrder) {
      overrideBy = overrideBy || overrideOk(req, 'new');
      if (!overrideBy) return needsOverride(res, `Charging ${priced.overrides[0].item} at ${priced.overrides[0].charged} instead of the catalogue price`);
    }

    // Authoritative department stamping - look up each product's category and resolve to Kitchen/Bar.
    // Combos resolve from their component products: all-Bar → Bar, otherwise Kitchen.
    {
      const directIds = items.map(i => i.productId).filter(Boolean);
      const comboCompIds = items.filter(i => i.isCombo).flatMap(i => (i.comboItems || []).map(c => c.productId)).filter(Boolean);
      const allIds = [...new Set([...directIds, ...comboCompIds])];
      const [prods, cats] = await Promise.all([
        allIds.length ? Product.find({ _id: { $in: allIds } }, { _id: 1, category: 1, productCode: 1 }).lean() : [],
        Category.find({ businessType: BUSINESS_TYPE, ...tenantScope(req) }, { name: 1, department: 1 }).lean()
      ]);
      // The empty fallback matters only for a category document written
      // without the schema default - a hand-written migration, say. Normally
      // CategorySchema.department already resolves to Logistics on a log
      // deployment, so this is a belt-and-braces guard rather than the fix for
      // anything currently reachable.
      const catDeptMap = Object.fromEntries(cats.map(c => [c.name, c.department || '']));
      const prodCatMap = Object.fromEntries(prods.map(p => [p._id.toString(), p.category]));
      const prodCodeMap = Object.fromEntries(prods.map(p => [p._id.toString(), p.productCode]));
      const defaultDept = BUSINESS_TYPE === 'log' ? 'Logistics' : 'Kitchen';
      const deptOf = (pid) => { const cat = prodCatMap[pid]; return cat ? (catDeptMap[cat] || defaultDept) : null; };
      for (const item of items) {
        if (item.productId && prodCodeMap[item.productId]) {
          item.productCode = prodCodeMap[item.productId];
        }
        if (item.isCombo && (item.comboItems || []).length) {
          const depts = item.comboItems.map(c => deptOf(c.productId)).filter(Boolean);
          item.department = (depts.length > 0 && depts.every(d => d === 'Bar')) ? 'Bar' : defaultDept;
        } else {
          const d = deptOf(item.productId);
          item.department = d || (item.department || defaultDept);
        }
      }
    }

    const subtotal = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);

    let totalGross = 0;
    let totalDiscount = 0;
    let totalVat = 0;
    
    const flatDiscount = Math.max(0, parseFloat(discountFlat) || 0);
    let discountType = 'None';
    if (isComplimentary) discountType = 'Complimentary';
    else if (isVatExempt && discountPercent > 0) discountType = 'SC/PWD';
    else if (discountPercent > 0) discountType = 'Promo';
    else if (flatDiscount > 0) discountType = 'Promo';

    // Per-product (and optional per-client) discount lookup. Server-authoritative -
    // never trust a client-side discount field. If the buyer is a logged-in client
    // and the product has a matching clientDiscounts entry, that override wins.
    // Buyer identity for per-client discount resolution. Authenticated client
    // wins; otherwise we fall back to the admin-on-behalf clientAccountId.
    const _buyerClientId = isClientOrder
      ? String(req.user.clientId || req.user._id || '')
      : (onBehalfClientId || '');
    // Buyer's segment tags, for segmentDiscounts resolution. The on-behalf path
    // already loaded them above; an authenticated client's JWT only carries
    // identity fields (see client-portal.js login), not segments, so that path
    // needs its own lookup.
    let _buyerSegments = onBehalfSegments;
    if (isClientOrder && _buyerClientId) {
      try {
        const buyerAcct = await ClientAccount.findById(_buyerClientId, { segments: 1, assignedSalesperson: 1 }).lean();
        _buyerSegments = buyerAcct?.segments || [];
        buyerRep = buyerAcct?.assignedSalesperson || '';
      } catch { /* ignore - no segment discount applies */ }
    }
    const { linePercent, productIsExempt } = await buildLinePricing(req, items, { buyerClientId: _buyerClientId, buyerSegments: _buyerSegments });
    // A client marked not VATable: every line of their sale is VAT-exempt.
    let buyerVatExempt = false;
    if (_buyerClientId) {
      try { buyerVatExempt = (await ClientAccount.findById(_buyerClientId, { vatExempt: 1 }).lean())?.vatExempt === true; }
      catch { /* not a client id - follows the VAT in Settings */ }
    }

    // Per-item pass resolves only the PRODUCT-level discounts. Order-level
    // discount and VAT are settled afterwards in one place, because with
    // VAT-inclusive pricing the split depends on the final collected amount and
    // cannot be accumulated line by line without rounding drift.
    let totalProductDisc = 0;
    let baseAfterProductDisc = 0;
    let exemptAfterProductDisc = 0;
    const validatedItems = items.map(item => {
      item.hasDiscount = true;
      // Calculate Add-Ons Total
      const addOnTotal = (item.selectedAddOns || []).reduce((sum, a) => sum + Number(a.price || 0), 0);
      const itemBase = ((item.price || 0) + addOnTotal) * (item.quantity || 1);
      totalGross += itemBase;

      // Per-product discount applies to THIS line only - combine the resolved
      // client/segment/default rate with any qualifying bulk-quantity break
      // (universal, tier-wide, or client-specific), taking whichever is
      // higher (never stacked).
      // A quoted price, or a tier's set price, is the agreed number - no
      // discount comes off it.
      const prodPct = (item._quoted || item._tierPriced) ? 0 : linePercent(item);
      const prodDisc = +(itemBase * prodPct / 100).toFixed(2);
      item.productDiscountPercent = prodPct;
      totalProductDisc += prodDisc;
      baseAfterProductDisc += itemBase - prodDisc;   // base the order-level discount works on

      item.vatExempt = buyerVatExempt || productIsExempt(item);
      if (item.vatExempt) exemptAfterProductDisc += itemBase - prodDisc;
      return item;
    });

    const vatCfg = await loadVatConfig();
    // Prices are VAT-INCLUSIVE, so enabling VAT does not change what the customer
    // pays - it only splits the collected amount into net sales and output VAT.
    const vatResult = isComplimentary
      ? { total: 0, vatAmount: 0, vatableSales: 0, vatExemptSales: 0,
          discount: +baseAfterProductDisc.toFixed(2), rate: vatCfg.rate }
      : computeOrderVat({
          grossInclusive: baseAfterProductDisc,
          exemptGross: exemptAfterProductDisc,
          discountPercent,
          flatDiscount,
          vatEnabled: vatCfg.enabled,
          vatRate: vatCfg.rate,
          isVatExempt,
          scPwdOrder: vatCfg.scPwdOrder,
          vatInclusive: vatCfg.inclusive,
        });

    totalDiscount = +(totalProductDisc + vatResult.discount).toFixed(2);
    const vatRate = vatResult.rate;
    // A delivery charge is generally part of gross receipts and VATable, but
    // some businesses bill it as a pass-through of a courier's own fee. The
    // answer is a setting, stamped on the order so a later change of mind never
    // restates a receipt already issued.
    const feeVatRow = await Settings.findOne({ key: 'deliveryFeeVatable' }).lean();
    const feeIsVatable = vatCfg.enabled && (feeVatRow?.value === true || feeVatRow?.value === 'true');
    const feeVat = deliveryFeeVat({
      deliveryFeeVatable: feeIsVatable, vatRate, deliveryFee,
      isVatInclusive: vatCfg.inclusive,
    });
    totalVat = +(vatResult.vatAmount + feeVat).toFixed(2);
    // Delivery fee is a flat pass-through add-on, not part of the sale being
    // taxed/discounted - added after VAT/discount resolve, same as every
    // export/report that already shows it as its own line item below the
    // subtotal (see printBillingStatement etc. client-side).
    // Under exclusive pricing a VATable fee carries its VAT on top, the same
    // way the goods do; inclusive pricing already has it inside the fee.
    const finalTotal = +(vatResult.total + deliveryFee + (vatCfg.inclusive === false ? feeVat : 0)).toFixed(2);

    const currentYear = new Date().getFullYear();
    const orderNumber = await generateNextSequence(Order, `ORD-${currentYear}`, 'orderNumber', 'ORD');

    // Generate a billing number (monthly-reset: YYYY-MM-XXXX) for every order, both
    // business types.
    let billingNumber = '';
    {
      const now = new Date();
      const billingPrefix = `BIL-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const billingCounter = await Counter.findOneAndUpdate(
        { _id: billingPrefix },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' }
      );
      const billingLabel = await seriesPrefix(Settings, 'BIL');
      billingNumber = `${billingLabel}-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${billingCounter.seq.toString().padStart(4, '0')}`;
    }

    let serviceFields = {};
    if (BUSINESS_TYPE === 'fb') {
      const modeOn = (await Settings.findOne({ key: 'serviceModeEnabled' }).lean())?.value === true;
      if (modeOn) {
        const asked = String(req.body.serviceMode || '').toLowerCase();
        // Not said: a delivery or a "Takeout" counter sale is take-out, a
        // table is dine-in.
        const leaves = /take\s*-?\s*out|delivery|grab|panda|lalamove|pickup/i.test(String(table || ''));
        const mode = asked === 'dine-in' || asked === 'take-out' ? asked : (leaves ? 'take-out' : 'dine-in');
        serviceFields = { serviceMode: mode, useBarCups: mode === 'dine-in' };
      } else if (!selfServiceOrder && req.body.useBarCups === true) {
        serviceFields = { useBarCups: true };
      }
    }

    // Resolve payment method: client pre-set → body override → default Cash
    const resolvedPaymentMethod = paymentsInput?.length > 0
      ? (paymentsInput.length === 1 ? paymentsInput[0].method : 'Split')
      : (bodyPaymentMethod || clientPresetPayment || 'Cash');

    // ── PAYMENT REFERENCE (QR and Check) ───────────────────────────────────
    // Two tenders leave no usable trace on our side without a reference:
    //   QR    - settles into a wallet; the customer's confirmation number is
    //           the only thing tying that money to this order.
    //   Check - a piece of paper; the check number is how it is identified in
    //           the register, chased at the bank, and matched when it clears
    //           or bounces.
    // In both cases an order accepted without one can never be reconciled, so
    // it is refused here rather than left for someone to guess at later.
    const paymentReference = String(req.body.paymentReference || '').trim().slice(0, 60);
    const tender = String(resolvedPaymentMethod).trim().toUpperCase();
    if (tender === 'QR' && !paymentReference) {
      return res.status(400).json({
        success: false,
        error: 'A payment reference number is required for QR payments. Enter the confirmation number from your payment app.',
      });
    }
    let paymentCheckDate = null;
    if (tender === 'CHECK') {
      // A client ordering from the portal says only that they will pay by
      // check: the check itself is recorded (number, bank, date) by whoever
      // collects it, when the collection is entered. Staff entering a check
      // sale have it in hand, so they still give its number.
      const fromPortal = req.user?.role === 'client' || req.user?.aud === 'client';
      if (!paymentReference && !fromPortal) {
        return res.status(400).json({
          success: false,
          error: 'A check number is required when paying by check.',
        });
      }
      if (req.body.paymentCheckDate) {
        paymentCheckDate = new Date(req.body.paymentCheckDate);
        if (Number.isNaN(paymentCheckDate.getTime())) {
          return res.status(400).json({ success: false, error: 'Invalid check date.' });
        }
      }
    }

    // ── CREDIT LIMIT GATE ──────────────────────────────────────────────────
    // Only on-account (non-cash) buying consumes credit - a cash sale settles
    // immediately and can never grow the receivable. Checked here, after the
    // total is server-authoritative and before anything is written, so a
    // rejected order leaves no partial state behind.
    let creditOverride = null;   // set when an approver lets an over-limit sale through
    const creditClientId = _buyerClientId;
    if (creditClientId && resolvedPaymentMethod !== 'Cash' && !isComplimentary && finalTotal > 0) {
      const [modeRow, globalRow, client] = await Promise.all([
        Settings.findOne({ key: 'creditLimitMode' }).lean(),
        Settings.findOne({ key: 'globalCreditLimit' }).lean(),
        ClientAccount.findById(creditClientId).lean(),
      ]);
      const limit = resolveCreditLimit({
        mode: modeRow?.value,
        globalLimit: globalRow?.value,
        clientLimit: client?.creditLimit,
      });
      if (limit !== null) {
        // Outstanding = everything already sold to them on account and not yet
        // settled. Mirrors the A/R report's definition exactly.
        // Match BOTH identity fields: a portal order carries `clientId`, while an
        // order a cashier placed on the client's behalf carries `clientAccountId`.
        // Checking only one lets a client run up unlimited debt via the other route.
        //
        // Statuses: exposure is everything COMMITTED, not just what has already
        // become a book receivable. Orders sit at Pending/Preparing for a while,
        // and counting only 'Completed' would let a client place ten orders in a
        // row before any of them lands - trivially defeating the limit. Only
        // terminal non-debts (Cancelled/Voided/Refunded) and parked drafts are
        // excluded.
        const openRows = await Order.find({
          businessType: BUSINESS_TYPE,
          $or: [
            { clientAccountId: String(creditClientId) },
            { clientId: String(creditClientId) },
          ],
          status: { $nin: ['Cancelled', 'Voided', 'Refunded', 'Parked'] },
          isParked: { $ne: true },
          paymentMethod: AR_PAYMENT_METHOD_FILTER,
          isComplimentary: { $ne: true },
          arSettled: { $ne: true }, paidAtSale: { $ne: true },
        }, { total: 1, arPaidAmount: 1, refundedAmount: 1 }).lean();
        // Partial collections free up credit headroom immediately - a client who
        // has paid down half an invoice should not still be blocked for its full value.
        const outstanding = openRows.reduce((s, r) => s + arBalance(r), 0);
        const check = checkCreditAvailable({ limit, outstanding, orderTotal: finalTotal });
        if (!check.allowed) {
          const override = creditOverrideFor(req, creditClientId);
          if (!override) {
            return res.status(409).json({
              success: false,
              error: `Credit limit reached. Limit ₱${check.limit.toFixed(2)}, already owing ₱${check.outstanding.toFixed(2)}, available ₱${check.available.toFixed(2)}.`,
              creditLimit: check, needsCreditApproval: true, clientId: String(creditClientId),
            });
          }
          creditOverride = creditOverrideRecord(override, { limit: check.limit, outstanding: check.outstanding, orderTotal: finalTotal });
        }
      }
    }

    const newOrder = await Order.create({
      orderNumber, table, items: validatedItems,
      location: String(location || '').trim().slice(0, 100),
      subtotal: totalGross,
      vatRate: vatRate,
      vatAmount: totalVat,
      vatableSales: +(vatResult.vatableSales + (feeVat > 0 ? deliveryFee - (vatCfg.inclusive === false ? 0 : feeVat) : 0)).toFixed(2),
      vatExemptSales: vatResult.vatExemptSales,
      // Stamped so this receipt can always be re-derived, even after the setting changes.
      scPwdOrder: vatCfg.scPwdOrder,
      isVatInclusive: vatCfg.inclusive,
      deliveryFeeVatable: feeIsVatable && deliveryFee > 0,
      discountPercent: isComplimentary ? 0 : discountPercent,
      discount: totalDiscount,
      total: finalTotal,
      isVatExempt, discountType, customerName,
      isComplimentary, employeeName, cashier,
      // The approver is whoever actually authorised it, never a typed name.
      ...(isComplimentary && overrideBy && { complimentaryApprovedBy: overrideBy.approverName }),
      placedByClient: isClientOrder,
      ...(onBehalfClientId ? { clientAccountId: onBehalfClientId } : {}),
      ...(pickedTier ? { priceTier: pickedTier } : {}),
      // Reserve mode: items committed, no payment yet, status = Reserved.
      // Cashier later promotes Reserved → Pending (pay later) or Preparing (pay now)
      // via the existing PUT /api/orders/:id status transition.
      ...(reserveOnly && !isComplimentary ? { status: 'Reserved' } : {}),
      // Booked for a later day and time (a cake for Saturday, 3pm).
      ...(reserveOnly && !isComplimentary && reservedFor && !Number.isNaN(new Date(reservedFor).getTime()) ? { reservedFor: new Date(reservedFor) } : {}),
      transactionType: isComplimentary ? 'COMPLIMENTARY' : 'NORMAL',
      orderNotes: (orderNotes || '').trim().slice(0, 300),
      guestCount: Math.max(1, parseInt(guestCount) || 1),
      paymentMethod: resolvedPaymentMethod,
      deliveryFee,
      ...(deliveryAddress && { deliveryAddress }),
      ...(customerPhone && { customerPhone }),
      ...(scheduledTime && { scheduledTime }),
      ...(dispatchStatus && { dispatchStatus }),
      ...(termsOfPayment && { termsOfPayment }),
      ...(billingNumber && { billingNumber }),
      ...(isClientOrder && { clientId: req.user._id || req.user.clientId || '', clientUsername: req.user.username || '' }),
      ...(idempotencyKey && { idempotencyKey, idempotencyOwner }),
      // The QR diner's key to look this order up again (GET /api/orders/:id?key=).
      ...(req.qrSession && { viewKey: crypto.randomBytes(16).toString('hex') }),
      ...(placedAt && { createdAt: placedAt }),
      // Wholesale when the buyer is a wholesale account; staff may also say so.
      channel: (!selfServiceOrder && ['Retail', 'Wholesale'].includes(req.body.channel)) ? req.body.channel
        : ((_buyerSegments || []).some(s => /wholesale/i.test(String(s))) ? 'Wholesale' : 'Retail'),
      salesperson: String((!selfServiceOrder && req.body.salesperson) || buyerRep || (selfServiceOrder ? '' : cashier) || '').trim().slice(0, 100),
      ...(creditOverride && { creditOverride }),
      ...(paymentsInput?.length > 0 && { payments: paymentsInput }),
      // Dine-in in the bar's own cups (cafe). With "Dine-in / Take-out" on
      // (Menu Setup) every order says which it is - the customer on the QR
      // menu included - and dine-in means the shop's own cups. With it off it
      // stays the till's own switch, never a customer's.
      ...serviceFields,
      ...(paymentReference && { paymentReference }),
      ...(paymentCheckDate && { paymentCheckDate }),
    });

    // An accepted quote is used up by the order placed against it.
    if (priced.overrides?.length) {
      await logAudit(req, {
        action: 'priceOverride', entity: 'Order', entityId: newOrder._id,
        after: { orderNumber: newOrder.orderNumber, cashier, overrides: priced.overrides, approvedBy: overrideBy?.approverName || '' },
      });
    }
    if (priced.quoteIds?.length) {
      await mongoose.model('Quotation').updateMany(
        { _id: { $in: priced.quoteIds } },
        { $set: { orderId: newOrder._id, orderNumber: newOrder.orderNumber } },
      );
    }

    emitToOps('newOrder', newOrder);
    res.json({ success: true, order: newOrder });
  } catch (error) {
    // The findOne check above has a TOCTOU window - two truly concurrent
    // requests carrying the same Idempotency-Key can both pass it before
    // either create() finishes. idempotencyKey's unique index (see server.js)
    // turns the loser into an E11000 here instead of a duplicate order;
    // resolve it the same way the findOne check would have.
    if (error?.code === 11000 && error?.keyPattern?.idempotencyKey && idempotencyKey) {
      if (await replayDuplicate()) return undefined;
    }
    // A refusal about the ORDER (bad quantity, an item not on the menu, a
    // quotation already used) is the caller's to fix, so it goes back as a 400
    // with its reason. Only a genuine fault stays a 500.
    if (error?.status >= 400 && error.status < 500) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error("Order Creation Error:", error);
    captureError(req, error);
    res.status(500).json({ success: false, error: 'Order failed' });
  }
});

// --- COMPLIMENTARY: APPLY ---
app.put('/api/orders/:id/complimentary', verifyToken, requireStaff, permit('orders.comp'), async (req, res) => {
  try {
    const { reasonType, reasonNote, forEmployee } = req.body;
    if (!reasonType) return res.status(400).json({ success: false, error: 'reasonType is required' });

    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (order.status === 'Completed') return res.status(400).json({ success: false, error: 'Completed orders cannot be marked complimentary' });
    if (['Voided', 'Refunded', 'Cancelled'].includes(order.status)) return res.status(409).json({ success: false, error: `This order is ${order.status.toLowerCase()}.` });

    // The approver is proved, not typed: orders.override, or a manager's PIN
    // approval for this order. `approvedBy` from the body is no longer trusted.
    const approver = overrideOk(req, order._id);
    if (!approver) return needsOverride(res, 'A complimentary order');

    // Numbered from the atomic counter: a count of comp orders repeated a
    // number whenever two were made at once or one was reversed.
    const refNum = await mkSeqRef('COMP');

    order.isComplimentary = true;
    order.transactionType = 'COMPLIMENTARY';
    order.complimentaryReasonType = reasonType;
    order.complimentaryReasonNote = reasonNote || '';
    order.complimentaryApprovedBy = approver.approverName || 'Manager';
    order.complimentaryApprovedAt = new Date();
    order.complimentaryAmount = order.subtotal;
    order.complimentaryReferenceNumber = refNum;
    order.employeeName = forEmployee || '';
    order.discountPercent = 0;
    order.discount = order.subtotal;
    order.total = 0;
    order.discountType = 'Complimentary';
    order.paymentMethod = 'Complimentary';

    await order.save();
    await logAudit(req, { action: 'complimentary', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, amount: order.complimentaryAmount, approvedBy: order.complimentaryApprovedBy, reference: refNum } });
    emitToOps('orderUpdated', order.toObject());
    res.json({ success: true, order });
  } catch (err) {
    console.error(err);
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// --- COMPLIMENTARY: REMOVE ---
app.delete('/api/orders/:id/complimentary', verifyToken, requireStaff, permit('orders.comp'), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (order.status === 'Completed') return res.status(400).json({ success: false, error: 'Cannot reverse a completed complimentary order; void it instead' });

    order.isComplimentary = false;
    order.transactionType = 'NORMAL';
    order.complimentaryReasonType = null;
    order.complimentaryReasonNote = '';
    order.complimentaryApprovedBy = '';
    order.complimentaryApprovedAt = null;
    order.complimentaryAmount = 0;
    order.complimentaryReferenceNumber = '';
    order.employeeName = '';
    order.discountPercent = 0;
    order.discount = 0;
    order.total = order.subtotal;
    order.paymentMethod = 'Cash';

    await order.save();
    emitToOps('orderUpdated', order.toObject());
    res.json({ success: true, order });
  } catch (err) {
    console.error(err);
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Recompute an order's money fields from its lines, using the VAT rate, SC/PWD
// basis and order discount stamped on the order itself. Shared by the status
// route and order amendment.
const recomputeOrderTotals = (order) => {
  // --- BULLETPROOF MATH RECALCULATION ---
  let totalGross = 0;
  let lineDiscTotal = 0;
  let baseAfterLineDisc = 0;
  let discountableBase = 0;
  let exemptBase = 0;

  order.items.forEach(item => {
    const price = item.price || 0;
    const qty = item.quantity || 1;
    const addOnTotal = (item.selectedAddOns || []).reduce((sum, a) => sum + Number(a.price || 0), 0);
    const itemBase = (price + addOnTotal) * qty;

    totalGross += itemBase;
    const getsDiscount = item.hasDiscount !== false;
    // Effective per-line discount: MAX of the server-resolved per-product /
    // per-client discount (productDiscountPercent, set at order create) and
    // the cashier per-item override (discountPercent). The MAX guarantees a
    // status change can never silently strip a buyer's negotiated rate.
    const prodPct = Number(item.productDiscountPercent || 0);
    const cashierPct = Number(item.discountPercent || 0);
    const linePct = Math.max(prodPct, cashierPct);
    const lineDisc = +(itemBase * linePct / 100).toFixed(2);

    lineDiscTotal += lineDisc;
    baseAfterLineDisc += itemBase - lineDisc;
    if (item.vatExempt === true) exemptBase += itemBase - lineDisc;
    // A line already carrying its own discount, or one the cashier excluded,
    // is not eligible for the order-wide percentage on top.
    if (linePct === 0 && getsDiscount) discountableBase += itemBase;
  });

  // Rate and SC/PWD basis come from the ORDER, not from current settings -
  // editing a historical order must not re-price it under a rule that was
  // adopted afterwards.
  const editVat = order.isComplimentary
    ? { total: 0, vatAmount: 0, vatableSales: 0, vatExemptSales: 0,
        discount: +baseAfterLineDisc.toFixed(2), rate: Number(order.vatRate || 0) }
    : computeOrderVat({
        grossInclusive: baseAfterLineDisc,
        discountableGross: discountableBase,
        exemptGross: exemptBase,
        discountPercent: Number(order.discountPercent || 0),
        vatEnabled: Number(order.vatRate || 0) > 0,
        vatRate: Number(order.vatRate || 0),
        isVatExempt: !!order.isVatExempt,
        scPwdOrder: order.scPwdOrder === 'discount-first' ? 'discount-first' : 'vat-first',
        vatInclusive: order.isVatInclusive !== false,
      });

  order.subtotal = Number(totalGross.toFixed(2));
  order.discount = Number((lineDiscTotal + editVat.discount).toFixed(2));
  const feeVat = deliveryFeeVat(order);
  order.vatAmount = Number((editVat.vatAmount + feeVat).toFixed(2));
  order.vatableSales = Number((editVat.vatableSales + (feeVat > 0 ? (Number(order.deliveryFee) || 0) - (order.isVatInclusive === false ? 0 : feeVat) : 0)).toFixed(2));
  order.vatExemptSales = Number(editVat.vatExemptSales.toFixed(2));
  // The delivery fee sits outside VAT and discounts (see order creation) and
  // must survive every recalculation - it used to be dropped here, so a
  // delivery order lost its fee the moment its status changed.
  order.total = Number((editVat.total + (Number(order.deliveryFee) || 0)
    + (order.isVatInclusive === false ? feeVat : 0)).toFixed(2));
};

// --- AMEND: correct an order's lines before it is completed ---
// The professional line between "edit" and "refund": until an order is
// Completed nothing has posted - no stock left, no revenue, no receivable - so
// changing what was ordered is a correction to a sales order, not a change to
// the books. It is done in place, with a required reason and a kept history.
// Once Completed, the order is an invoice and only refunds may change it.
//
// Body: { changes: [{ index, quantity }], adds: [{ productId, quantity }], reason }.
// quantity 0 removes a line. An added product already on the order (same
// product, no add-ons) just raises that line's quantity. Changed and added
// lines are priced by the same rules as order creation, so cutting below a
// bulk break loses that break. Products that need a size or option picked
// (required modifier groups) cannot be added here - that is a new order.
const AMEND_BLOCKED = ['Completed', 'Cancelled', 'Voided', 'Refunded', 'Partially Fulfilled'];
app.post('/api/orders/:id/amend', verifyToken, requireStaff, requirePermission('orders.manage'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Order not found.' });
    const order = await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });

    if (order.status === 'Completed') return res.status(409).json({ success: false, error: 'Completed orders cannot be amended. Use a refund for returned or excess items.' });
    if (AMEND_BLOCKED.includes(order.status)) return res.status(409).json({ success: false, error: `A ${String(order.status).toLowerCase()} order cannot be amended.` });
    if (order.isParked) return res.status(409).json({ success: false, error: 'Resume the parked order and change it in the cart.' });
    if ((order.items || []).some(i => (i.fulfilledQty || 0) > 0) || (order.depositRemaining || 0) > 0) {
      return res.status(409).json({ success: false, error: 'Part of this order was already fulfilled. Use Drop Remaining for the undelivered units.' });
    }
    if ((order.payments || []).length > 0) return res.status(409).json({ success: false, error: 'This order already has split payments recorded. Cancel it and place a corrected order.' });
    return await amendOrderCore(req, res, order);
  } catch (err) {
    console.error('POST /api/orders/:id/amend failed', err);
    captureError(req, err);
    res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
  }
});

// The amendment itself, shared by staff (above) and a client changing their
// own reserved order from the portal (client-portal.js). For a client:
// prices are never set by hand, no credit override, and every line is checked
// against free stock.
async function amendOrderCore(req, res, order, { byClient = false } = {}) {
  {
    const reason = byClient ? 'Changed by the client' : String(req.body?.reason || '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ success: false, error: 'A reason is required to amend an order.' });
    if (byClient) for (const ch of (Array.isArray(req.body?.changes) ? req.body.changes : [])) { if (ch) { delete ch.price; delete ch.discountPercent; } }

    const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
    const wholeUnits = BUSINESS_TYPE === 'log';
    const wanted = new Map();
    // A line's price changed by hand: { price } (the new unit price) or
    // { discountPercent } (off the line's price). A price override, under the
    // till's rule - orders.override, or a manager's approval for this order.
    const repriced = new Map();
    const renamed = new Map();
    for (const ch of changes) {
      const idx = Number(ch?.index);
      if (!Number.isInteger(idx) || !order.items[idx]) return res.status(400).json({ success: false, error: 'One of the changed lines does not exist on this order.' });
      const it0 = order.items[idx];
      // The name a line prints as on the bill / DR - the till's to set, never a client's.
      if (!byClient && ch?.printName !== undefined && ch.printName !== null) {
        const pn = String(ch.printName).replace(/\s+/g, ' ').trim().slice(0, 120);
        if (pn !== (it0.printName || '')) renamed.set(idx, pn);
      }
      if (ch?.price !== undefined && ch.price !== null && ch.price !== '') {
        const v = Math.round(Number(ch.price) * 100) / 100;
        if (!Number.isFinite(v) || v < 0) return res.status(400).json({ success: false, error: `Invalid price for ${it0.name}.` });
        const nowUnit = Number(it0.price) * (1 - Math.max(Number(it0.productDiscountPercent) || 0, Number(it0.discountPercent) || 0) / 100);
        if (Math.abs(v - nowUnit) > 0.004) repriced.set(idx, { price: v });
      } else if (ch?.discountPercent !== undefined && ch.discountPercent !== null && ch.discountPercent !== '') {
        const pct = Number(ch.discountPercent);
        if (!Number.isFinite(pct) || pct < 0 || pct > 100) return res.status(400).json({ success: false, error: `Invalid discount for ${it0.name}.` });
        if (Math.abs(pct - (Number(it0.discountPercent) || 0)) > 0.0001) repriced.set(idx, { discountPercent: pct });
      }
      if (ch?.quantity === undefined) continue;
      const qty = Number(ch?.quantity);
      if (!Number.isFinite(qty) || qty < 0 || (wholeUnits && !Number.isInteger(qty))) {
        return res.status(400).json({ success: false, error: `Invalid quantity for ${order.items[idx].name}.` });
      }
      if (qty !== Number(order.items[idx].quantity)) wanted.set(idx, qty);
    }

    // New products. Priced from the product record, never from the request.
    const adds = Array.isArray(req.body?.adds) ? req.body.adds : [];
    const newLines = [];
    if (adds.length) {
      const ids = adds.map(a => String(a?.productId || ''));
      if (ids.some(id => !mongoose.Types.ObjectId.isValid(id))) return res.status(400).json({ success: false, error: 'One of the added products does not exist.' });
      const [prods, cats] = await Promise.all([
        Product.find({ _id: { $in: ids } }, { name: 1, basePrice: 1, category: 1, productCode: 1, isAvailable: 1, isArchived: 1, modifierGroups: 1 }).lean(),
        Category.find({ businessType: BUSINESS_TYPE, ...tenantScope(req) }, { name: 1, department: 1 }).lean(),
      ]);
      const byId = new Map(prods.map(p => [String(p._id), p]));
      const deptOf = new Map(cats.map(c => [c.name, c.department]));
      const defaultDept = BUSINESS_TYPE === 'log' ? 'Logistics' : 'Kitchen';
      for (const a of adds) {
        const p = byId.get(String(a.productId));
        const qty = Number(a?.quantity);
        if (!p || p.isArchived) return res.status(400).json({ success: false, error: 'One of the added products does not exist.' });
        if (p.isAvailable === false) return res.status(400).json({ success: false, error: `${p.name} is not available.` });
        if ((p.modifierGroups || []).length) return res.status(400).json({ success: false, error: `${p.name} needs options picked - add it as a new order.` });
        if (!Number.isFinite(qty) || qty <= 0 || (wholeUnits && !Number.isInteger(qty))) return res.status(400).json({ success: false, error: `Invalid quantity for ${p.name}.` });
        const same = order.items.findIndex(it => String(it.productId) === String(p._id) && !it.isCombo && !(it.selectedAddOns || []).length);
        if (same >= 0) {
          wanted.set(same, (wanted.has(same) ? wanted.get(same) : Number(order.items[same].quantity)) + qty);
        } else {
          newLines.push({
            productId: String(p._id), productCode: p.productCode, name: p.name, price: Number(p.basePrice) || 0, listPrice: Number(p.basePrice) || 0,
            quantity: qty, department: deptOf.get(p.category) || defaultDept, itemStatus: 'Received',
          });
        }
      }
    }

    if (wanted.size === 0 && newLines.length === 0 && repriced.size === 0 && renamed.size === 0) return res.status(400).json({ success: false, error: 'Nothing was changed.' });
    // A print name changes nothing else - no price, stock or total.
    for (const [i, pn] of renamed) order.items[i].printName = pn;
    if (wanted.size === 0 && newLines.length === 0 && repriced.size === 0) {
      const by = req.user?.name || '';
      order.revision = (order.revision || 0) + 1;
      order.amendments.push({ revision: order.revision, by, reason, totalBefore: order.total, totalAfter: order.total,
        changes: [...renamed].map(([i, pn]) => ({ name: order.items[i].name, from: order.items[i].quantity, to: order.items[i].quantity, printName: pn })), at: new Date() });
      order.markModified('items');
      await order.save();
      emitToOps('orderUpdated', order);
      return res.json({ success: true, order });
    }
    let priceApprovedBy = null;
    if (repriced.size) {
      priceApprovedBy = overrideOk(req, order._id);
      if (!priceApprovedBy) {
        const first = order.items[[...repriced.keys()][0]];
        return res.status(403).json({ success: false, needsApproval: 'orders.override', target: String(order._id), error: `Changing the price of ${first.name} needs a manager's approval.` });
      }
    }
    const kept = order.items.filter((it, i) => (wanted.has(i) ? wanted.get(i) : it.quantity) > 0);
    if (kept.length === 0 && newLines.length === 0) return res.status(400).json({ success: false, error: 'An order needs at least one line. Cancel the order instead.' });

    // Re-price only the changed lines, as the original buyer.
    const buyerClientId = String(order.clientId || order.clientAccountId || '');
    let buyerSegments = [];
    if (buyerClientId && mongoose.Types.ObjectId.isValid(buyerClientId)) {
      const acct = await ClientAccount.findById(buyerClientId, { segments: 1 }).lean();
      buyerSegments = acct?.segments || [];
    }
    const changedLines = [...wanted.keys()].map(i => ({ productId: order.items[i].productId, name: order.items[i].name, quantity: wanted.get(i) }));
    const { linePercent, productIsExempt, tierUnitPrice, listPriceOf } = await buildLinePricing(req, [...changedLines, ...newLines], { buyerClientId, buyerSegments });

    const totalBefore = Number(order.total) || 0;
    const changeLog = [];
    for (const [i, qty] of wanted) {
      const it = order.items[i];
      changeLog.push({ name: it.name, from: Number(it.quantity), to: qty });
      it.quantity = qty;
      if (qty > 0 && !it.isCombo) {
        // A line at the product's own price follows the buyer's tier price
        // exactly; anything else (a size, a sale, a negotiated price) keeps
        // its price and is re-discounted as before.
        const line = { productId: it.productId, name: it.name, quantity: qty };
        const tu = tierUnitPrice(line);
        const list = listPriceOf(line);
        const atOwnPrice = list != null && (Math.abs(Number(it.price) - list) < 0.005 || (tu != null && Math.abs(Number(it.price) - tu) < 0.005));
        if (tu != null && atOwnPrice) { it.price = tu; it.productDiscountPercent = 0; }
        else it.productDiscountPercent = linePercent(line);
      }
    }
    // Prices set by hand, after any re-pricing for quantity, so they stand.
    for (const [i, pr] of repriced) {
      const it = order.items[i];
      if (!it || (wanted.has(i) && wanted.get(i) === 0)) continue;
      const before = Math.round(Number(it.price) * (1 - Math.max(Number(it.productDiscountPercent) || 0, Number(it.discountPercent) || 0) / 100) * 100) / 100;
      if (pr.price !== undefined) {
        // The typed price is what the line is now charged: no percent on top.
        it.price = pr.price; it.productDiscountPercent = 0; it.discountPercent = 0;
      } else {
        it.discountPercent = pr.discountPercent;
      }
      const after = Math.round(Number(it.price) * (1 - Math.max(Number(it.productDiscountPercent) || 0, Number(it.discountPercent) || 0) / 100) * 100) / 100;
      changeLog.push({ name: `${it.name} (price)`, from: before, to: after });
    }
    for (const line of newLines) {
      changeLog.push({ name: line.name, from: 0, to: line.quantity });
      const tu = tierUnitPrice(line);
      order.items.push(tu != null
        ? { ...line, price: tu, productDiscountPercent: 0, vatExempt: productIsExempt(line) }
        : { ...line, productDiscountPercent: linePercent(line), vatExempt: productIsExempt(line) });
    }
    order.items = order.items.filter(it => it.quantity > 0);
    order.markModified('items');
    recomputeOrderTotals(order);

    const math = validateOrderMath(order);
    if (!math.valid) return res.status(400).json({ success: false, error: `SYSTEM AUDIT REJECTED: ${math.error}` });

    // A client's change must fit the stock that is free now.
    if (byClient) {
      await oneAtATime(res);
      const taken = await committedStock({ mongoose, scope: { businessType: BUSINESS_TYPE, ...tenantScope(req) }, unitsPerSale: baseUnitsPerSale, excludeId: order._id });
      const over = await overStock(order.items.map(it => (it.toObject ? it.toObject() : it)), {
        productOf: (id) => (mongoose.isValidObjectId(id) ? Product.findById(id).lean() : null),
        inventoryOf: (id) => (mongoose.isValidObjectId(id) ? Inventory.findById(id).lean() : null),
        linkedOf: (product, code) => resolveLinkedInventory(product, code), unitsPerSale: baseUnitsPerSale,
      }, taken);
      if (over.length) return res.status(409).json({ success: false, error: `Not enough stock. ${overStockMessage(over)} Lower the quantity or contact us.`, stockLimits: over });
      const need = new Map(); // invId -> { inv, qty }
      for (const it of order.items) {
        if (!it.productId || !mongoose.Types.ObjectId.isValid(String(it.productId))) continue;
        const product = await Product.findById(it.productId).lean();
        if (!product) continue;
        const inv = await resolveLinkedInventory(product, it.productCode);
        if (!inv) continue;
        const k = String(inv._id);
        const cur = need.get(k) || { inv, qty: 0, name: it.name };
        cur.qty += Number(it.quantity) * baseUnitsPerSale(product, inv);
        need.set(k, cur);
      }
      for (const { inv, qty, name } of need.values()) {
        const free = (Number(inv.stockQty) || 0) - (Number(inv.reservedQty) || 0);
        if (qty > free + 1e-6) return res.status(409).json({ success: false, error: `Not enough stock for ${name}. Lower the quantity or contact us.` });
      }
    }

    // Growing an on-account order spends more credit - the same gate as creation.
    const totalAfter = Number(order.total) || 0;
    if (totalAfter > totalBefore + 0.005 && buyerClientId && order.paymentMethod !== 'Cash' && !order.isComplimentary) {
      const refusal = await creditRefusal({ buyerClientId, excludeId: order._id, orderTotal: totalAfter });
      if (refusal) {
        const override = byClient ? null : creditOverrideFor(req, buyerClientId);
        if (!override) return res.status(409).json({ success: false, error: refusal, needsCreditApproval: true, clientId: buyerClientId });
        order.creditOverride = creditOverrideRecord(override, { orderTotal: totalAfter });
      }
    }

    // Cash already tendered at Preparing: the change due follows the new total.
    if (order.amountTendered) order.changeDue = Number(Math.max(0, order.amountTendered - totalAfter).toFixed(2));

    order.revision = (order.revision || 0) + 1;
    const by = byClient ? (req.user?.name || order.customerName || 'Client') : (req.user?.name || '');
    order.amendments.push({ revision: order.revision, by, reason, totalBefore, totalAfter, changes: changeLog,
      ...(priceApprovedBy ? { priceApprovedBy: priceApprovedBy.approverName || '' } : {}) });
    if (byClient) { order.editedByClientAt = new Date(); order.editedByClientName = by; }
    await order.save();

    await logAudit(req, {
      action: byClient ? 'client_edit' : 'amend', entity: 'Order', entityId: order._id,
      before: { orderNumber: order.orderNumber, total: totalBefore },
      after: { orderNumber: order.orderNumber, revision: order.revision, reason, by, totalBefore, totalAfter, changes: changeLog },
    });
    emitToOps('orderUpdated', order.toObject());
    if (byClient) {
      emitToMgr('mgrAlert', { kind: 'clientEdited', ref: order.orderNumber,
        message: `${by} changed reserved order ${order.orderNumber}: ${changeLog.map(c => `${c.name} ${c.from}→${c.to}`).join(', ')}. Total ₱${totalAfter.toFixed(2)}.` });
      emitToMgr('erpUpdated');
    }
    return res.json({
      success: true, order,
      ...(order.amountTendered && order.amountTendered < totalAfter ? { shortBy: Number((totalAfter - order.amountTendered).toFixed(2)) } : {}),
    });
  }
}
ctx.amendOrderCore = amendOrderCore;

// Would this order put its client over their credit limit? -> an error message,
// or null when it fits (or the client has no limit). Exposure is every other
// committed, non-cash, unsettled order of theirs - the A/R report's definition,
// the same one order creation uses.
// An over-limit sale on account needs an approver: either a manager's PIN
// approval for this client (POST /api/users/authorize, permission
// credit.approve, target = the client id - good for two minutes, for the
// person who asked), or the seller's own explicit override when they hold
// credit.approve. Returns { approvedBy } or null.
function creditOverrideFor(req, clientId) {
  if (req.user?.aud === 'client' || String(req.user?.role || '').toLowerCase() === 'client') return null;
  const token = req.body?.creditApproval;
  const ok = token ? checkApproval(token, { permission: 'credit.approve', requestedBy: req.user?._id, target: String(clientId) }) : null;
  if (ok) return { approvedBy: ok.approverName };
  if (req.body?.creditOverride === true && hasPermission(req.user, 'credit.approve')) return { approvedBy: req.user?.name || '' };
  return null;
}
const creditOverrideRecord = (who, numbers = {}) => ({
  approvedBy: who.approvedBy, approvedAt: new Date(),
  limit: numbers.limit ?? null, outstanding: numbers.outstanding ?? null, orderTotal: numbers.orderTotal ?? null,
});

// Where a refund comes back out of. A sale paid one way is credited to the
// account it was debited to, as always. A SPLIT sale was partly cash and
// partly a receivable: the refund first takes down what is still owed, and
// only the rest is money handed back from the drawer - crediting the whole
// refund to the receivable would leave the client "owed" cash that the books
// still showed in the till. Call BEFORE adding this refund to refundedAmount.
async function refundCreditLines(order, amt, session) {
  // A backdated sale: back out of the accounts its own entry put the money in.
  const landed = await saleMoney(JournalEntry, order, session);
  if (landed.length) return refundFrom(landed, order, amt).map(a => ({ accountCode: a.code, accountName: a.name, debit: 0, credit: a.amount }));
  const one = debitAccountFor(order.paymentMethod);
  if (!((order.payments || []).length >= 2)) return [{ accountCode: one.code, accountName: one.name, debit: 0, credit: amt }];
  const r2 = (n) => roundMoney(n);
  const owed = Math.max(0, r2((order.total || 0) - (order.arPaidAmount || 0) - (order.refundedAmount || 0)));
  const fromReceivable = Math.min(r2(amt), owed);
  const fromCash = r2(amt - fromReceivable);
  const lines = [];
  if (fromReceivable > 0) lines.push({ accountCode: '120000', accountName: 'Accounts Receivable', debit: 0, credit: fromReceivable });
  if (fromCash > 0) lines.push({ accountCode: '111000', accountName: 'Cash on Hand', debit: 0, credit: fromCash });
  return lines;
}

async function creditRefusal({ buyerClientId, excludeId, orderTotal }) {
  if (!buyerClientId) return null;
  const [modeRow, globalRow, client] = await Promise.all([
    Settings.findOne({ key: 'creditLimitMode' }).lean(),
    Settings.findOne({ key: 'globalCreditLimit' }).lean(),
    mongoose.Types.ObjectId.isValid(buyerClientId) ? ClientAccount.findById(buyerClientId).lean() : null,
  ]);
  const limit = resolveCreditLimit({ mode: modeRow?.value, globalLimit: globalRow?.value, clientLimit: client?.creditLimit });
  if (limit === null) return null;
  const openRows = await Order.find({
    businessType: BUSINESS_TYPE, _id: { $ne: excludeId },
    $or: [{ clientAccountId: buyerClientId }, { clientId: buyerClientId }],
    status: { $nin: ['Cancelled', 'Voided', 'Refunded', 'Parked'] },
    isParked: { $ne: true }, paymentMethod: { $ne: 'Cash' }, isComplimentary: { $ne: true }, arSettled: { $ne: true }, paidAtSale: { $ne: true },
  }, { total: 1, arPaidAmount: 1, refundedAmount: 1 }).lean();
  const outstanding = openRows.reduce((sum, r) => sum + arBalance(r), 0);
  const credit = checkCreditAvailable({ limit, outstanding, orderTotal });
  if (credit.allowed) return null;
  return `Credit limit reached. Limit ₱${credit.limit.toFixed(2)}, other orders owing ₱${credit.outstanding.toFixed(2)}, this order would be ₱${Number(orderTotal).toFixed(2)}.`;
}

app.put('/api/orders/:id', verifyToken, requireStaff, permitAny('pos.use', 'orders.manage'), async (req, res) => {
  await runWithStatsRetry(completeOrderOnce, req, res);
});

// Retry wrapper (mirrors the void engine's own retry, below): the ERP block in
// here writes TenantStats/ProductStats - a singleton counter doc every
// concurrent completion touches - inside the same transaction as the stock
// decrement + journal entry. Two completions landing at the same instant can
// collide on that doc with a WriteConflict; retrying the whole transaction is
// the correct fix, the same trade void/refund already make elsewhere in this
// file. Validation paths `return res.status(...)`, a truthy Response object -
// only the explicit `true` retry signal from the catch block counts.
// Give back stock a sale took, exactly as recorded on the order
// (lib/stockMoves.js). Each item gets its quantity back at the cost it left
// at, and its average cost is re-blended in the same atomic update, so the
// stock value keeps agreeing with the Inventory account the journal credits.
// Returns the value given back (what the COGS reversal should be).
// asBatch: record the returned goods as their own expiry batch even on an
// item that tracks none - what a partial refund and an exchange always did.
// A sale that left items below zero (warn mode, lib/negativeStock.js): tell
// the managers' screens, and keep it in the audit log. After the commit, so a
// sale that rolled back raises nothing.
const alertBelowZero = (req, order, items = order?.belowZeroItems) => {
  const list = (items || []).map(x => ({ invId: x.invId, itemName: x.itemName, balanceAfter: x.balanceAfter }));
  if (!list.length) return;
  emitToMgr('stockBelowZero', { orderId: String(order._id), orderNumber: order.orderNumber, items: list });
  logAudit(req, { action: 'sold_below_zero', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, items: list } })
    .catch((err) => captureError(req, err));
};

const restoreStockMoves = async (moves, { session, reference, remarks, asBatch = false }) => {
  let value = 0;
  const cards = [];
  for (const m of moves) {
    const restored = await Inventory.findOneAndUpdate(
      { _id: m.invId },
      [{ $set: {
        unitCost: { $cond: [
          { $gt: [{ $add: [{ $max: ['$stockQty', 0] }, m.qty] }, 0] },
          { $divide: [
            { $add: [{ $multiply: [{ $max: ['$stockQty', 0] }, { $ifNull: ['$unitCost', 0] }] }, m.qty * m.unitCost] },
            { $add: [{ $max: ['$stockQty', 0] }, m.qty] },
          ] },
          m.unitCost,
        ] },
        stockQty: { $round: [{ $add: ['$stockQty', m.qty] }, 6] },
      } }],
      { session, returnDocument: 'after', updatePipeline: true },
    );
    if (!restored) continue;   // the item was deleted since; nothing to put back
    if (asBatch || (restored.expiryBatches || []).length > 0) {
      restored.expiryBatches = addBatch(restored.expiryBatches || [], { qty: m.qty, receivedAt: new Date(), reference, unitCost: m.unitCost });
      restored.expiryDate = soonestExpiry(restored.expiryBatches);
      await restored.save({ session });
    }
    value += m.qty * m.unitCost;
    cards.push({
      inventoryId: restored._id, itemName: restored.itemName, type: 'Adjustment',
      reference, qtyChange: m.qty, balanceAfter: restored.stockQty, unitCost: m.unitCost, remarks,
    });
  }
  if (cards.length) await StockCard.insertMany(cards, { session });
  return +value.toFixed(2);
};

// An exchange folds its swap into the order total (total += new - returned)
// and also logs the return in refundHistory. A partial refund leaves the total
// alone and adds to refundedAmount. Mixing the two used to count an exchange's
// return twice: a replacement could never be refunded ("already fully
// refunded"), and a refund's share was measured against lines already swapped
// away. These give both routes the same view: the gross of what is still on
// the order, and what has been paid back outside exchanges.
const exchangedQtyByLine = (order) => {
  const m = new Map();
  for (const h of order.refundHistory || []) {
    if (!String(h.reason || '').startsWith('EXCHANGE:')) continue;
    for (const it of h.items || []) m.set(Number(it.itemIndex), (m.get(Number(it.itemIndex)) || 0) + (Number(it.qty) || 0));
  }
  return m;
};
const liveGross = (order, addOnTotal) => {
  const gone = exchangedQtyByLine(order);
  return order.items.reduce((s, it, i) => s + ((Number(it.price) || 0) + addOnTotal(it)) * Math.max(0, (Number(it.quantity) || 0) - (gone.get(i) || 0)), 0);
};

const completeOrderOnce = async (req, res, mayRetry) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  // Audit rows are written only once the transaction has committed. They are
  // outside it, so writing them inline meant a write-conflict retry of this
  // whole handler logged the same cancel/status change twice.
  const pendingAudits = [];

  try {
    const { status, isVatExempt, paymentMethod, discountType, discountedIndices, items, amountTendered } = req.body;
    // `let`: a "price" discount (targetTotal, below) is turned into this percent.
    let { discountPercent } = req.body;
    // Who the SC/PWD discount belongs to. Sent from the register beside the
    // discount itself; '' clears it when the discount is taken back off.
    const scPwd = {
      name: req.body.scPwdName !== undefined ? String(req.body.scPwdName).trim().slice(0, 120) : undefined,
      id: req.body.scPwdIdNumber !== undefined ? String(req.body.scPwdIdNumber).trim().slice(0, 40) : undefined,
      kind: req.body.scPwdKind !== undefined ? String(req.body.scPwdKind).trim().slice(0, 20) : undefined,
    };
    const putPaymentReference = String(req.body.paymentReference || '').trim().slice(0, 60);
    
    const order = await Order.findById(req.params.id).session(session);
    if (!order) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ success: false });
    }

    // Freeze previousStatus to prevent the 500 Internal Server Crash
    const previousStatus = order.status;
    const wasNotCompleted = previousStatus !== 'Completed';

    // Immutability guard: completed orders are locked; use the void workflow
    if (previousStatus === 'Completed') {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, error: 'Completed orders are immutable. Use the void workflow for cancellations.' });
    }
    // Closed orders are closed for good. A voided, refunded or cancelled order
    // already had its sale reversed (or never posted); setting it back to
    // Completed here re-ran the posting engine, so the sale was booked and the
    // stock taken a second time - and could be voided again, in a loop. The
    // only way back from a void is the superadmin unvoid route.
    if (['Voided', 'Refunded', 'Cancelled'].includes(previousStatus)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(409).json({ success: false, error: `This order is ${previousStatus.toLowerCase()} and can no longer be changed.` });
    }

    // "Price" discounts: instead of a percent, the cashier types what to charge
    // - a line's unit price (items[i].targetPrice) or the order's total
    // (targetTotal). The server turns each into the exact percent that lands on
    // that price, so the till cannot drift from it, and from then on it is an
    // ordinary manual discount: same approval rule, same books.
    try {
      const lineBase = (l) => ((Number(l.price) || 0) + (l.selectedAddOns || []).reduce((s, a) => s + Number(a.price || 0), 0)) * (Number(l.quantity) || 1);
      const refuse = (msg) => { const e = new Error(msg); e.status = 400; throw e; };
      if (Array.isArray(items)) {
        items.forEach((it, i) => {
          const line = order.items[i];
          if (!line || !it || it.targetPrice === undefined || it.targetPrice === null || it.targetPrice === '') return;
          const unit = Number(it.targetPrice);
          const base = lineBase(line);
          const target = unit * (Number(line.quantity) || 1);
          if (!Number.isFinite(unit) || unit < 0) refuse(`${line.name}: the price must be zero or more.`);
          if (target > base + 0.005) refuse(`${line.name}: the price cannot be above its normal price (₱${roundMoney(base / (Number(line.quantity) || 1)).toFixed(2)}).`);
          it.discountPercent = base > 0 ? Math.max(0, (1 - target / base) * 100) : 0;
          delete it.targetPrice;
        });
      }
      const given = (v) => v !== undefined && v !== null && v !== '';
      // Or the amount OFF ("₱8,720 off"): the total becomes the normal total less it.
      const amountOff = given(req.body.discountAmount) ? Number(req.body.discountAmount) : null;
      if (amountOff !== null && (!Number.isFinite(amountOff) || amountOff < 0)) refuse('The discount amount must be zero or more.');
      if (given(req.body.targetTotal) || amountOff !== null) {
        let wanted = amountOff === null ? Number(req.body.targetTotal) : null;
        if (wanted !== null && (!Number.isFinite(wanted) || wanted < 0)) refuse('The total must be zero or more.');
        // The order-wide percent applies to the lines without their own discount
        // that were ticked; with VAT added on top, or an SC/PWD sale, "the
        // total" is not a plain percent of those lines - ask for a percent there.
        if (order.isVatInclusive === false || order.isVatExempt || isVatExempt === true) {
          refuse('Set this discount as a percent on this order (VAT is added on top, or it is an SC/PWD sale).');
        }
        const ticked = Array.isArray(discountedIndices) ? new Set(discountedIndices) : null;
        let discountable = 0, fixedPart = 0;
        order.items.forEach((l, i) => {
          const base = lineBase(l);
          const sent = Array.isArray(items) && items[i] && items[i].discountPercent !== undefined ? Number(items[i].discountPercent) || 0 : Number(l.discountPercent) || 0;
          const pct = Math.max(Number(l.productDiscountPercent) || 0, sent);
          const gets = ticked ? ticked.has(i) : l.hasDiscount !== false;
          if (pct === 0 && gets) discountable += base;
          else fixedPart += base - roundMoney(base * pct / 100);
        });
        if (wanted === null) {
          if (amountOff > discountable + 0.005) refuse(`The discount cannot be more than ₱${roundMoney(discountable).toFixed(2)} (the items it applies to).`);
          wanted = roundMoney(fixedPart + discountable + (Number(order.deliveryFee) || 0) - amountOff);
        }
        const goods = wanted - (Number(order.deliveryFee) || 0);
        if (goods > fixedPart + discountable + 0.005) refuse('The total cannot be above the order\'s normal total.');
        if (discountable <= 0) refuse('No item on this order can take an order discount. Tick the items it applies to.');
        if (goods < fixedPart - 0.005) refuse(`The lowest total this discount can reach is ₱${roundMoney(fixedPart + (Number(order.deliveryFee) || 0)).toFixed(2)} (the other items are already discounted or excluded).`);
        discountPercent = Math.min(100, Math.max(0, ((discountable - (goods - fixedPart)) / discountable) * 100));
      }
    } catch (e) {
      if (e?.status !== 400) throw e;
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, error: e.message });
    }

    // Money levers on an open order: a new manual discount (order or line) and
    // add-ons, re-priced from the catalogue. Add-ons used to be stored exactly
    // as sent, so a negative one cut the total with no record of it.
    {
      const vatExemptAfter = isVatExempt !== undefined ? isVatExempt === true : !!order.isVatExempt;
      let lever = '';
      if (discountPercent !== undefined) {
        const p = Math.min(100, Math.max(0, Number(discountPercent) || 0));
        if (p !== (Number(order.discountPercent) || 0) && manualDiscount(p, 0, vatExemptAfter)) lever = 'A manual discount';
      }
      const addOnLines = [];
      if (Array.isArray(items)) {
        items.forEach((it, i) => {
          const line = order.items[i];
          if (!line || !it) return;
          if (it.discountPercent !== undefined) {
            const p = Math.min(100, Math.max(0, Number(it.discountPercent) || 0));
            if (p !== (Number(line.discountPercent) || 0) && manualDiscount(p, 0, vatExemptAfter)) lever = lever || 'A manual discount';
          }
          if (Array.isArray(it.selectedAddOns)) {
            addOnLines.push({ index: i, item: {
              productId: line.productId, name: line.name, sizeName: line.sizeName, quantity: line.quantity,
              selectedAddOns: it.selectedAddOns.map(a => ({ name: String(a?.name || ''), price: a?.price })),
            } });
          }
        });
      }
      if (addOnLines.length) {
        const priced = await resolveCatalogPrices(req, addOnLines.map(l => l.item), { selfService: false, buyerClientId: '' });
        if (priced.error) { await session.abortTransaction(); session.endSession(); return res.status(400).json({ success: false, error: priced.error }); }
        if (priced.overrides.some(o => o.kind === 'addon')) lever = lever || 'An add-on price other than the catalogue\'s';
        // What is stored is what was priced, never the raw request.
        for (const l of addOnLines) items[l.index].selectedAddOns = l.item.selectedAddOns;
      }
      if (lever && !overrideOk(req, order._id)) {
        await session.abortTransaction();
        session.endSession();
        return needsOverride(res, lever);
      }
    }

    // Dine-in in the bar's own cups, or take-out cups after all - decided any
    // time up to the moment the order is completed, which is when stock moves.
    if (typeof req.body.useBarCups === 'boolean' && BUSINESS_TYPE === 'fb') {
      order.useBarCups = req.body.useBarCups;
      // Kept in step when the order carries the dine-in / take-out answer.
      if (order.serviceMode) order.serviceMode = req.body.useBarCups ? 'dine-in' : 'take-out';
    }

    if (status !== undefined) {
      // The generic update may only move an order along its normal life.
      // Voided and Refunded have their own routes that capture a reason and
      // reverse stock and the ledger; this route used to accept any string at
      // all, so a staff token could set "Voided" and skip all of it. Status has
      // no schema enum, which is why the list lives here. (Cancelling a PAID
      // order is handled just below, with manager approval.)
      const PUT_STATUSES = new Set(['Pending', 'Preparing', 'Ready', 'Completed', 'Cancelled', 'Reserved']);
      if (!PUT_STATUSES.has(status)) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({ success: false, error: `An order cannot be set to "${status}" here. Use the void or refund action.` });
      }
      // An order already placed can be turned into a reservation for a later
      // day - only while it is waiting and nothing has been paid on it.
      if (status === 'Reserved' && previousStatus !== 'Reserved'
        && (previousStatus !== 'Pending' || order.isComplimentary || (order.payments || []).length || (Number(order.amountPaid) || 0) > 0 || order.arSettled)) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({ success: false, error: 'Only an unpaid order that has not been started can be reserved for later.' });
      }
    }

    // Deleting (cancelling) a PAID order. An unpaid ticket is a typo anyone at
    // the till may fix. Once money has been taken, cancelling it takes that
    // sale out of the drawer's expected cash - the oldest way to pocket a sale
    // - so it needs someone allowed to void orders, or a manager's approval
    // for this very order (lib/approval.js).
    let cancelApprovedBy = null;
    if (status === 'Cancelled' && previousStatus !== 'Cancelled' && orderIsPaid(order)) {
      if (hasPermission(req.user, 'orders.delete')) {
        cancelApprovedBy = req.user?.name || null;
      } else {
        const ok = checkApproval(req.body?.approval, { permission: 'orders.delete', requestedBy: req.user?._id, target: String(order._id) });
        if (!ok) {
          await session.abortTransaction();
          session.endSession();
          return res.status(403).json({
            success: false, needsApproval: 'orders.delete',
            error: 'This order was already paid. Deleting it needs a manager - enter a manager PIN.',
          });
        }
        cancelApprovedBy = ok.approverName;
      }
    }

    // The day and time a reservation is for: set when it is reserved, and
    // changeable while it waits.
    if (req.body.reservedFor !== undefined && (status === 'Reserved' || (!status && previousStatus === 'Reserved'))) {
      const at = req.body.reservedFor ? new Date(req.body.reservedFor) : null;
      if (at && Number.isNaN(at.getTime())) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: 'Invalid reservation date.' });
      }
      order.reservedFor = at;
    }
    if (status) {
      order.status = status;
      // Sent: Pay & send, or started. What it holds and whether it can be auto-closed
      // both go by this.
      if (status === 'Preparing' && ['Pending', 'Reserved', 'Parked'].includes(previousStatus)) order.sentAt = new Date();
      // Attribution: when an order moves to Cancelled, stamp who did it from
      // the verified JWT so reports don't blame the original cashier (which
      // for a client-portal order is the client's username).
      if (status === 'Cancelled' && previousStatus !== 'Cancelled') {
        // A reservation called off gives its deposit back: out of Customer
        // Advances / Deposits, back to the way each part was paid.
        if ((order.reservationDeposits || []).length && (order.depositRemaining || 0) > 0.005) {
          const depAcct = order.depositAccount || '260200';
          let left = +order.depositRemaining.toFixed(2);
          const lines = [{ accountCode: depAcct, accountName: depAcct === '260200' ? 'Customer Advances / Deposits' : 'Customer Deposits', debit: left, credit: 0 }];
          for (const d of [...order.reservationDeposits].reverse()) {
            if (left <= 0.005) break;
            const part = +Math.min(left, Number(d.amount) || 0).toFixed(2);
            const acct = debitAccountFor(d.method || 'Cash');
            lines.push({ accountCode: acct.code, accountName: acct.name, debit: 0, credit: part });
            left = +(left - part).toFixed(2);
          }
          if (left > 0.005) { const acct = debitAccountFor('Cash'); lines.push({ accountCode: acct.code, accountName: acct.name, debit: 0, credit: left }); }
          const refunded = +order.depositRemaining.toFixed(2);
          const reference = mkRef('RSV-REFUND', order.orderNumber);
          await JournalEntry.create([{ reference, description: `Reservation deposit refunded: ${order.orderNumber}`, lines, totalDebit: refunded, totalCredit: refunded }], { session });
          order.depositRemaining = 0;
          order.amountPaid = +Math.max(0, (order.amountPaid || 0) - refunded).toFixed(2);
          order.depositRefunded = refunded;
        }
        order.cancelledBy = req.user?.name || 'system';
        order.cancelledAt = new Date();
        if (cancelApprovedBy) order.cancelApprovedBy = cancelApprovedBy;
        const cancelAudit = {
          orderNumber: order.orderNumber, cancelledBy: order.cancelledBy,
          paid: orderIsPaid(order), ...(cancelApprovedBy ? { approvedBy: cancelApprovedBy } : {}),
        };
        pendingAudits.push(() => logAudit(req, { action: 'cancel', entity: 'Order', entityId: order._id, after: cancelAudit }));
      }
    }
    // ── SPLIT PAYMENT ──────────────────────────────────────────────────────
    // Paid in parts at the till - some cash, the rest by transfer, check or on
    // account. Each part is debited to its own account when the sale posts
    // (see the engine below); what was handed over in cash is recorded as
    // already paid, so only the rest stays on the client's receivable.
    let splitParts = null, splitReceivable = null;
    if (paymentMethod === 'Split' && !order.isComplimentary && status !== 'Cancelled') {
      const refuse = async (msg) => { await session.abortTransaction(); session.endSession(); return res.status(400).json({ success: false, error: msg }); };
      const centavo = (n) => Math.round((Number(n) || 0) * 100) / 100;
      splitParts = (Array.isArray(req.body.payments) ? req.body.payments : []).map(p => {
        const part = { method: String(p?.method || '').trim().slice(0, 60), amount: centavo(p?.amount) };
        if (part.method.toUpperCase() === 'CHECK') {
          part.reference = String(p?.reference || '').trim().slice(0, 60);
          const d = p?.checkDate ? new Date(p.checkDate) : null;
          part.checkDate = d && !Number.isNaN(d.getTime()) ? d : null;
        }
        return part;
      }).filter(p => p.method && p.method !== 'Split' && p.amount > 0);
      if (splitParts.length < 2) return refuse('A split payment needs at least two parts.');
      const paid = centavo(splitParts.reduce((sum, p) => sum + p.amount, 0));
      if (Math.abs(paid - centavo(order.total)) > 0.01) return refuse(`The split payments add up to ${paid.toFixed(2)}, but the order is ${centavo(order.total).toFixed(2)}.`);
      if (splitParts.some(p => p.method.toUpperCase() === 'CHECK' && !p.reference)) return refuse('A check number is required for the part paid by check.');
      if (splitParts.some(p => p.method.toUpperCase() === 'QR') && !putPaymentReference && !order.paymentReference) return refuse('A payment reference number is required for the part paid by QR.');
      if ((order.arPayments || []).length) return refuse('A collection was already recorded on this order - its payment can no longer be changed.');
      const inHand = centavo(splitParts.filter(p => debitAccountFor(p.method).code === '111000').reduce((sum, p) => sum + p.amount, 0));
      splitReceivable = centavo(paid - inHand);
    }

    // Moving an order off cash at payment time - "not paid yet", or any tender
    // that is collected later - is where it starts to count against the
    // client's credit. Created as cash, it was never checked, so check now.
    // A split payment only counts for the part not handed over in cash.
    const buyerClientId = String(order.clientId || order.clientAccountId || '');
    if (paymentMethod && paymentMethod !== 'Cash' && (order.paymentMethod || 'Cash') === 'Cash'
        && buyerClientId && !order.isComplimentary && status !== 'Cancelled' && (splitReceivable === null || splitReceivable > 0)) {
      const refusal = await creditRefusal({ buyerClientId, excludeId: order._id, orderTotal: splitReceivable ?? (Number(order.total) || 0) });
      const override = refusal ? creditOverrideFor(req, buyerClientId) : null;
      if (refusal && !override) {
        await session.abortTransaction();
        session.endSession();
        return res.status(409).json({ success: false, error: refusal, needsCreditApproval: true, clientId: buyerClientId });
      }
      if (override) order.creditOverride = creditOverrideRecord(override, { orderTotal: Number(order.total) || 0 });
    }
    if (paymentMethod && !order.isComplimentary) order.paymentMethod = paymentMethod;
    if (splitParts) {
      if (splitReceivable <= 0) {
        // Every part was cash in hand: that is simply a cash sale.
        order.paymentMethod = 'Cash'; order.payments = []; order.arPaidAmount = 0;
      } else {
        order.payments = splitParts;
        order.arPaidAmount = Math.round((Number(order.total) - splitReceivable) * 100) / 100;
        const checks = splitParts.filter(p => p.reference);
        if (checks.length && !putPaymentReference) {
          order.paymentReference = checks.map(p => p.reference).join(', ').slice(0, 60);
          const dated = checks.find(p => p.checkDate);
          if (dated) order.paymentCheckDate = dated.checkDate;
        }
      }
    } else if (paymentMethod && paymentMethod !== 'Split' && !order.isComplimentary && (order.payments || []).length && !(order.arPayments || []).length && previousStatus !== 'Completed') {
      // Paid again as a single tender: the earlier split no longer applies.
      order.payments = []; order.arPaidAmount = 0;
    }
    // Sent and paid in full (Pay & send): a sale from today, on the reports
    // before the goods are handed over (lib/saleMatch.js). Paid on credit,
    // in part, or not sent yet, it waits for completion as before.
    if (order.sentAt && !order.soldAt && order.status !== 'Completed' && paidInFull(order)) order.soldAt = new Date();

    // Same rule as order creation: a check or a QR payment is unreconcilable
    // without its number, and the POS settles a tender through THIS route
    // ("Pay & Send"), not through order creation - so the gate has to exist on
    // both paths or the POS would be a way around it.
    if (!order.isComplimentary) {
      const putTender = String(paymentMethod || order.paymentMethod || '').trim().toUpperCase();
      const existingRef = putPaymentReference || order.paymentReference || '';
      if ((putTender === 'CHECK' || putTender === 'QR') && !existingRef) {
        // Every refusal in here closes the transaction it opened; a bare return
        // left the session open, holding its connection until it timed out.
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          error: putTender === 'CHECK'
            ? 'A check number is required when paying by check.'
            : 'A payment reference number is required for QR payments.',
        });
      }
      if (putPaymentReference) order.paymentReference = putPaymentReference;
      if (req.body.paymentCheckDate) {
        const d = new Date(req.body.paymentCheckDate);
        if (Number.isNaN(d.getTime())) {
          await session.abortTransaction();
          session.endSession();
          return res.status(400).json({ success: false, error: 'Invalid check date.' });
        }
        order.paymentCheckDate = d;
      }
    }

    // Allow the Kitchen/Bar to update specific item statuses safely
    // Allow the Kitchen/Bar to update specific item statuses safely
    if (items) {
      items.forEach((incomingItem, index) => {
        if (order.items[index]) {
          if (incomingItem.itemStatus !== undefined) order.items[index].itemStatus = incomingItem.itemStatus;
          if (incomingItem.selectedAddOns !== undefined) order.items[index].selectedAddOns = incomingItem.selectedAddOns; 
          // NEW: Listen for the isolated discount from the frontend!
          if (incomingItem.discountPercent !== undefined) order.items[index].discountPercent = Math.min(100, Math.max(0, Number(incomingItem.discountPercent) || 0));
        }
      });
      order.markModified('items');
    }

    if (discountPercent !== undefined) order.discountPercent = Math.min(100, Math.max(0, Number(discountPercent) || 0));
    if (isVatExempt !== undefined) order.isVatExempt = isVatExempt;
    if (discountType !== undefined) order.discountType = discountType;

    // Stamp WHO applied the discount with the logged-in user (not the order's
    // original cashier, which may be 'System' for QR/customer-created orders).
    if ((discountPercent !== undefined && discountPercent > 0) ||
        (Array.isArray(discountedIndices) && discountedIndices.length > 0)) {
      if (req.user?.name) order.discountBy = req.user.name;
    }

    if (order.isComplimentary) {
        order.discountType = 'Complimentary';
    } else if (order.discountPercent > 0 && (!order.discountType || order.discountType === 'None')) {
        order.discountType = order.isVatExempt ? 'SC/PWD' : 'Promo';
    } else if (order.discountPercent === 0) {
        order.discountType = 'None';
    }

    if (scPwd.name !== undefined) order.scPwdName = scPwd.name;
    if (scPwd.id !== undefined) order.scPwdIdNumber = scPwd.id;
    if (scPwd.kind !== undefined) order.scPwdKind = scPwd.kind;

    if (discountedIndices !== undefined) {
      order.items.forEach((item, idx) => {
        item.hasDiscount = discountedIndices.includes(idx);
      });
      order.markModified('items'); 
    }

    // An item not on the menu, added to an order still waiting at the counter:
    // typed-in name and price, no recipe, so nothing is taken from stock.
    if (req.body.addOpenItem) {
      const o = req.body.addOpenItem;
      const name = String(o.name || '').trim().slice(0, 120).toUpperCase();
      const price = Math.round((Number(o.price) || 0) * 100) / 100;
      const quantity = Math.max(1, Math.floor(Number(o.quantity) || 1));
      if (previousStatus !== 'Pending' || !name || !(Number(o.price) >= 0)) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: previousStatus !== 'Pending' ? 'Items can only be added while the order is pending.' : 'Type the item\'s name and price.' });
      }
      order.items.push({
        name, price, listPrice: price, quantity, selectedAddOns: [], discountPercent: 0, isOpenItem: true,
        department: String(o.department || order.items[0]?.department || '').slice(0, 60) || undefined,
      });
      order.markModified('items');
    }

    recomputeOrderTotals(order);

    // Cash tendered - only for cash orders transitioning to Preparing
    if (status === 'Preparing' && amountTendered !== undefined && (order.paymentMethod === 'Cash' || paymentMethod === 'Cash')) {
      const tendered = Number(amountTendered);
      if (tendered < order.total) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: `Insufficient cash: tendered ₱${tendered.toFixed(2)} but total is ₱${order.total.toFixed(2)}` });
      }
      order.amountTendered = tendered;
      order.changeDue = Number((tendered - order.total).toFixed(2));
    }

    const validation = validateOrderMath(order);
    if (!validation.valid) {
      await session.abortTransaction();
      session.endSession();
      console.error(`[VALIDATION FAILED] Order ${order.orderNumber}: ${validation.error}`);
      return res.status(400).json({ success: false, error: `SYSTEM AUDIT REJECTED: ${validation.error}` });
    }

    // An SC/PWD discount is granted against a named cardholder's ID, and both
    // the 20% and the VAT exemption hang off it. Recorded here rather than
    // asked for later, because after the customer has walked out nobody can
    // supply it - and an examiner disallows the discount that has no name on
    // it. Only enforced as the sale completes: a cashier can apply the
    // discount, then fill the card details in before taking payment.
    if (status === 'Completed' && wasNotCompleted && order.discountType === 'SC/PWD' && !order.isComplimentary) {
      if (!String(order.scPwdName || '').trim() || !String(order.scPwdIdNumber || '').trim()) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          error: 'An SC/PWD discount needs the cardholder\'s name and ID number on the sale.',
          needsScPwdId: true,
        });
      }
    }

    if (status === 'Completed' && wasNotCompleted) order.completedAt = new Date();

    // --- POS GUARDRAIL: CHECK IF EOD IS LOCKED ---
    if (status === 'Completed' && wasNotCompleted) {
      const todayStr = businessDateStr();
      const currentEOD = await EODRecord.findOne({ dateString: todayStr }).session(session);
      
      if (currentEOD && currentEOD.status === 'LOCKED') {
        await session.abortTransaction();
        session.endSession();
        return res.status(403).json({ success: false, error: 'REGISTER CLOSED: EOD is locked.' });
      }
    }

    // Orders fulfilled in batches are posted by the partial-fulfill endpoint
    // (inventory, COGS and revenue per round). Skip the standard engine so the
    // sale isn't double-counted if such an order is completed via this route.
    const wasPartiallyFulfilled = (order.items || []).some(it => (it.fulfilledQty || 0) > 0);

    // --- THE STRICT ERP ENGINE ---
    if (status === 'Completed' && wasNotCompleted && !wasPartiallyFulfilled) {
      log.info(`\n[ERP ENGINE] Processing Order: ${order.orderNumber}...`);
      // Stock held for this order is released the instant before it is
      // deducted: a client's own reservation must never block the sale it was
      // made for, and holding it a moment longer would fail the availability
      // check on every line below.
      await ctx.releaseReservationsForOrder?.(order._id, { by: req.user?.name || '', session });
      let totalCogs = 0;
      const stockCardBatch = [];
      const depletedInvIds = new Set(); // track inventory items that hit 0 for auto-unavailable
      // Below zero: warn (go through, flagged) or block (lib/negativeStock.js).
      const belowZeroMode = await readNegativeStockMode(Settings, session);

      // BULK PRE-FETCH all products for this order in 2 queries (fix N+1)
      const itemProductIds = order.items.map(i => i.productId).filter(Boolean);
      const itemBaseNames  = order.items.filter(i => !i.productId).map(i => i.name.replace(/\s*\(.*?\)\s*/g, '').trim());
      const [productsById, productsByName] = await Promise.all([
        itemProductIds.length ? Product.find({ _id:  { $in: itemProductIds } }).populate('modifierGroups').session(session) : [],
        itemBaseNames.length  ? Product.find({ name: { $in: itemBaseNames  } }).populate('modifierGroups').session(session) : []
      ]);
      const productMap = new Map();
      productsById.forEach(p => productMap.set(String(p._id), p));
      productsByName.forEach(p => productMap.set(`name:${p.name}`, p));

      // Served in the bar's own cups (cafe): the take-out packaging in each
      // recipe - cup, lid, straw - stays on the shelf. What each line WOULD
      // have taken is kept on the line, so it can still be taken if the
      // customer leaves with the drink (POST /api/orders/:id/take-out).
      const barCupIds = (BUSINESS_TYPE === 'fb' && order.useBarCups)
        ? new Set((await Inventory.find({ businessType: BUSINESS_TYPE, takeoutPackaging: true }, { _id: 1 }).session(session).lean()).map(i => String(i._id)))
        : null;
      // What a dine-in order leaves on the shelf: stock flagged as take-out
      // packaging, and any recipe line ticked "take-out only" on its product.
      const staysForDineIn = (invId, ing) => !!barCupIds && (barCupIds.has(String(invId)) || ing?.takeoutOnly === true);
      const keptOnShelf = new Map();   // lineIndex -> Map(invId -> { invId, name, qty per unit })
      const keepOnShelf = (lineIndex, invId, name, perUnit) => {
        if (!keptOnShelf.has(lineIndex)) keptOnShelf.set(lineIndex, new Map());
        const packs = keptOnShelf.get(lineIndex);
        const key = String(invId);
        const prev = packs.get(key);
        packs.set(key, { invId: key, name: prev?.name || name || '', qty: roundQty((prev?.qty || 0) + (Number(perUnit) || 0)) });
      };

      for (const [lineIndex, item] of order.items.entries()) {
        if (item.price === undefined || item.quantity === undefined) {
          await session.abortTransaction(); session.endSession();
          return res.status(400).json({ success: false, error: 'Line item missing price or quantity.' });
        }

        // COMBO / BUNDLE: deduct each component product's recipe.
        if (item.isCombo && Array.isArray(item.comboItems) && item.comboItems.length) {
          for (const comp of item.comboItems) {
            const compProduct = await Product.findById(comp.productId).session(session);
            if (!compProduct) continue;
            let compRecipe = compProduct.baseRecipe || [];
            if (comp.sizeName) {
              const sz = compProduct.sizes?.find(s => sameName(s.name, comp.sizeName));
              if (sz?.recipe?.length) compRecipe = sz.recipe;
            }
            // LOGISTICS 1:1 FALLBACK for combo components: a component product with
            // no recipe is a stocked good linked by code/name. Without this, combos
            // of logistics products deduct nothing and post zero COGS.
            if (!compRecipe.some(r => r.invId)) {
              const linkInv = await resolveLinkedInventory(compProduct, compProduct.productCode, session);
              if (linkInv) {
                const deductQty = (comp.quantity || 1) * item.quantity * baseUnitsPerSale(compProduct, linkInv);
                const updated = await Inventory.findOneAndUpdate(
                  saleStockFilter(linkInv._id, deductQty, belowZeroMode),
                  { $inc: { stockQty: -deductQty } },
                  { session, returnDocument: 'after' }
                );
                if (!updated) {
                  await session.abortTransaction(); session.endSession();
                  return res.status(400).json({ success: false, error: `INSUFFICIENT STOCK for combo "${item.name}": [${linkInv.itemName}] would drop below zero.${blockedNote(belowZeroMode)}` });
                }
                stockCardBatch.push({
                  inventoryId: updated._id, itemName: updated.itemName, type: 'Sale',
                  reference: mkRef('', order.orderNumber), qtyChange: -deductQty, balanceAfter: updated.stockQty,
                  unitCost: updated.unitCost || 0, lineIndex,
                  remarks: `Sold via Combo (${item.name} → ${comp.name})`
                });
                totalCogs += (linkInv.unitCost * deductQty);
                if (updated.stockQty <= 0) depletedInvIds.add(String(linkInv._id));
              }
              continue; // component handled via 1:1 fallback
            }
            for (const ing of compRecipe) {
              const invId = await resolveIngInvId(ing, session);
              if (!invId) continue;
              if (staysForDineIn(invId, ing)) { keepOnShelf(lineIndex, invId, ing.name, ing.qty * (comp.quantity || 1)); continue; }
              const deductQty = (ing.qty * (comp.quantity || 1) * item.quantity);
              const invItem = await Inventory.findOneAndUpdate(
                saleStockFilter(invId, deductQty, belowZeroMode),
                { $inc: { stockQty: -deductQty } },
                { session, returnDocument: 'after' }
              );
              if (!invItem) {
                await session.abortTransaction(); session.endSession();
                return res.status(400).json({ success: false, error: `INSUFFICIENT STOCK for combo "${item.name}": [${ing.name || invId}] would drop below zero.${blockedNote(belowZeroMode)}` });
              }
              if (invItem.expiryBatches?.length > 0) {
                const r = consumeBatches(invItem.expiryBatches, deductQty);
                invItem.expiryBatches = r.batches; invItem.expiryDate = soonestExpiry(r.batches);
                await invItem.save({ session });
              }
              stockCardBatch.push({
                inventoryId: invItem._id, itemName: invItem.itemName, type: 'Sale',
                reference: mkRef('', order.orderNumber), qtyChange: -deductQty, balanceAfter: invItem.stockQty,
                unitCost: invItem.unitCost || 0, lineIndex,
                remarks: `Sold via Combo (${item.name} → ${comp.name})`
              });
              totalCogs += (invItem.unitCost * deductQty);
              if (invItem.stockQty <= 0) depletedInvIds.add(String(invId));
            }
          }
          continue; // combo fully handled
        }

        let product = null;
        if (item.productId) {
          product = productMap.get(String(item.productId));
        } else {
          const baseName = item.name.replace(/\s*\(.*?\)\s*/g, '').trim();
          product = productMap.get(`name:${baseName}`);
        }

        if (!product) continue;

        let recipeToUse = product.baseRecipe || [];
        const sizeMatch = item.name.match(/\(([^)]+)\)$/);
        if (sizeMatch) {
          const sizeObj = product.sizes?.find(s => sameName(s.name, sizeMatch[1]));
          if (sizeObj && sizeObj.recipe?.length > 0) recipeToUse = sizeObj.recipe;
        }

        // LOGISTICS 1:1 FALLBACK - product has no recipe: treat it as a stocked
        // good linked by code/name. Deduct (qty × unitMultiplier) base units and
        // book COGS at unitCost. Skips cleanly if no matching inventory exists.
        if (!recipeToUse.some(r => r.invId)) {
          const linkInv = await resolveLinkedInventory(product, item.productCode, session);
          if (linkInv) {
            const deductQty = item.quantity * baseUnitsPerSale(product, linkInv);
            const updated = await Inventory.findOneAndUpdate(
              saleStockFilter(linkInv._id, deductQty, belowZeroMode),
              { $inc: { stockQty: -deductQty } },
              { session, returnDocument: 'after' }
            );
            if (!updated) {
              await session.abortTransaction();
              session.endSession();
              return res.status(400).json({ success: false, error: `INSUFFICIENT STOCK: Cannot fulfill order. [${linkInv.itemName}] would drop below zero. Please receive stock in the Procurement tab first.${blockedNote(belowZeroMode)}` });
            }
            stockCardBatch.push({
              inventoryId: updated._id, itemName: updated.itemName, type: 'Sale',
              reference: mkRef('', order.orderNumber), qtyChange: -deductQty, balanceAfter: updated.stockQty,
              unitCost: updated.unitCost || 0, lineIndex,
              remarks: `Sold (${item.name})`
            });
            totalCogs += (linkInv.unitCost * deductQty);
            if (updated.stockQty <= 0) depletedInvIds.add(String(updated._id));
          }
        }

        for (const ing of recipeToUse) {
          const invId = await resolveIngInvId(ing, session);
          if (!invId) continue;
          if (staysForDineIn(invId, ing)) { keepOnShelf(lineIndex, invId, ing.name, ing.qty); continue; }
          const deductQty = (ing.qty * item.quantity);
          const invItem = await Inventory.findOneAndUpdate(
            saleStockFilter(invId, deductQty, belowZeroMode),
            { $inc: { stockQty: -deductQty } },
            { session, returnDocument: 'after' }
          );
          if (invItem && invItem.expiryBatches && invItem.expiryBatches.length > 0) {
            // FEFO-consume from batches (audit info; stockQty is source of truth)
            const r = consumeBatches(invItem.expiryBatches, deductQty);
            invItem.expiryBatches = r.batches;
            invItem.expiryDate = soonestExpiry(r.batches);
            await invItem.save({ session });
          }
          if (!invItem) {
            const missing = await Inventory.findById(invId).lean();
            await session.abortTransaction();
            session.endSession();
            return res.status(400).json({ success: false, error: `INSUFFICIENT STOCK: Cannot fulfill order. [${missing?.itemName || ing.name}] would drop below zero. Please receive stock in the Procurement tab first.${blockedNote(belowZeroMode)}` });
          }
          stockCardBatch.push({
            inventoryId: invItem._id,
            itemName: invItem.itemName,
            type: 'Sale',
            reference: mkRef('', order.orderNumber),
            qtyChange: -deductQty,
            balanceAfter: invItem.stockQty,
            unitCost: invItem.unitCost || 0, lineIndex,
            remarks: `Sold via ${item.name}`
          });
          totalCogs += (invItem.unitCost * deductQty);
          if (invItem.stockQty <= 0) depletedInvIds.add(String(invId));
        }
        // DEDUCT ADD-ONS + MODIFIER-OPTION INVENTORY
        for (const selectedAddOn of (item.selectedAddOns || [])) {
          // Resolve the recipe from either a product add-on OR a modifier-group option.
          // Modifier selections are stored as "Group name: Option name".
          const resolvedRecipe = await resolveAddOnRecipe(product, selectedAddOn.name, session);
          if (resolvedRecipe && resolvedRecipe.length) {
            for (const ing of resolvedRecipe) {
              const invId = await resolveIngInvId(ing, session);
              if (!invId) continue;
              if (staysForDineIn(invId, ing)) { keepOnShelf(lineIndex, invId, ing.name, ing.qty); continue; }
              const deductQty = (ing.qty * item.quantity);
              const invItem = await Inventory.findOneAndUpdate(
                saleStockFilter(invId, deductQty, belowZeroMode),
                { $inc: { stockQty: -deductQty } },
                { session, returnDocument: 'after' }
              );
              if (invItem && invItem.expiryBatches && invItem.expiryBatches.length > 0) {
                const r = consumeBatches(invItem.expiryBatches, deductQty);
                invItem.expiryBatches = r.batches;
                invItem.expiryDate = soonestExpiry(r.batches);
                await invItem.save({ session });
              }
              if (!invItem) {
                await session.abortTransaction();
                session.endSession();
                return res.status(400).json({ success: false, error: `INSUFFICIENT STOCK: Add-on [${ing.name || invId}] drops below zero.${blockedNote(belowZeroMode)}` });
              }
              stockCardBatch.push({
                inventoryId: invItem._id, itemName: invItem.itemName, type: 'Sale',
                reference: mkRef('', order.orderNumber), qtyChange: -deductQty, balanceAfter: invItem.stockQty,
                unitCost: invItem.unitCost || 0, lineIndex,
                remarks: `Sold via Add-on (${selectedAddOn.name})`
              });
              totalCogs += (invItem.unitCost * deductQty);
              if (invItem.stockQty <= 0) depletedInvIds.add(String(invId));
            }
          }
        }
      }

      // Auto-mark products unavailable when a required ingredient hits zero stock
      if (depletedInvIds.size > 0) {
        const ids = [...depletedInvIds];
        await Product.updateMany(
          {
            isAvailable: true,
            $or: [
              { 'baseRecipe.invId': { $in: ids } },
              { 'sizes.recipe.invId': { $in: ids } },
              { 'addOns.recipe.invId': { $in: ids } },
            ],
          },
          // Flagged as automatic so lib/autoRestore.js puts it back once
          // the ingredient is restocked.
          { $set: { isAvailable: false, autoUnavailable: true } }
        );
        emitToAll('menuUpdated');
        log.info({ depletedInvIds: ids }, 'Auto-marked products unavailable due to depleted stock');
      }

      // Batch-insert all stock card entries in one round-trip
      // Lines that left an item below zero are flagged, and the order keeps the list.
      const belowZeroItems = [];
      for (const c of stockCardBatch) flagBelowZero(c, belowZeroItems);
      order.belowZeroItems = belowZeroItems;
      if (stockCardBatch.length > 0) {
        await StockCard.insertMany(stockCardBatch, { session });
      }
      // What this sale took, for a void or refund to give back exactly.
      order.stockMoves = stockMovesFrom(stockCardBatch);
      // The take-out packaging each line left on the shelf (bar cups).
      for (const [lineIndex, packs] of keptOnShelf) {
        const line = order.items[lineIndex];
        line.barCupPack = [...packs.values()].filter(p => p.qty > 0);
        line.barCupQty = line.barCupPack.length ? (Number(line.quantity) || 0) : 0;
      }
      if (keptOnShelf.size) order.markModified('items');

      const reference = mkRef('', order.orderNumber);
      const lines = [];

      if (order.isComplimentary) {
        // DR 5300 Complimentary Expense / CR 4000 Sales Revenue at selling price (keeps gross visible)
        const sellingPrice = order.subtotal || 0;
        if (sellingPrice > 0) {
          lines.push({ accountCode: '540000', accountName: 'Complimentary Expense', debit: sellingPrice, credit: 0 });
          lines.push({ accountCode: '410000', accountName: 'Sales Revenue', debit: 0, credit: sellingPrice });
        }
        // DR 5000 COGS / CR 1500 Inventory at cost
        if (totalCogs > 0) {
          lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: totalCogs, credit: 0 });
          lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: 0, credit: totalCogs });
        }
        order.complimentaryCost = totalCogs;
      } else {
        // A reservation's deposit is used first: released from Customer
        // Advances / Deposits, and only the balance is taken now.
        const usedDeposit = (order.reservationDeposits || []).length && (order.depositRemaining || 0) > 0.005
          ? +Math.min(order.depositRemaining, order.total || 0).toFixed(2) : 0;
        const dueNow = +((order.total || 0) - usedDeposit).toFixed(2);
        if (usedDeposit > 0) {
          const depAcct = order.depositAccount || '260200';
          lines.push({ accountCode: depAcct, accountName: depAcct === '260200' ? 'Customer Advances / Deposits' : 'Customer Deposits', debit: usedDeposit, credit: 0 });
          order.depositRemaining = +((order.depositRemaining || 0) - usedDeposit).toFixed(2);
        }
        // Split-payment: one debit line per payment; single-payment: one line as before
        const payRows = (order.payments?.length > 0)
          ? order.payments
          : (dueNow > 0.005 ? [{ method: order.paymentMethod || 'Cash', amount: dueNow }] : []);
        // A discount or an item change after the split was taken leaves parts
        // that no longer add up to the order - say so, rather than fail to post.
        const partsSum = Math.round(payRows.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) * 100) / 100;
        if (order.payments?.length > 0 && Math.abs(partsSum - dueNow) > 0.011) {
          await session.abortTransaction(); session.endSession();
          return res.status(409).json({ success: false, error: `The order is now ₱${Number(dueNow).toFixed(2)}${usedDeposit > 0 ? ` after its ₱${usedDeposit.toFixed(2)} deposit` : ''} but its split payment adds up to ₱${partsSum.toFixed(2)}. Take the payment again.` });
        }
        for (const p of payRows) {
          const acct = debitAccountFor(p.method);
          lines.push({ accountCode: acct.code, accountName: acct.name, debit: p.amount, credit: 0 });
        }
        lines.push({ accountCode: '430000', accountName: 'Sales Discounts', debit: order.discount || 0, credit: 0 });

        // Gross receipts = net collected + discount. When the business is
        // VAT-registered, the VAT inside that gross belongs to the BIR, not to
        // revenue - see lib/vatPosting.js. A delivery fee is a pass-through,
        // not part of the sale being taxed.
        const grossSalesAmount = order.total + (order.discount || 0);
        const feeVatOnSale = deliveryFeeVat(order);
        const feeGross = +((order.deliveryFee || 0) + (order.isVatInclusive === false ? feeVatOnSale : 0)).toFixed(2);
        const saleGross = +(grossSalesAmount - feeGross).toFixed(2);
        if (feeGross > 0) {
          // The service itself, net of whatever VAT it carried.
          lines.push({ accountCode: '420000', accountName: 'Service Sales', debit: 0, credit: +(feeGross - feeVatOnSale).toFixed(2) });
          if (feeVatOnSale > 0) lines.push({ accountCode: OUTPUT_VAT.code, accountName: OUTPUT_VAT.name, debit: 0, credit: feeVatOnSale });
        }
        lines.push(...saleRevenueLines({ gross: saleGross, vatAmount: +((order.vatAmount || 0) - feeVatOnSale).toFixed(2) }));

        if (totalCogs > 0) {
          lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: totalCogs, credit: 0 });
          lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: 0, credit: totalCogs });
        }
      }

      const totalDebit = lines.reduce((sum, line) => sum + line.debit, 0);
      const totalCredit = lines.reduce((sum, line) => sum + line.credit, 0);
      if (Math.abs(totalDebit - totalCredit) > 0.01) {
        throw new Error(`Journal imbalance on ${reference}: DR=${totalDebit.toFixed(2)} CR=${totalCredit.toFixed(2)}`);
      }

      await JournalEntry.create([{
        reference,
        description: order.isComplimentary
          ? `COMP [${order.complimentaryReasonType || 'UNKNOWN'}] For: ${order.employeeName || '-'} | By: ${order.complimentaryApprovedBy || '-'} | Ref: ${order.complimentaryReferenceNumber || order.orderNumber}`
          : `Sales & COGS for Order ${order.orderNumber}`,
        lines, 
        totalDebit, 
        totalCredit 
      }], { session });

      log.info(`[ERP LEDGER] Single AUTO Entry ${reference} created.`);
      // Paid by Stock Transfer: booked as stock moved to a branch, not a sale.
      if (!order.isComplimentary) await syncTransferBooking({ ...order.toObject?.() ?? order, status: 'Completed' }, { session });
      emitToMgr('erpUpdated');

      await applyStatsDelta(order, 1, session);

      // Snapshot the client's payment terms onto this receivable at the moment it
      // Completes, so a later change to the client's default terms never moves an
      // existing A/R's due date. Cash and complimentary orders carry no receivable.
      if (!order.isComplimentary && order.paymentMethod !== 'Cash' && order.arDueDate == null) {
        let termsDays = order.arTermsDays;
        if (termsDays == null && order.clientAccountId) {
          const cli = await ClientAccount.findById(order.clientAccountId).select('creditTermsDays').session(session).lean();
          if (cli && cli.creditTermsDays != null) termsDays = cli.creditTermsDays;
        }
        if (termsDays != null) {
          order.arTermsDays = termsDays;
          order.arDueDate = new Date(Date.now() + termsDays * 86400000);
        }
      }
    }

    // FIX: Removed the array brackets and {session} to prevent Mongoose crash
    if (status && status !== previousStatus) {
      const statusAudit = {
        userId: req.user ? req.user.name : 'System',
        action: `ORDER_${status.toUpperCase()}`,
        targetReference: order.orderNumber,
        details: { previousStatus, newStatus: status, total: order.total, method: paymentMethod }
      };
      pendingAudits.push(() => AuditLog.create(statusAudit));
    }

    await order.save({ session }); 
    await session.commitTransaction();
    session.endSession();

    for (const write of pendingAudits) {
      try { await write(); } catch (err) { captureError(req, err); }
    }

    // A cancelled order holding the latest number gives it back for the next
    // order and is kept as <number>-X (lib/orderNumbers.js).
    if (status === 'Cancelled' && previousStatus !== 'Cancelled') {
      try {
        const freed = await releaseCancelledOrderNumber(order._id);
        if (freed) order.orderNumber = freed.renamedTo;
      } catch (err) { captureError(req, err); }
    }

    // The receipt's own serial, now that the sale is definitely committed.
    if (status === 'Completed' && wasNotCompleted) await assignOrNumber(order);
    if (status === 'Completed' && wasNotCompleted) {
      const delivered = new Map();
      for (const dr of order.deliveryReceipts || []) for (const l of dr.lines || []) delivered.set(l.index, (delivered.get(l.index) || 0) + (Number(l.qty) || 0));
      const rest = (order.items || []).map((it, i) => drLine(it, i, (Number(it.quantity) || 0) - (delivered.get(i) || 0))).filter(l => l.qty > 0);
      await issueDeliveryReceipt(order, rest);
    }

    emitToOps('orderUpdated', order);
    if (status === 'Completed' && wasNotCompleted) alertBelowZero(req, order);
    // Push menuUpdated so CustomerMenu instantly re-fetches products and recomputes
    // stockAvailable - catches the moment an ingredient hits zero during service.
    if (status === 'Completed') menuUpdatedSoon();
    res.json({ success: true, order });
    if (status === 'Completed' && wasNotCompleted) maybePromoteWalkInClient(order);

  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    if (isTransientTxnError(error) && mayRetry && !res.headersSent) return true; // ask the caller to retry
    console.error("[ERP CRITICAL ERROR] Failed to process order:", error);
    captureError(req, error);
    if (!res.headersSent) res.status(500).json({ success: false, error: error.message });
  }
  return false;
};

// --- UNVOID (reverse a void) ---
// A void is never erased - it is REVERSED, which is also the correct accounting
// treatment: the original void entry stays in the ledger and a mirrored entry
// cancels it, so the audit trail shows both events.
//
// Rather than recompute recipes (which could drift if a product's BOM changed
// since the void), this mirrors the void's OWN trail: its journal entry is
// re-posted with debits and credits swapped, and each stock-card row it wrote is
// inverted. That guarantees the reversal is exactly equal and opposite.
app.post('/api/orders/:id/unvoid', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const adminName = req.user.name;
    const out = await withOptionalTransaction(mongoose, async (session) => {
      const order = await Order.findById(req.params.id).session(session ?? null);
      if (!order) throw Object.assign(new Error('Order not found'), { httpStatus: 404 });
      if (order.status !== 'Voided') {
        throw Object.assign(new Error('Only a voided order can be un-voided.'), { httpStatus: 400 });
      }
      // A removed opening balance was never a completed sale: it goes back to
      // being one, with nothing to mirror.
      if (/^opening balance removed/i.test(order.voidReason || '')) {   // stored in capitals
        order.status = OPENING_AR_STATUS; order.voidReason = ''; order.voidedBy = ''; order.voidedAt = null;
        await order.save({ session });
        return order;
      }
      // A later import holds the sale now: bringing this one back counts it twice.
      if (/^replaced by a re-import/i.test(order.voidReason || '')) {
        throw Object.assign(new Error('This sale was replaced by a newer import. Bringing it back would count it twice.'), { httpStatus: 409 });
      }
      // Refunds use the same status but a different flow; reversing one here
      // would leave the refund's cash movement stranded.
      if (String(order.voidReason || '').startsWith('REFUND:')) {
        throw Object.assign(new Error('Refunds cannot be un-voided. Re-enter the sale instead.'), { httpStatus: 400 });
      }

      const voidRef = mkRef('VOID', order.orderNumber);
      const unvoidRef = mkRef('UNVOID', order.orderNumber);
      const givenBack = new Map();
      for (const card of await StockCard.find({ reference: { $in: [voidRef, unvoidRef] } }).session(session ?? null).lean()) {
        givenBack.set(String(card.inventoryId), +((givenBack.get(String(card.inventoryId)) || 0) + (Number(card.qtyChange) || 0)).toFixed(6));
      }
      for (const [k, v] of givenBack) if (!v) givenBack.delete(k);

      // Same day-close and period guards the void itself respects: what took no
      // stock, or is backdated, changes no locked count.
      const orderDateStr = businessDateStr(order.createdAt);
      const eodRecord = await EODRecord.findOne({ dateString: orderDateStr }).session(session ?? null);
      if (eodRecord?.status === 'LOCKED' && !order.isBackdated && givenBack.size) {
        throw Object.assign(new Error(`EOD locked for ${orderDateStr}. Cannot un-void after the day is closed.`), { httpStatus: 403 });
      }
      const lock = await periodLockFor(order.createdAt);
      if (lock) {
        throw Object.assign(new Error(`Period ${lock.year}-${String(lock.month).padStart(2, '0')} is closed. Reopen it first.`), { httpStatus: 423 });
      }


      // What its voids put through and no un-void has taken back yet. Netted, so an
      // order voided again after an un-void can be put back again, and nothing is
      // ever reversed twice.
      const entries = await JournalEntry.find({ reference: { $in: [voidRef, unvoidRef] } }).session(session ?? null).lean();
      const lines = netLines(entries.flatMap(e => e.lines.map(l => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit || 0, credit: l.debit || 0 }))));
      if (entries.length && !lines.length && order.total > 0 && entries.some(e => e.reference === unvoidRef)) {
        throw Object.assign(new Error('This void has already been reversed.'), { httpStatus: 409 });
      }

      // 1. Post the mirror of it (debit and credit swapped).
      if (lines.length) {
        assertBalanced(lines, unvoidRef);
        const sum = (k) => +lines.reduce((t, l) => t + (l[k] || 0), 0).toFixed(2);
        await JournalEntry.create([{
          reference: unvoidRef,
          description: `UNVOID of ${voidRef} by ${adminName}`,
          lines, totalDebit: sum('debit'), totalCredit: sum('credit'),
        }], { session });
        const heldAgain = lines.filter(l => l.accountCode === '139000').reduce((t, l) => t + (l.credit || 0) - (l.debit || 0), 0);
        if (heldAgain > 0) order.costPosted = +((Number(order.costPosted) || 0) + heldAgain).toFixed(2);
      }

      // 2. Take back off the shelf the stock the void put there.
      for (const [invId, qty] of givenBack) {
        const inv = await Inventory.findById(invId).session(session ?? null);
        if (!inv) continue;
        inv.stockQty = +(inv.stockQty - qty).toFixed(6);
        await inv.save({ session });
        await StockCard.create([{
          inventoryId: inv._id, itemName: inv.itemName, type: 'Adjustment',
          reference: unvoidRef, qtyChange: -qty, balanceAfter: inv.stockQty,
          unitCost: inv.unitCost, remarks: `Un-voided order ${order.orderNumber}`,
        }], { session });
      }

      // 3. Restore the order.
      order.status = 'Completed';
      order.voidReason = '';
      order.voidedBy = '';
      order.voidedAt = null;
      // Mirror image of the void's own -1 delta - the order is back to counting
      // toward dashboard totals.
      await applyStatsDelta(order, 1, session);
      await syncTransferBooking(order, { session });
      await order.save({ session });
      return order;
    // Same retry budget/backoff as the other 5 applyStatsDelta call sites
    // (complete/void/partial-fulfill/drop-remaining/refund) - unvoid writes to
    // the same hot sharded TenantStats/ProductStats documents and was seeing
    // it exhaust withOptionalTransaction's default 3-immediate-retry budget
    // under the same contention the others were hardened against.
    }, { log, retries: STATS_RETRY_ATTEMPTS, retryDelayMs: statsRetryDelayMs });

    await logAudit(req, { action: 'unvoid', entity: 'Order', entityId: out._id, after: { orderNumber: out.orderNumber, by: adminName } });
    emitToMgr('erpUpdated');
    emitToOps('orderUpdated', out);
    res.json({ success: true, order: out });
  } catch (err) {
    if (err?.httpStatus) return res.status(err.httpStatus).json({ success: false, error: err.message });
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// --- 🚨 SAFE VOID & REFUND ENGINE 🚨 ---
// Retry wrapper: two transactions touching the same order/inventory documents can
// collide with a WriteConflict, which previously surfaced to the operator as a
// bare 500 on a VOID - a money action they then had to guess about. Mirrors the
// retry the restock route already does. Only retried when nothing has been sent
// yet, so a validation response is never re-sent.
// Voiding a completed sale reverses its books and its stock. It belongs to
// whoever holds "Void / delete orders" - the permission says so, and it is how
// an owner hands voids to a head barista or a manager. It used to be hard-wired
// to the superadmin, so granting that permission did nothing for a completed
// order. Un-voiding stays superadmin-only: it re-posts a sale someone reversed.
// ── MADE TAKE-OUT AFTER ALL ──────────────────────────────────────────────────
// POST /api/orders/:id/take-out  { lines?: [{ index, qty }] }
//
// A dine-in drink served in the bar's cups took no take-out packaging when the
// order was completed. The customer does not finish it and leaves with it: the
// cup, lid and straw it would have used come off the shelf NOW, for as many
// drinks as are named (all that are left, when none are). They are added to
// the order's stock moves - so a later void or refund gives them back too - and
// their cost is booked as cost of goods sold, dated today, when they were used.
app.post('/api/orders/:id/take-out', verifyToken, requireStaff, permitAny('pos.use', 'orders.manage'), async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  const stop = async (code, error) => { await session.abortTransaction(); session.endSession(); return res.status(code).json({ success: false, error }); };
  try {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) return stop(404, 'Order not found.');
    const order = await Order.findById(req.params.id).session(session);
    if (!order) return stop(404, 'Order not found.');
    if (order.status !== 'Completed') return stop(400, 'This order is not completed yet - switch "Bar cups" off on the order instead.');

    const wanted = Array.isArray(req.body?.lines)
      ? new Map(req.body.lines.map(l => [Number(l?.index), Math.floor(Number(l?.qty) || 0)]))
      : null;
    const reference = await mkSeqRef('TAKEOUT');
    const belowZeroMode = await readNegativeStockMode(Settings, session);
    const cards = [];
    const made = [];
    let cogs = 0;
    for (const [lineIndex, item] of order.items.entries()) {
      const left = Number(item.barCupQty) || 0;
      const packs = item.barCupPack || [];
      if (!(left > 0) || !packs.length) continue;
      const n = wanted ? Math.min(left, wanted.get(lineIndex) || 0) : left;
      if (!(n > 0)) continue;
      for (const p of packs) {
        const deductQty = roundQty((Number(p.qty) || 0) * n);
        if (!(deductQty > 0) || !mongoose.Types.ObjectId.isValid(String(p.invId))) continue;
        const inv = await Inventory.findOneAndUpdate(
          saleStockFilter(p.invId, deductQty, belowZeroMode),
          { $inc: { stockQty: -deductQty } },
          { session, returnDocument: 'after' },
        );
        if (!inv) return stop(400, `Not enough ${p.name || 'take-out packaging'} in stock to make this take-out.${blockedNote(belowZeroMode)}`);
        if (inv.expiryBatches?.length > 0) {
          const r = consumeBatches(inv.expiryBatches, deductQty);
          inv.expiryBatches = r.batches; inv.expiryDate = soonestExpiry(r.batches);
          await inv.save({ session });
        }
        cards.push({
          inventoryId: inv._id, itemName: inv.itemName, type: 'Sale', reference,
          qtyChange: -deductQty, balanceAfter: inv.stockQty, unitCost: inv.unitCost || 0, lineIndex,
          remarks: `Made take-out (${item.name}) - ${order.orderNumber}`,
        });
        cogs += (inv.unitCost || 0) * deductQty;
      }
      item.barCupQty = left - n;
      made.push({ index: lineIndex, name: item.name, qty: n });
    }
    // Nothing on the shelf to take: the drinks were already in take-out cups
    // (bar cups off), or the products have no take-out packaging set up. The
    // customer is still leaving with them - that is recorded, and nothing in
    // stock or the books moves, because nothing more was used.
    if (!made.length) {
      const stillInBarCups = order.items.some(it => (Number(it.barCupQty) || 0) > 0);
      if (stillInBarCups) return stop(400, 'Tick the drinks that are being taken out.');
      // Only a dine-in order can be taken out afterwards; a take-out or delivery
      // order already left with its cups.
      const NOT_DINE_IN = ['Takeout', 'Grab Delivery', 'Foodpanda', 'Manual Delivery', 'Pickup', 'Lalamove'];
      if (order.serviceMode === 'take-out' || NOT_DINE_IN.includes(order.table)) return stop(400, 'This was already a take-out order.');
      if (order.takenOutAt) return stop(409, 'This order was already marked as taken out.');
      order.takenOutAt = new Date();
      order.takenOutBy = req.user?.name || '';
      await order.save({ session });
      await session.commitTransaction();
      session.endSession();
      try { await logAudit(req, { action: 'take-out', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, recordOnly: true } }); } catch (err) { captureError(req, err); }
      emitToOps('orderUpdated', order);
      return res.json({
        success: true, order, made: [], cost: 0, recordOnly: true,
        note: order.useBarCups
          ? 'Marked as taken out. These drinks have no take-out cup set up in Menu Setup, so nothing was taken from stock.'
          : 'Marked as taken out. They were already in take-out cups, so nothing more was taken from stock.',
      });
    }

    const takeOutBelowZero = [];
    for (const c of cards) flagBelowZero(c, takeOutBelowZero);
    if (cards.length) await StockCard.insertMany(cards, { session });
    if (!order.takenOutAt) { order.takenOutAt = new Date(); order.takenOutBy = req.user?.name || ''; }
    order.stockMoves = [...(order.stockMoves || []).map(m => (m.toObject ? m.toObject() : m)), ...stockMovesFrom(cards)];
    order.markModified('items');
    if (takeOutBelowZero.length) order.belowZeroItems = [...(order.belowZeroItems || []).filter(x => !takeOutBelowZero.some(r => r.invId === x.invId)), ...takeOutBelowZero];
    await order.save({ session });

    cogs = +cogs.toFixed(2);
    if (cogs > 0) {
      await JournalEntry.create([{
        reference,
        description: `Take-out packaging for ${order.orderNumber} (served dine-in, taken out after)`,
        lines: [
          { accountCode: '510000', accountName: 'Cost of Goods Sold', debit: cogs, credit: 0 },
          { accountCode: '130000', accountName: 'Inventory Asset', debit: 0, credit: cogs },
        ],
        totalDebit: cogs, totalCredit: cogs,
      }], { session });
    }
    await session.commitTransaction();
    session.endSession();
    try { await logAudit(req, { action: 'take-out', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, made, cost: cogs } }); } catch (err) { captureError(req, err); }
    emitToOps('orderUpdated', order);
    if (cogs > 0) emitToMgr('erpUpdated');
    alertBelowZero(req, order, takeOutBelowZero);
    res.json({ success: true, order, made, cost: cogs });
  } catch (err) {
    try { await session.abortTransaction(); } catch { /* already ended */ }
    session.endSession();
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/orders/:id/void', verifyToken, requireStaff, permit('orders.delete'), async (req, res) => {
  await runWithStatsRetry(voidOrderOnce, req, res);
});

// Superadmin only.
// ── VOID FROM ACCOUNTS RECEIVABLE ────────────────────────────────────────────
// Removing a row that should not be there - a duplicate. What that means
// depends on what the row is, so it is worked out first and shown (GET) before
// anything is done (POST):
//   sale      a real sale entry: its money, stock and cost are reversed
//   paid      a backdated sale whose money already went into the bank, a wallet
//             or checks. Nothing is owed on it, and voiding it takes a real
//             payment out of that account - only right if the SALE is a
//             duplicate, so it has to be confirmed
//   opening   a carried-in invoice: it posted nothing (the opening Accounts
//             Receivable holds the total), so it is only taken off the list
const receivableToVoid = async (req, order) => {
  const refuse = (error) => ({ ok: false, error });
  if (!isReceivableStatus(order.status)) return refuse(`${order.orderNumber} is ${order.status} - it is no longer a receivable.`);
  if (order.arSettled) return refuse(`${order.orderNumber} is already settled. Reverse its collection first.`);
  if ((order.arPayments || []).length || (order.reservationDeposits || []).length) return refuse(`${order.orderNumber} has money collected on it. Reverse that first - voiding it would leave the payment with no invoice.`);
  const base = { ok: true, orderNumber: order.orderNumber, customer: order.customerName || '', total: order.total, date: order.createdAt };
  // Same customer, same amount, still owed: what it may be a duplicate of.
  const twins = await Order.find({
    businessType: BUSINESS_TYPE, ...tenantScope(req), _id: { $ne: order._id }, total: order.total,
    customerName: { $regex: `^${String(order.customerName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
    status: { $nin: ['Voided', 'Cancelled', 'Refunded'] },
  }, { orderNumber: 1, createdAt: 1, paymentMethod: 1, arSettled: 1 }).sort({ createdAt: -1 }).limit(10).lean();
  base.twins = twins.map(t => ({ orderNumber: t.orderNumber, date: t.createdAt, paymentMethod: t.paymentMethod, settled: !!t.arSettled }));
  if (order.status !== 'Completed') return { ...base, kind: 'opening' };
  const lock = await periodLockFor(order.createdAt);
  if (lock) return refuse(`${lock.year}-${String(lock.month).padStart(2, '0')} is closed. Reopen it first, or refund the order instead - a refund is booked today.`);
  const noStock = await tookNoStock(StockCard, order);
  const eod = await EODRecord.findOne({ dateString: businessDateStr(order.createdAt) }).lean();
  if (eod?.status === 'LOCKED' && !noStock) return refuse(`The stock count of ${businessDateStr(order.createdAt)} is locked and this sale took stock. Refund it instead.`);
  const landed = await saleMoney(JournalEntry, order);
  const paid = landed.filter(a => !a.code.startsWith('12'));
  return { ...base, kind: paid.length ? 'paid' : 'sale', accounts: paid, stockBack: !noStock };
};
// What was voided that had been a receivable, newest first, to put back a misclick.
app.get('/api/finance/ar-voided', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // all=1 is for printing: everything that matches, up to a limit it reports.
    const all = req.query.all === '1'; const page = all ? 1 : Math.max(1, parseInt(req.query.page, 10) || 1); const SIZE = all ? 5000 : 25;
    const match = {
      businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Voided', isComplimentary: { $ne: true },
      voidReason: { $not: /^(REFUND:|replaced by a re-import)/i },
      $and: [
        { $or: [{ paymentMethod: { $ne: 'Cash' } }, { voidReason: /^(removed from a\/r|opening balance removed)/i }] },
        ...(q ? [{ $or: ['customerName', 'orderNumber', 'billingNumber', 'importRef'].map(k => ({ [k]: { $regex: q, $options: 'i' } })) }] : []),
      ],
    };
    const [rows, total] = await Promise.all([
      Order.find(match, { orderNumber: 1, billingNumber: 1, importRef: 1, customerName: 1, total: 1, paymentMethod: 1, createdAt: 1, voidedAt: 1, voidedBy: 1, voidReason: 1, paidAtSale: 1, clientId: 1, clientAccountId: 1 }).sort({ voidedAt: -1, _id: -1 }).skip((page - 1) * SIZE).limit(SIZE).lean(),
      Order.countDocuments(match),
    ]);
    const refs = [...new Set(rows.flatMap(o => [o.clientAccountId, o.clientId]).filter(v => v && mongoose.Types.ObjectId.isValid(v)).map(String))];
    const accounts = new Map((refs.length ? await ClientAccount.find({ _id: { $in: refs } }, { name: 1, clientCode: 1 }).lean() : []).map(c => [String(c._id), { _id: String(c._id), name: c.name, clientCode: c.clientCode || '' }]));
    res.json({ success: true, total, page, pages: Math.max(1, Math.ceil(total / SIZE)), rows: rows.map(o => ({ ...o, account: accounts.get(String(o.clientAccountId || '')) || accounts.get(String(o.clientId || '')) || null, opening: /^opening balance removed/i.test(o.voidReason || ''), reason: String(o.voidReason || '').replace(/^(removed from a\/r|opening balance removed): */i, '') })) });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});
app.get('/api/orders/:id/void-receivable', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const order = mongoose.Types.ObjectId.isValid(req.params.id) && await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).lean();
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    const plan = await receivableToVoid(req, order);
    if (!plan.ok) return res.status(409).json({ success: false, error: plan.error });
    res.json({ success: true, ...plan });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});
app.post('/api/orders/:id/void-receivable', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const note = String(req.body?.reason || '').trim().slice(0, 300);
    if (!note) return res.status(400).json({ success: false, error: 'A reason is required.' });
    const order = mongoose.Types.ObjectId.isValid(req.params.id) && await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).lean();
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    const plan = await receivableToVoid(req, order);
    if (!plan.ok) return res.status(409).json({ success: false, error: plan.error });
    if (plan.kind === 'paid' && req.body?.confirmPaid !== true) {
      return res.status(409).json({ success: false, needsConfirm: 'paid', error: `${order.orderNumber} is already paid into ${plan.accounts.map(a => a.name).join(', ')}. Void it only if the sale itself is a duplicate.` });
    }
    if (plan.kind === 'opening') {
      // Conditional on nothing having been collected since it was read.
      const done = await Order.findOneAndUpdate(
        { _id: order._id, status: order.status, arSettled: { $ne: true }, 'arPayments.0': { $exists: false } },
        { $set: { status: 'Voided', voidReason: `Opening balance removed: ${note}`, voidedBy: req.user?.name || '', voidedAt: new Date() } },
        { returnDocument: 'after' });
      if (!done) return res.status(409).json({ success: false, error: 'It changed while you were looking at it - refresh and try again.' });
      await logAudit(req, { action: 'void', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, reason: note, from: 'Accounts Receivable (opening balance)', amount: order.total, voidedBy: req.user?.name } });
      emitToMgr('erpUpdated');
      return res.json({ success: true, kind: plan.kind, order: done });
    }
    req.body = { reason: 'Restock' };
    req.voidNote = note;
    req.voidTookNoStock = !plan.stockBack;
    await runWithStatsRetry(voidOrderOnce, req, res);
  } catch (err) { if (!res.headersSent) (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Every product an order touches, in ONE query. Void, refund and exchange
// used to look each line's product up separately inside the transaction -
// one round trip per line, holding the transaction (and its locks) open the
// whole time. An id that is not a valid ObjectId is simply absent, as a
// deleted product already was.
const loadProductsById = async (ids, session) => {
  const valid = [...new Set((ids || []).map(String).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const docs = valid.length ? await Product.find({ _id: { $in: valid } }).populate('modifierGroups').session(session ?? null) : [];
  return new Map(docs.map((p) => [String(p._id), p]));
};

const voidOrderOnce = async (req, res, mayRetry) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { reason } = req.body; // 'Restock' or 'Spoilage'
    // Extract admin name securely from the JWT token, NOT the request body
    const adminName = req.user.name; 
    
    const order = await Order.findById(req.params.id).session(session);
    
    if (!order) {
        await session.abortTransaction(); session.endSession();
        return res.status(404).json({ success: false, error: 'Order not found' });
    }
    if (order.status !== 'Completed') {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: 'Only completed orders can be voided.' });
    }

    // A closed day's sale, or a backdated one: voiding it changes figures already
    // reported and can remove a receivable, so it is the superadmin's alone.
    // Everyone else with the void permission voids the open day's orders.
    if (isPastSale(order) && req.user?.role !== 'superadmin') {
      await session.abortTransaction(); session.endSession();
      return res.status(403).json({ success: false, error: 'Only the superadmin can void a past or backdated sale. Please ask them.' });
    }
    const orderDateStr = businessDateStr(order.createdAt);
    const eodRecord = await EODRecord.findOne({ dateString: orderDateStr }).session(session);
    // (A void from A/R of a sale that took no stock changes no count. Nor does a
    // backdated one's: it was entered after that day's count, and whatever stock
    // it took comes back on a stock card dated today.)
    if (eodRecord?.status === 'LOCKED' && !req.voidTookNoStock && !order.isBackdated) {
      await session.abortTransaction(); session.endSession();
      return res.status(403).json({ success: false, error: `EOD locked for ${orderDateStr}. Cannot void after day is closed.` });
    }

    // From A/R: money collected since the row was read stops it here, inside the
    // same transaction.
    // Any void, not only one from A/R: voiding a sale with money collected on it
    // reversed the whole sale and left that payment as negative A/R.
    if (!order.arSettled && (order.arPayments || []).some((p) => !p.reversed && !p.voided && Number(p.amount) > 0)) {
      await session.abortTransaction(); session.endSession();
      return res.status(409).json({ success: false, error: `${order.orderNumber} has a payment collected on it. Reverse that first - voiding it would leave the payment with no invoice.` });
    }
    // Reject voids on already-settled A/R orders - would orphan a paired entry.
    // Operator must reverse the settlement manually first (or use full refund flow).
    if (order.arSettled) {
      await session.abortTransaction();
      session.endSession();
      return res.status(403).json({ success: false, error: 'Cannot void an A/R-settled order. Reverse the settlement first or contact superadmin.' });
    }

    // Route the credit to the same cash/AR account the original entry debited.
    const _cashAcct = debitAccountFor(order.paymentMethod);
    const cashAccount = _cashAcct.code;
    const cashAccountName = _cashAcct.name;

    let lines = [];
    // Part of it may have been refunded already: that part is undone, so only
    // the rest is voided (lib/voidAfterRefund.js). Read before anything moves,
    // because it refuses an order it cannot undo exactly.
    const partRefunded = partlyReturned(order);
    const remaining = unrefundedLines(order);
    const undone = await refundsTurnedAround(JournalEntry, order, session);
    // A sale costed from a figure alone (a backdated or imported sale that took
    // no stock - account 139000) gives that cost back the way it was booked;
    // there are no stock moves to return it through.
    // (all of it, unless a refund was made with stock left as it was).
    const heldCost = partRefunded ? waitingCostOf(order, remaining) : Math.round((Number(order.costPosted) || 0) * 100) / 100;
    if (heldCost > 0) {
      lines.push({ accountCode: '139000', accountName: 'Cost of Sales Awaiting Stock Count', debit: heldCost, credit: 0 });
      lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: heldCost });
      order.costPosted = +((Number(order.costPosted) || 0) - heldCost).toFixed(2);
    }
    // Non-VAT: gross receipts = net collected + discount (no VAT separation)
    const grossSalesAmount = order.total + (order.discount || 0);

    if (!order.isComplimentary) {
      const feeVatOnSale = deliveryFeeVat(order);
      const feeGross = +((order.deliveryFee || 0) + (order.isVatInclusive === false ? feeVatOnSale : 0)).toFixed(2);
      const saleGross = +(grossSalesAmount - feeGross).toFixed(2);
      if (feeGross > 0) {
        lines.push({ accountCode: '420000', accountName: 'Service Sales', debit: +(feeGross - feeVatOnSale).toFixed(2), credit: 0 });
        if (feeVatOnSale > 0) lines.push({ accountCode: OUTPUT_VAT.code, accountName: OUTPUT_VAT.name, debit: feeVatOnSale, credit: 0 });
      }
      lines.push(...saleRevenueLines({ gross: saleGross, vatAmount: +((order.vatAmount || 0) - feeVatOnSale).toFixed(2), side: 'debit' }));
      const voidParts = (order.payments || []).filter(p => Number(p.amount) > 0);
      const partsTotal = Math.round(voidParts.reduce((sum, p) => sum + Number(p.amount), 0) * 100) / 100;
      const landed = await saleMoney(JournalEntry, order, session);
      if (landed.length) {
        for (const a of spread(order.total, landed)) lines.push({ accountCode: a.code, accountName: a.name, debit: 0, credit: a.amount });
      } else if (voidParts.length >= 2 && Math.abs(partsTotal - order.total) < 0.011) {
        // A split sale debited one account per part; reverse it the same way.
        const byAcct = new Map();
        for (const p of voidParts) {
          const a = debitAccountFor(p.method);
          const row = byAcct.get(a.code) || { accountCode: a.code, accountName: a.name, debit: 0, credit: 0 };
          row.credit = Math.round((row.credit + Number(p.amount)) * 100) / 100;
          byAcct.set(a.code, row);
        }
        lines.push(...byAcct.values());
      } else {
        lines.push({ accountCode: cashAccount, accountName: cashAccountName, debit: 0, credit: order.total });
      }
      if (order.discount > 0) lines.push({ accountCode: '430000', accountName: 'Sales Discounts', debit: 0, credit: order.discount });
    } else {
      // Reverse the complimentary revenue recognition: DR 4000 / CR 5300 at selling price
      const sellingPrice = order.subtotal || 0;
      if (sellingPrice > 0) {
        lines.push({ accountCode: '410000', accountName: 'Sales Revenue', debit: sellingPrice, credit: 0 });
        lines.push({ accountCode: '540000', accountName: 'Complimentary Expense', debit: 0, credit: sellingPrice });
      }
    }

    let totalCogs = 0;
    if (hasStockMoves(order)) {
      // Give back exactly what the sale took, at the cost it was taken at - less
      // what a refund already settled.
      const moves = partRefunded ? movesToReturn(order, remaining) : movesToReturn(order);
      totalCogs = reason === 'Restock'
        ? await restoreStockMoves(moves, { session, reference: mkRef('VOID', order.orderNumber), remarks: `Voided (${reason})` })
        : +moves.reduce((sum, m) => sum + m.value, 0).toFixed(2);
    } else if (!(await tookNoStock(StockCard, order, session))) {
      // An order from before stock moves were recorded: rebuilt from the recipe.
      const voidProducts = await loadProductsById(order.items.map(i => i.productId), session);
      for (const { item, qty: leftQty } of remaining) {
        let product = voidProducts.get(String(item.productId)) || null;
        if (!product) continue;

        let recipeToUse = product.baseRecipe || [];
        const sizeMatch = item.name.match(/\(([^)]+)\)$/);
        if (sizeMatch) {
          const sizeObj = product.sizes?.find(s => sameName(s.name, sizeMatch[1]));
          if (sizeObj && sizeObj.recipe?.length > 0) recipeToUse = sizeObj.recipe;
        }

        // LOGISTICS 1:1 FALLBACK - mirror the sale: reverse the linked stocked good.
        if (!recipeToUse.some(r => r.invId)) {
          const linkInv = await resolveLinkedInventory(product, item.productCode, session);
          if (linkInv) {
            const qtyUsed = leftQty * baseUnitsPerSale(product, linkInv);
            if (reason === 'Restock') {
              const restored = await Inventory.findOneAndUpdate(
                { _id: linkInv._id }, { $inc: { stockQty: qtyUsed } }, { session, returnDocument: 'after' }
              );
              if (restored) {
                totalCogs += (restored.unitCost * qtyUsed);
                await StockCard.create([{
                  inventoryId: restored._id, itemName: restored.itemName, type: 'Adjustment',
                  reference: mkRef('VOID', order.orderNumber), qtyChange: qtyUsed, balanceAfter: restored.stockQty, remarks: `Voided (${reason})`
                }], { session });
              }
            } else {
              totalCogs += (linkInv.unitCost * qtyUsed);
            }
          }
        }

        for (const ing of recipeToUse) {
          const invId = await resolveIngInvId(ing, session);
          if (!invId) continue;
          const qtyUsed = ing.qty * leftQty;

          if (reason === 'Restock') {
            const restored = await Inventory.findOneAndUpdate(
              { _id: invId },
              { $inc: { stockQty: qtyUsed } },
              { session, returnDocument: 'after' }
            );
            if (!restored) continue;
            totalCogs += (restored.unitCost * qtyUsed);
            await StockCard.create([{
              inventoryId: restored._id, itemName: restored.itemName, type: 'Adjustment',
              reference: mkRef('VOID', order.orderNumber), qtyChange: qtyUsed, balanceAfter: restored.stockQty, remarks: `Voided (${reason})`
            }], { session });
          } else {
            const invItem = await Inventory.findById(invId).session(session);
            if (invItem) totalCogs += (invItem.unitCost * qtyUsed);
          }
        }

        for (const selectedAddOn of (item.selectedAddOns || [])) {
          // Resolve recipe from product add-on OR modifier-group option (symmetric with sale deduction)
          const resolvedRecipe = await resolveAddOnRecipe(product, selectedAddOn.name, session);
          if (!resolvedRecipe?.length) continue;
          for (const ing of resolvedRecipe) {
            const invId = await resolveIngInvId(ing, session);
            if (!invId) continue;
            const qtyUsed = ing.qty * leftQty;
            if (reason === 'Restock') {
              const restored = await Inventory.findOneAndUpdate(
                { _id: invId },
                { $inc: { stockQty: qtyUsed } },
                { session, returnDocument: 'after' }
              );
              if (!restored) continue;
              totalCogs += (restored.unitCost * qtyUsed);
              await StockCard.create([{
                inventoryId: restored._id, itemName: restored.itemName, type: 'Adjustment',
                reference: mkRef('VOID', order.orderNumber), qtyChange: qtyUsed, balanceAfter: restored.stockQty,
                remarks: `Voided Add-on (${selectedAddOn.name}) (${reason})`
              }], { session });
            } else {
              const invItem = await Inventory.findById(invId).session(session);
              if (invItem) totalCogs += (invItem.unitCost * qtyUsed);
            }
          }
        }
      }
    }

    if (totalCogs > 0) {
      if (reason === 'Restock') {
        lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: totalCogs, credit: 0 });
        lines.push({
          accountCode: '510000',
          accountName: 'Cost of Goods Sold',
          debit: 0, credit: totalCogs
        });
      } else if (reason === 'Spoilage' && !order.isComplimentary) {
        lines.push({ accountCode: '535000', accountName: 'Spoilage, Variance & Waste Expense', debit: totalCogs, credit: 0 });
        lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: totalCogs });
      }
      // Complimentary + Spoilage: cost already expensed at completion, inventory gone, no reversal
    }

    if (undone.length) lines = netLines([...lines, ...undone]);
    const totalDebit = lines.reduce((sum, line) => sum + line.debit, 0);
    const totalCredit = lines.reduce((sum, line) => sum + line.credit, 0);
    if (totalDebit > 0 && Math.abs(totalDebit - totalCredit) > 0.01) {
      throw new Error(`Journal imbalance on ${mkRef('VOID', order.orderNumber)}: DR=${totalDebit.toFixed(2)} CR=${totalCredit.toFixed(2)}`);
    }

    // If totalDebit/Credit is 0, it means the item had no BOM and wasn't complimentary. We still log the order status change.
    if (totalDebit > 0) {
        await JournalEntry.create([{ 
        reference: mkRef('VOID', order.orderNumber), 
        description: `VOID (${reason}) by ${adminName}`, 
        lines, totalDebit, totalCredit 
        }], { session });
    }

    // The order stops counting toward dashboard totals the moment it stops
    // being 'Completed' - reverse it with the order's pre-void snapshot
    // (total/subtotal/items are untouched by voiding).
    await applyStatsDelta(order, -1, session);

    order.status = 'Voided';
    order.voidReason = req.voidNote ? `Removed from A/R: ${req.voidNote}` : reason;
    // Attribution: stamp who actually voided the order - NOT the original cashier
    // (which for a client-portal order is the client's username, misleading on
    // audit reports). Captured from the verified JWT, not request body.
    order.voidedBy = adminName;
    order.voidedAt = new Date();
    await syncTransferBooking(order, { session });
    await order.save({ session });
    await logAudit(req, { action: 'void', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, reason: req.voidNote || reason, ...(req.voidNote ? { from: 'Accounts Receivable', amount: order.total } : {}), voidedBy: adminName } });
    
    await session.commitTransaction();
    session.endSession();

    emitToMgr('erpUpdated');
    emitToOps('orderUpdated', order);
    res.json({ success: true, order });

  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    if (isTransientTxnError(error) && mayRetry && !res.headersSent) return true;   // ask the caller to retry
    if (error?.httpStatus) return void (!res.headersSent && res.status(error.httpStatus).json({ success: false, error: error.message }));
    console.error("Void Error:", error);
    captureError(req, error);
    if (!res.headersSent) res.status(500).json({ success: false, error: error.message });
  }
  return false;
};

// Needs orders.delete, not orders.manage: closing the day cancels every
// unfinished order, paid ones included - the same power as deleting a paid
// order, so it takes the same permission. (The midnight auto-close runs on the
// server and is unaffected; the button for this is on a superadmin-only screen.)
app.post('/api/orders/archive', verifyToken, requireStaff, permit('orders.delete'), async (req, res) => {
  try {
    // Cancels what was never paid or sent, archives what is done; a sent order
    // carries over (lib/dayClose.js).
    await closeDayOrders(Order, { by: req.user?.name || 'EOD Sweep', keepPending: BUSINESS_TYPE === 'log', onError: (err) => captureError(req, err) });
    try { await ctx.syncAllOrderHolds?.(); } catch (err) { captureError(req, err); }

    emitToAll('ordersArchived');
    res.json({ success: true });
  } catch (error) {
    console.error("Archive Error:", error);
    captureError(req, error);
    res.status(500).json({ success: false });
  }
});

// ============================================================
// A/R SETTLEMENT - record a collection against a receivable
// Handles both the delivery-partner payout case (Grab / Foodpanda / Manual
// Delivery) and ordinary on-account client collections.
//
// PARTIAL BY DESIGN: paying 1,500 against a 1,700 invoice posts 1,500 and
// leaves 200 outstanding - the order only flips arSettled once the running
// arPaidAmount reaches the face total. Each collection also records two dates
// that are genuinely different in practice:
//   collectionDate - when the money left the client's hands
//   depositDate    - when it landed in the bank/fund being debited
// The journal entry is dated on the deposit date, because that is when the
// asset account actually moved.
// ============================================================
// ── CORRECT A COLLECTION'S DATES (owner) ────────────────────────────────────
// The day money was collected, or banked, typed wrong. The collection's own
// journal entry moves with its collection date, so the books and the list
// agree - unless that day's period is closed, which this does not reopen.
// Body: { collectionDate?, depositDate? (null = not banked yet) }
app.patch('/api/orders/:id/ar-payments/:paymentId/dates', verifyToken, requireStaff, async (req, res) => {
  try {
    if (String(req.user?.role || '').toLowerCase() !== 'superadmin') return res.status(403).json({ success: false, error: 'Only the owner can change collection dates.' });
    const order = await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    const pay = (order.arPayments || []).find(p => String(p._id) === String(req.params.paymentId));
    if (!pay) return res.status(404).json({ success: false, error: 'Collection not found.' });
    const parse = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; };
    const before = { collectionDate: pay.collectionDate || pay.createdAt, depositDate: pay.depositDate || null };
    let collected = before.collectionDate;
    if (req.body?.collectionDate) {
      collected = parse(req.body.collectionDate);
      if (!collected) return res.status(400).json({ success: false, error: 'Invalid collection date.' });
      if (collected > new Date()) return res.status(400).json({ success: false, error: 'A collection cannot be dated in the future.' });
    }
    let deposited = before.depositDate;
    if (req.body?.depositDate !== undefined) {
      deposited = req.body.depositDate ? parse(req.body.depositDate) : null;
      if (req.body.depositDate && !deposited) return res.status(400).json({ success: false, error: 'Invalid deposit date.' });
      if (deposited && deposited < new Date(new Date(collected).setHours(0, 0, 0, 0))) return res.status(400).json({ success: false, error: 'Money cannot be banked before it was collected.' });
    }
    // Neither the old day nor the new one may be in a closed period.
    for (const d of [before.collectionDate, collected]) {
      const lock = d && await periodLockFor(new Date(d));
      if (lock) return res.status(409).json({ success: false, error: `That is in a closed period (${lock.label || lock.period || 'closed'}). Reopen it first.` });
    }
    // The books are append-only: the collection's entry is not edited. It is
    // reversed on its old day and posted again on the new one, and the
    // collection then points at the new entry (a bounce reverses that one).
    const moved = String(new Date(collected).toDateString()) !== String(new Date(before.collectionDate).toDateString());
    if (pay.journalRef && moved) {
      const original = await JournalEntry.findOne({ reference: pay.journalRef }).lean();
      if (original) {
        const flip = (original.lines || []).map(l => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit || 0, credit: l.debit || 0 }));
        const same = (original.lines || []).map(l => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.debit || 0, credit: l.credit || 0 }));
        const tag = Date.now().toString(36).toUpperCase();
        const newRef = `${pay.journalRef}-RD${tag}`;
        await JournalEntry.create([
          { reference: `${pay.journalRef}-RDREV${tag}`, date: original.date, description: `Date corrected: reverses ${pay.journalRef} (${order.orderNumber})`, lines: flip, totalDebit: original.totalCredit, totalCredit: original.totalDebit },
          { reference: newRef, date: collected, description: `${original.description || 'A/R collection'} (date corrected)`, lines: same, totalDebit: original.totalDebit, totalCredit: original.totalCredit },
        ]);
        pay.journalRef = newRef;
      }
    }
    pay.collectionDate = collected;
    pay.depositDate = deposited;
    order.markModified('arPayments');
    await order.save();
    await logAudit(req, { action: 'update', entity: 'Order', entityId: order._id, before, after: { collectionDate: collected, depositDate: deposited, orderNumber: order.orderNumber, paymentId: String(pay._id) } });
    res.json({ success: true });
  } catch (err) {
    captureError(req, err);
    res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
  }
});

// ── DELETE A COLLECTION ─────────────────────────────────────────────────────
// The owner takes back a collection recorded by mistake. The sale itself is
// not touched: it simply owes that amount again (unsettled). The books are
// append-only, so the collection's entry is reversed on its own day; an
// overpayment it put on the client's credit comes back off, and client credit
// it used goes back to the client. A check already deposited or cleared has
// moved on to the bank, so it is bounced instead, not deleted.
app.delete('/api/orders/:id/ar-payments/:paymentId', verifyToken, requireStaff, atomic(mongoose, async (req, res) => {
  try {
    if (String(req.user?.role || '').toLowerCase() !== 'superadmin') return res.status(403).json({ success: false, error: 'Only the owner can delete a collection.' });
    const order = await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    const pay = (order.arPayments || []).find(p => String(p._id) === String(req.params.paymentId));
    if (!pay) return res.status(404).json({ success: false, error: 'Collection not found.' });
    if (pay.checkStatus === 'Bounced') return res.status(400).json({ success: false, error: 'This check bounced, so the collection is already reversed.' });
    if (['Deposited', 'Cleared'].includes(pay.checkStatus)) return res.status(400).json({ success: false, error: `This check is already ${pay.checkStatus.toLowerCase()}. Bounce it in the check register instead.` });
    const amt = Math.round((Number(pay.amount) || 0) * 100) / 100;
    const original = pay.journalRef ? await JournalEntry.findOne({ reference: pay.journalRef }).lean() : null;
    const when = original?.date || pay.collectionDate || pay.createdAt || new Date();
    const lock = await periodLockFor(new Date(when));
    if (lock) return res.status(409).json({ success: false, error: `That collection is in a closed period (${lock.label || lock.period || 'closed'}). Reopen it first.` });

    const client = order.clientId ? await ClientAccount.findOne({ _id: order.clientId, ...tenantScope(req) }) : null;
    const overpaid = Math.round(((original?.lines || []).filter(l => l.accountCode === '260100').reduce((t, l) => t + (Number(l.credit) || 0), 0)) * 100) / 100;
    if (overpaid > 0) {
      if (!client) return res.status(400).json({ success: false, error: 'The overpayment on this collection was credited to a client account that no longer exists.' });
      if ((Number(client.creditBalance) || 0) + 0.005 < overpaid) return res.status(400).json({ success: false, error: `₱${overpaid.toFixed(2)} of this collection went to the client's credit and has since been used. Undo that first.` });
    }

    if (original) {
      const flip = (original.lines || []).map(l => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.credit || 0, credit: l.debit || 0 }));
      await JournalEntry.create([{
        reference: `${pay.journalRef}-DEL${Date.now().toString(36).toUpperCase()}`, date: original.date,
        description: `Collection deleted: reverses ${pay.journalRef} (${order.orderNumber})`,
        lines: flip, totalDebit: original.totalCredit, totalCredit: original.totalDebit,
      }]);
    }
    if (client && (overpaid > 0 || pay.paymentMethod === 'Client Credit')) {
      const back = pay.paymentMethod === 'Client Credit' ? amt : -overpaid;
      client.creditBalance = Math.round(((Number(client.creditBalance) || 0) + back) * 100) / 100;
      client.creditHistory.push({ type: back > 0 ? 'restored' : 'reversed', amount: Math.abs(back), orderId: order._id, orderNumber: order.orderNumber, reference: pay.journalRef || '', note: 'Collection deleted', by: req.user?.name || '' });
      await client.save();
    }

    const before = { amount: amt, paymentMethod: pay.paymentMethod, referenceNumber: pay.referenceNumber, collectionDate: pay.collectionDate, checkNumber: pay.checkNumber };
    order.arPayments = (order.arPayments || []).filter(p => String(p._id) !== String(pay._id));
    order.arPaidAmount = Math.max(0, Math.round(((Number(order.arPaidAmount) || 0) - amt) * 100) / 100);
    order.arSettled = isFullySettled(order);
    order.arSettledAmount = order.arPaidAmount;
    if (!order.arSettled) order.arSettledAt = null;
    order.markModified('arPayments');
    await order.save();
    await logAudit(req, { action: 'delete-collection', entity: 'Order', entityId: order.orderNumber, before, after: { paidAfter: order.arPaidAmount, balance: arBalance(order), reopened: !order.arSettled } });
    emitToMgr?.('erpUpdated');
    res.json({ success: true, balance: arBalance(order), reopened: !order.arSettled });
  } catch (err) {
    captureError(req, err);
    res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
  }
}));

// ── RESERVATION DEPOSIT ─────────────────────────────────────────────────────
// Money taken now for an order booked for a later day. It is not a sale yet:
// DR cash (or bank, e-wallet...) / CR 260200 Customer Advances / Deposits.
// When the reservation is rung up the deposit is used first; if it is called
// off the deposit is given back (PUT /api/orders/:id, status Cancelled).
app.post('/api/orders/:id/reservation-deposit', verifyToken, requireStaff, requirePermission('pos.use'), atomic(mongoose, async (req, res) => {
  const session = req.mongoSession;
  try {
    const order = await Order.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).session(session);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (order.status !== 'Reserved') return res.status(400).json({ success: false, error: 'A deposit is taken on a reserved order only.' });
    const amount = Math.round((Number(req.body?.amount) || 0) * 100) / 100;
    if (!(amount > 0)) return res.status(400).json({ success: false, error: 'Enter the deposit amount.' });
    const left = Math.round(((order.total || 0) - (order.depositRemaining || 0)) * 100) / 100;
    if (amount - left > 0.005) return res.status(400).json({ success: false, error: `That is more than is left to pay on this reservation (₱${left.toFixed(2)}).` });
    const method = String(req.body?.paymentMethod || 'Cash').trim().slice(0, 40) || 'Cash';
    const reference = String(req.body?.reference || '').trim().slice(0, 80);
    const acct = debitAccountFor(method);
    { const noRef = missingReference({ accountCode: acct.code, method, reference }); if (noRef) return res.status(400).json({ success: false, error: noRef }); }
    const journalRef = await mkSeqRef('RSV');
    const lines = [
      { accountCode: acct.code, accountName: acct.name, debit: amount, credit: 0 },
      { accountCode: '260200', accountName: 'Customer Advances / Deposits', debit: 0, credit: amount },
    ];
    await JournalEntry.create([{ reference: journalRef, date: new Date(), description: `Reservation deposit: ${order.orderNumber}${order.customerName ? ` - ${order.customerName}` : ''}${reference ? ` (Ref: ${reference})` : ''}`, lines, totalDebit: amount, totalCredit: amount }], { session });
    order.depositAccount = order.depositAccount || '260200';
    order.depositRemaining = Math.round(((order.depositRemaining || 0) + amount) * 100) / 100;
    order.amountPaid = Math.round(((order.amountPaid || 0) + amount) * 100) / 100;
    order.reservationDeposits = [...(order.reservationDeposits || []), { amount, method, reference, at: new Date(), by: req.user?.name || '', journalRef }];
    await order.save({ session });
    await logAudit(req, { action: 'reservation_deposit', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, amount, method, journalRef } });
    emitToOps('orderUpdated', order);
    res.json({ success: true, order, journalReference: journalRef });
  } catch (err) {
    captureError(req, err);
    res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message });
  }
}));

app.post('/api/orders/:id/settle-ar', verifyToken, requireStaff, requirePermission('ar.collect'), atomic(mongoose, async (req, res) => {
  try {
    const {
      amount, paymentMethod, note, referenceNumber, collectionDate, depositDate, collectedBy,
      checkNumber, checkDate, checkBank, checkDrawer,
    } = req.body;
    // One check spread over several sales: the same group on every part.
    const checkGroup = String(req.body.checkGroup || '').trim().slice(0, 60);
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (order.paymentMethod === 'Cash')
      return res.status(400).json({ success: false, error: 'Cash sales do not require A/R settlement (already booked to Cash on Hand).' });
    if (order.arSettled) return res.status(400).json({ success: false, error: 'Order already settled.' });
    // Its money is in the bank, wallet or checks account already: collecting it
    // would put it there twice and leave Accounts Receivable short.
    if (order.paidAtSale) return res.status(409).json({ success: false, error: `${order.orderNumber} was already paid when it was sold - nothing is owed on it.` });
    if (!isReceivableStatus(order.status)) return res.status(400).json({ success: false, error: 'Order must be Completed before settlement.' });

    const amt = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (!amt || amt <= 0) return res.status(400).json({ success: false, error: 'Settlement amount must be > 0.' });

    // A collection with nothing tying it to an actual bank/wallet transaction
    // is unreconcilable the same way an unreferenced check or QR order is
    // (see the check-number and QR-reference rules elsewhere in this file) -
    // "someone said GCash paid us ₱1,500" with no transaction id to check it
    // against is not something finance can ever verify. Check is exempt here
    // because its checkNumber (validated below) already serves as the
    // reference - requiring a second one would just be asking twice.
    const isCheckTender = String(paymentMethod || '').trim().toLowerCase() === 'check';
    const referenceTrimmed = String(referenceNumber || '').trim();
    if (!isCheckTender && !referenceTrimmed) {
      return res.status(400).json({ success: false, error: 'A reference number is required (bank transaction ID, GCash ref, check no., etc.) to reconcile this collection later.' });
    }

    // Outstanding is the REMAINING balance, not the invoice face value - a
    // second collection on a partly paid invoice may only take the rest.
    // A collection that exceeds it is allowed ONLY when the order is tied to
    // a real ClientAccount - the excess becomes that client's stored credit
    // (260100), which only makes sense against an account that persists past
    // this one order. A walk-in/no-account order still hard-caps at the
    // outstanding balance - there's nowhere for an overpayment to live.
    const outstanding = arBalance(order);
    let overpayClient = null;
    if (amt > outstanding + 0.01) {
      if (order.clientId && mongoose.Types.ObjectId.isValid(order.clientId)) {
        overpayClient = await ClientAccount.findOne({ _id: order.clientId, ...tenantScope(req) });
      }
      if (!overpayClient) {
        return res.status(400).json({ success: false, error: `Settlement amount exceeds outstanding A/R (P${outstanding.toFixed(2)} remaining of P${(order.total || 0).toFixed(2)}). This order has no client account to credit the excess to.` });
      }
    }
    const applied = Math.min(amt, outstanding);
    const overpay = Math.round((amt - applied) * 100) / 100;

    // Dates default to "now" so the existing one-shot flow keeps working
    // unchanged for callers that don't send them.
    // A check is a promise of money, not money: it is received on the
    // collection date but only reaches an account when it clears, which is
    // tracked separately in the check register. So a check collection has NO
    // deposit date at this point - dating one here would claim the bank moved
    // when it has not.
    const isCheck = String(paymentMethod || '').trim().toLowerCase() === 'check';
    let chequeNo = '';
    let chequeOn = null;
    if (isCheck) {
      chequeNo = String(checkNumber || '').trim();
      if (!chequeNo) return res.status(400).json({ success: false, error: 'Check number is required for a check collection.' });
      if (chequeNo.length > 40) return res.status(400).json({ success: false, error: 'Check number is too long.' });
      if (checkDate) {
        chequeOn = new Date(checkDate);
        if (Number.isNaN(chequeOn.getTime())) return res.status(400).json({ success: false, error: 'Invalid check date.' });
      }
      // The same check number may be recorded any number of times: the business
      // receives different checks that carry the same number, so a number
      // already on another sale is never refused or questioned.
    }

    const collectedOn = collectionDate ? new Date(collectionDate) : new Date();
    const depositedOn = isCheck ? null : (depositDate ? new Date(depositDate) : collectedOn);
    if (Number.isNaN(collectedOn.getTime())) return res.status(400).json({ success: false, error: 'Invalid collection date.' });
    if (depositedOn && Number.isNaN(depositedOn.getTime())) return res.status(400).json({ success: false, error: 'Invalid deposit date.' });
    // Money cannot be banked before it was collected - a reversed pair here is
    // almost always a typo, and it would make the collection report nonsense.
    if (depositedOn && depositedOn.getTime() < dayStart(collectedOn).getTime())
      return res.status(400).json({ success: false, error: 'Deposit date cannot be earlier than the collection date.' });

    // Debit-side account from configurable payment-method map.
    const debitAcct = accountForPaymentMethod(paymentMethod);
    if (debitAcct.fallback) {
      // Tender has no COA route - parked in Unassigned Receipts. Alert managers
      // to configure a route in Payment Routing so it lands in the right account.
      emitToMgr('mgrAlert', { kind: 'unmappedTender', method: paymentMethod || '(none)', account: debitAcct.code, ref: order.orderNumber, message: `Payment method "${paymentMethod || '(none)'}" has no account route - settled into Unassigned Receipts. Configure it in Payment Routing.` });
      try { await logAudit(req, { action: 'unmappedTender', entity: 'PaymentMethodMap', entityId: paymentMethod || '(none)', after: { account: debitAcct.code, order: order.orderNumber } }); } catch { /* non-fatal */ }
    }

    const paidBefore = Math.round((Number(order.arPaidAmount) || 0) * 100) / 100;
    const paidAfter = Math.round((paidBefore + applied) * 100) / 100;
    const fullySettled = isFullySettled({ ...order.toObject?.() ?? order, arPaidAmount: paidAfter });
    const seq = (order.arPayments?.length || 0) + 1;

    // Sequence the reference so a second collection on the same order doesn't
    // reuse the first one's journal reference.
    const reference = `${mkRef('ARS', order.orderNumber)}${seq > 1 ? `-${seq}` : ''}`;

    // Full amount collected (debit side) always equals `amt`; the credit
    // side splits between what actually settles THIS order (`applied`) and,
    // if the client paid more than they owed, what becomes their stored
    // credit balance instead (`overpay`) - never silently folded into one
    // or the other.
    const lines = [
      { accountCode: debitAcct.code, accountName: debitAcct.name, debit: amt, credit: 0 },
      order.arAccount === '170400'
        ? { accountCode: '170400', accountName: 'Due from Affiliates / Branches', debit: 0, credit: applied }
        : { accountCode: '120000', accountName: 'Accounts Receivable', debit: 0, credit: applied },
    ];
    if (overpay > 0) {
      lines.push({ accountCode: '260100', accountName: 'Client Credit Balance (Overpayments)', debit: 0, credit: overpay });
    }
    assertBalanced(lines, reference);

    await JournalEntry.create({
      date: depositedOn || collectedOn,
      reference,
      description: `A/R collection ${seq > 1 ? `#${seq} ` : ''}${fullySettled ? '(final)' : '(partial)'} ${order.orderNumber} via ${order.paymentMethod}${isCheck ? ` [check #${chequeNo}${checkBank ? ` / ${String(checkBank).trim()}` : ''}]` : ''}${referenceNumber ? ` [ref: ${referenceNumber}]` : ''}${note ? ` (${note})` : ''}${overpay > 0 ? ` - includes ₱${overpay.toFixed(2)} overpayment (credited to ${overpayClient.name})` : ''}`,
      lines, totalDebit: amt, totalCredit: amt,
    });

    if (overpay > 0) {
      overpayClient.creditBalance = Math.round((overpayClient.creditBalance + overpay) * 100) / 100;
      overpayClient.creditHistory.push({
        type: 'overpayment', amount: overpay, orderId: order._id, orderNumber: order.orderNumber,
        reference, note: 'Overpayment on A/R settlement', by: req.user?.name || '',
      });
      await overpayClient.save();
    }

    order.arPayments.push({
      amount: applied,
      paymentMethod: paymentMethod || 'Cash on Hand',
      referenceNumber: referenceNumber || '',
      note: note || '',
      collectionDate: collectedOn,
      depositDate: depositedOn,
      collectedBy: String(collectedBy || '').trim(),
      recordedBy: req.user?.name || '',
      journalRef: reference,
      ...(isCheck ? {
        checkNumber: chequeNo,
        checkDate: chequeOn,
        checkBank: String(checkBank || '').trim(),
        checkDrawer: String(checkDrawer || '').trim(),
        checkStatus: 'On Hand',
        checkGroup,
      } : {}),
    });
    order.arPaidAmount = paidAfter;

    // The legacy arSettled* fields keep tracking the LATEST collection so
    // existing readers (exports, printed docs) stay correct; arSettled itself
    // now only flips on full payment.
    order.arSettledAt = depositedOn || collectedOn;
    order.arSettledAmount = paidAfter;
    order.arSettledMethod = paymentMethod || 'Cash on Hand';
    order.arSettledNote = note || '';
    order.arSettledReference = referenceNumber || '';
    order.arSettled = fullySettled;
    await order.save();

    try {
      await logAudit(req, {
        action: fullySettled ? 'settle-ar' : 'settle-ar-partial',
        entity: 'Order', entityId: order.orderNumber,
        after: { amount: amt, paidAfter, balance: arBalance(order), collectionDate: collectedOn, depositDate: depositedOn, reference, ...(isCheck ? { checkNumber: chequeNo } : {}) },
      });
    } catch { /* audit is non-fatal */ }

    emitToMgr('erpUpdated');
    await logAudit(req, { action: 'settle', entity: 'Receivable', entityId: order.orderNumber, after: { balance: arBalance(order), fullySettled, overpay } });
    emitToOps('orderUpdated', order.toObject());
    res.json({ success: true, order, balance: arBalance(order), fullySettled, overpay, clientCreditBalance: overpayClient?.creditBalance });
  } catch (err) {
    log.error({ err }, 'A/R settlement failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// --- CLIENT CREDIT: apply to an order's A/R balance --------------------------
// Reclassifies stored client credit (260100, a liability - we owe it to
// them) directly against an order's outstanding A/R. No cash moves; this is
// purely "use what they're already owed instead of collecting more cash."
// Same gate as settle-ar - both actually move AR/credit balances.
app.post('/api/client-accounts/:id/credit/apply', verifyToken, requireStaff, requirePermission('ar.collect'), atomic(mongoose, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Client not found.' });
    const client = await ClientAccount.findOne({ _id: req.params.id, ...tenantScope(req) });
    if (!client) return res.status(404).json({ success: false, error: 'Client not found.' });

    const { orderId, amount, referenceNumber, note } = req.body || {};
    if (!orderId || !mongoose.Types.ObjectId.isValid(orderId)) return res.status(400).json({ success: false, error: 'A valid order is required.' });
    const order = await Order.findOne({ _id: orderId, businessType: BUSINESS_TYPE, ...tenantScope(req) });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (String(order.clientId) !== String(client._id)) return res.status(400).json({ success: false, error: 'This order belongs to a different client.' });

    const outstanding = arBalance(order);
    if (outstanding <= 0) return res.status(409).json({ success: false, error: 'This order has no outstanding balance.' });

    const requested = Math.round((amount !== undefined && amount !== null && amount !== '' ? Number(amount) : Math.min(client.creditBalance, outstanding)) * 100) / 100;
    if (!requested || requested <= 0) return res.status(400).json({ success: false, error: 'Amount must be positive.' });
    if (requested > client.creditBalance + 0.01) return res.status(400).json({ success: false, error: `Only ₱${client.creditBalance.toFixed(2)} of credit is available.` });
    if (requested > outstanding + 0.01) return res.status(400).json({ success: false, error: `Cannot apply more than the order's outstanding balance (₱${outstanding.toFixed(2)}).` });

    const reference = await mkSeqRef('CLT-CR-APPLY');
    const lines = [
      { accountCode: '260100', accountName: 'Client Credit Balance (Overpayments)', debit: requested, credit: 0 },
      order.arAccount === '170400'
        ? { accountCode: '170400', accountName: 'Due from Affiliates / Branches', debit: 0, credit: requested }
        : { accountCode: '120000', accountName: 'Accounts Receivable', debit: 0, credit: requested },
    ];
    assertBalanced(lines, reference);
    await JournalEntry.create({
      date: new Date(), reference,
      description: `Client credit applied to ${order.orderNumber} (${client.name})${note ? ` - ${note}` : ''}${referenceNumber ? ` [ref: ${referenceNumber}]` : ''}`,
      lines, totalDebit: requested, totalCredit: requested,
    });

    const seq = (order.arPayments?.length || 0) + 1;
    order.arPayments.push({ amount: requested, paymentMethod: 'Client Credit', referenceNumber: referenceNumber || `Credit applied (was ${reference})`, journalRef: reference, recordedBy: req.user?.name || '' });
    order.arPaidAmount = Math.round(((order.arPaidAmount || 0) + requested) * 100) / 100;
    order.arSettled = isFullySettled(order);
    if (order.arSettled) { order.arSettledAt = new Date(); order.arSettledAmount = order.arPaidAmount; order.arSettledMethod = 'Client Credit'; }
    await order.save();

    client.creditBalance = Math.round((client.creditBalance - requested) * 100) / 100;
    client.creditHistory.push({ type: 'applied', amount: requested, orderId: order._id, orderNumber: order.orderNumber, reference, note: note || 'Applied to order', by: req.user?.name || '' });
    await client.save();

    await logAudit(req, { action: 'apply-credit', entity: 'ClientAccount', entityId: client._id, after: { orderNumber: order.orderNumber, amount: requested, seq } });
    emitToMgr('erpUpdated');
    emitToOps('orderUpdated', order.toObject());
    res.json({ success: true, order, balance: arBalance(order), client: { _id: client._id, creditBalance: client.creditBalance } });
  } catch (err) {
    log.error({ err }, 'POST /api/client-accounts/:id/credit/apply failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// --- CLIENT CREDIT: refund out via Check Voucher -----------------------------
// The client's stored credit is real money we owe them - this is how it
// actually leaves: a real disbursement, with the same paper trail (Check
// Voucher) a supplier payment gets, rather than sitting as an invisible
// liability forever.
app.post('/api/client-accounts/:id/credit/refund', verifyToken, requireStaff, requirePermission('ar.collect'), atomic(mongoose, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Client not found.' });
    const client = await ClientAccount.findOne({ _id: req.params.id, ...tenantScope(req) });
    if (!client) return res.status(404).json({ success: false, error: 'Client not found.' });

    const isCashLike = (c) => /^(111|112|113)/.test(String(c || ''));
    const { amount, sourceAccount, referenceNumber, notes } = req.body || {};
      { const noRef = missingReference({ accountCode: sourceAccount, reference: referenceNumber }); if (noRef) return res.status(400).json({ success: false, error: noRef }); }
    const requested = Math.round((amount !== undefined && amount !== null && amount !== '' ? Number(amount) : client.creditBalance) * 100) / 100;
    if (!requested || requested <= 0) return res.status(400).json({ success: false, error: 'Amount must be positive.' });
    if (requested > client.creditBalance + 0.01) return res.status(400).json({ success: false, error: `Only ₱${client.creditBalance.toFixed(2)} of credit is available to refund.` });

    const srcMeta = acctMeta(sourceAccount);
    const srcCode = (srcMeta && isCashLike(sourceAccount)) ? sourceAccount : '111000';
    const srcName = acctMeta(srcCode)?.name || 'Cash on Hand';

    const reference = await mkSeqRef('CLT-CR-REFUND');
    const lines = [
      { accountCode: '260100', accountName: 'Client Credit Balance (Overpayments)', debit: requested, credit: 0 },
      { accountCode: srcCode, accountName: srcName, debit: 0, credit: requested },
    ];
    assertBalanced(lines, reference);
    await JournalEntry.create({
      date: new Date(), reference,
      description: `Client credit refunded to ${client.name}${referenceNumber ? ` [ref: ${referenceNumber}]` : ''}`,
      lines, totalDebit: requested, totalCredit: requested,
    });

    const voucher = await issueCheckVoucher(req, {
      payeeType: 'client', payeeId: String(client._id), payeeName: client.name,
      amount: requested, purpose: 'client-credit-refund', sourceAccount: srcCode,
      referenceNumber, notes, journalEntryRef: reference,
    });

    client.creditBalance = Math.round((client.creditBalance - requested) * 100) / 100;
    client.creditHistory.push({ type: 'refunded', amount: requested, reference, note: notes || 'Refunded to client', by: req.user?.name || '' });
    await client.save();

    await logAudit(req, { action: 'refund-credit', entity: 'ClientAccount', entityId: client._id, after: { amount: requested, voucherNumber: voucher?.voucherNumber || '' } });
    emitToMgr('erpUpdated');
    res.json({ success: true, voucher, client: { _id: client._id, creditBalance: client.creditBalance } });
  } catch (err) {
    log.error({ err }, 'POST /api/client-accounts/:id/credit/refund failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

// --- A/R PAYMENT HISTORY for one order ---------------------------------------
// Every collection posted against this receivable, oldest first, with the
// running balance after each - the "why does this invoice still show 200"
// answer without digging through the general ledger.
app.get('/api/orders/:id/ar-payments', verifyToken, requireStaff, requirePermission('accounting.view'), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id, {
      orderNumber: 1, customerName: 1, total: 1, paymentMethod: 1, createdAt: 1,
      arPaidAmount: 1, refundedAmount: 1, arPayments: 1, arSettled: 1, arDueDate: 1, arTermsDays: 1,
    }).lean();
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });

    let running = 0;
    const payments = [...(order.arPayments || [])]
      .sort((a, b) => new Date(a.collectionDate || a.createdAt) - new Date(b.collectionDate || b.createdAt))
      .map(p => {
        running = Math.round((running + (Number(p.amount) || 0)) * 100) / 100;
        return { ...p, balanceAfter: Math.max(0, Math.round(((Number(order.total) || 0) - running) * 100) / 100) };
      });

    res.json({
      success: true,
      order: {
        _id: order._id, orderNumber: order.orderNumber, customerName: order.customerName,
        total: order.total, paymentMethod: order.paymentMethod, createdAt: order.createdAt,
        arDueDate: order.arDueDate, arSettled: order.arSettled,
      },
      payments,
      totalPaid: Math.round((Number(order.arPaidAmount) || 0) * 100) / 100,
      balance: arBalance(order),
    });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// --- PARTIAL DELIVERY ROUTE ---
// Sets status to 'Partially Delivered' without triggering ERP (inventory deduction deferred to Completed)
app.post('/api/orders/:id/partial-delivery', verifyToken, requireStaff, permit('orders.manage'), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (!['Ready', 'Preparing'].includes(order.status)) {
      return res.status(400).json({ success: false, error: 'Order must be Ready or Preparing to partially deliver.' });
    }
    order.status = 'Partially Delivered';
    await order.save();
    emitToOps('orderUpdated', order);
    res.json({ success: true, order });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// --- PARTIAL FULFILLMENT (logistics) - ONE order, fulfilled in batches --------
// Fulfill some units now; the order stays a single sale and moves to
// 'Partially Fulfilled' until every unit is delivered, then 'Completed'.
// `fulfill` = [{ index, qty }] where qty is the units to fulfill THIS round.
// Payment modes (chosen per round):
//   • 'partial' - collect only for the units fulfilled now.
//   • 'full'    - collect the whole remaining goods value now; the not-yet-fulfilled
//                 portion is held as Customer Deposits and recognized as revenue on
//                 later rounds (no new charge then).
app.post('/api/orders/:id/partial-fulfill', verifyToken, requireStaff, permit('orders.manage'), async (req, res) => {
  await runWithStatsRetry(partialFulfillOnce, req, res);
});

// Retry wrapper - same reasoning as completeOrderOnce above: the final round
// that fully completes an order writes the singleton TenantStats/ProductStats
// counters inside this transaction, which can collide with another concurrent
// completion on a WriteConflict.
const partialFulfillOnce = async (req, res, mayRetry) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { fulfill, paymentMode, paymentMethod } = req.body;
    const mode = ['full', 'amount'].includes(paymentMode) ? paymentMode : 'partial';
    // 'amount': the cashier says how much is paid now, in one method or split
    // across several. Less than this batch's value leaves the rest owed (A/R);
    // more is held as a deposit for what is still to come.
    let tenders = null;
    if (mode === 'amount') {
      const raw = Array.isArray(req.body.payments) && req.body.payments.length
        ? req.body.payments
        : [{ method: paymentMethod, amount: req.body.amount, reference: req.body.paymentReference }];
      tenders = raw.slice(0, 6).map((t) => ({
        method: String(t?.method || paymentMethod || 'Cash').trim().slice(0, 40),
        amount: +(Number(t?.amount) || 0).toFixed(2),
        reference: String(t?.reference || '').trim().slice(0, 60),
      })).filter((t) => t.amount > 0);
      if (raw.some((t) => Number(t?.amount) < 0)) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: 'A payment amount cannot be negative.' });
      }
      const noRef = tenders.find((t) => ['QR', 'CHECK'].includes(t.method.toUpperCase()) && !t.reference);
      if (noRef) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: noRef.method.toUpperCase() === 'CHECK' ? 'A check number is required when paying by check.' : 'A payment reference number is required for QR payments.' });
      }
    }

    // A partial batch takes real money, so it carries the same evidence a full
    // sale does. Paying a partial delivery by QR or by check with no reference
    // number left that cash with nothing to reconcile it against - the one
    // handle on it afterwards was simply missing on this path.
    const partialRef = String(req.body.paymentReference || '').trim().slice(0, 60);
    const partialTender = String(paymentMethod || '').trim().toUpperCase();
    if (!tenders && partialTender === 'QR' && !partialRef) {
      await session.abortTransaction(); session.endSession();
      return res.status(400).json({ success: false, error: 'A payment reference number is required for QR payments. Enter the confirmation number from the payment app.' });
    }
    if (!tenders && partialTender === 'CHECK' && !partialRef) {
      await session.abortTransaction(); session.endSession();
      return res.status(400).json({ success: false, error: 'A check number is required when paying by check.' });
    }
    let partialCheckDate = null;
    if (partialTender === 'CHECK' && req.body.paymentCheckDate) {
      partialCheckDate = new Date(req.body.paymentCheckDate);
      if (Number.isNaN(partialCheckDate.getTime())) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: 'Invalid check date.' });
      }
    }
    const order = await Order.findById(req.params.id).session(session);
    if (!order) { await session.abortTransaction(); session.endSession(); return res.status(404).json({ success: false, error: 'Order not found.' }); }
    if (order.isComplimentary) { await session.abortTransaction(); session.endSession(); return res.status(400).json({ success: false, error: 'Complimentary orders cannot be partially fulfilled.' }); }
    if (!['Pending', 'Preparing', 'Ready', 'Partially Fulfilled'].includes(order.status)) { await session.abortTransaction(); session.endSession(); return res.status(400).json({ success: false, error: 'Only open orders can be partially fulfilled.' }); }

    // Per-unit gross / discount / net - mirrors the full-completion per-line rules
    // so a partial batch books exactly like the same slice of a normal sale:
    // a per-item promo/client rate or cashier override wins for that line,
    // otherwise the order-level SC/PWD or Promo applies. Net drives cash, gross
    // drives revenue, and the difference posts to Sales Discounts.
    const lineUnit = (it) => {
      const addOnPer = (it.selectedAddOns || []).reduce((s, a) => s + Number(a.price || 0), 0);
      const gross = (it.price || 0) + addOnPer;
      const linePct = Math.max(Number(it.productDiscountPercent || 0), Number(it.discountPercent || 0));
      let disc = 0;
      if (linePct > 0) disc = gross * (linePct / 100);
      else if (it.hasDiscount !== false && (order.discountPercent || 0) > 0) disc = gross * (order.discountPercent / 100);
      return { gross: +gross.toFixed(4), disc: +disc.toFixed(4), net: +(gross - disc).toFixed(4) };
    };

    // Units to fulfill this round per line, clamped to what's still outstanding.
    // Units are counted whole: half a carton cannot leave the warehouse.
    if ((fulfill || []).some(f => !Number.isInteger(Number(f.qty)) || Number(f.qty) < 0)) {
      await session.abortTransaction(); session.endSession();
      return res.status(400).json({ success: false, error: 'Fulfil whole units only.' });
    }
    const wantMap = new Map((fulfill || []).map(f => [Number(f.index), Math.max(0, Number(f.qty) || 0)]));
    const deltas = [];
    let grossValue = 0, discountValue = 0, netValue = 0;
    order.items.forEach((it, i) => {
      const remaining = (it.quantity || 0) - (it.fulfilledQty || 0);
      const want = Math.min(remaining, wantMap.has(i) ? wantMap.get(i) : remaining);
      if (want > 0) {
        const u = lineUnit(it);
        deltas.push({ i, want });
        grossValue += u.gross * want; discountValue += u.disc * want; netValue += u.net * want;
      }
    });
    grossValue = +grossValue.toFixed(2); discountValue = +discountValue.toFixed(2); netValue = +netValue.toFixed(2);
    const deltaValue = netValue; // net cash collectible for this round
    if (deltas.length === 0 || deltaValue <= 0) { await session.abortTransaction(); session.endSession(); return res.status(400).json({ success: false, error: 'Nothing to fulfill this round.' }); }

    // Deduct inventory + COGS for the units fulfilled now, the way a full sale
    // does: combos per component, a normal line by its recipe and add-ons, and
    // the logistics 1:1 link only for a product with no recipe.
    let totalCogs = 0; const stockCardBatch = [];
    const belowZeroMode = await readNegativeStockMode(Settings, session);
    const deductInv = async (invId, qty, label, lineIndex) => {
      const upd = await Inventory.findOneAndUpdate(
        saleStockFilter(invId, qty, belowZeroMode, { respectReserved: false }),
        { $inc: { stockQty: -qty } },
        { session, returnDocument: 'after' }
      );
      if (!upd) { await session.abortTransaction(); session.endSession(); res.status(400).json({ success: false, error: `INSUFFICIENT STOCK for ${label}.${blockedNote(belowZeroMode)}` }); return null; }
      if ((upd.expiryBatches || []).length > 0) {
        const r = consumeBatches(upd.expiryBatches, qty);
        upd.expiryBatches = r.batches; upd.expiryDate = soonestExpiry(r.batches);
        await upd.save({ session });
      }
      totalCogs += (upd.unitCost || 0) * qty;
      stockCardBatch.push({ inventoryId: upd._id, itemName: upd.itemName, type: 'Sale', reference: mkRef('', order.orderNumber), qtyChange: -qty, balanceAfter: upd.stockQty, unitCost: upd.unitCost || 0, lineIndex, remarks: label });
      return upd;
    };
    for (const { i, want } of deltas) {
      const it = order.items[i];
      // COMBO line: deduct each component's stock, scaled by the units fulfilled now.
      if (it.isCombo && Array.isArray(it.comboItems) && it.comboItems.length) {
        for (const comp of it.comboItems) {
          const compProduct = await Product.findById(comp.productId).session(session);
          if (!compProduct) continue;
          let compRecipe = compProduct.baseRecipe || [];
          if (comp.sizeName) { const sz = compProduct.sizes?.find(s => sameName(s.name, comp.sizeName)); if (sz?.recipe?.length) compRecipe = sz.recipe; }
          if (!compRecipe.some(r => r.invId)) {
            const linkInv = await resolveLinkedInventory(compProduct, compProduct.productCode, session);
            if (linkInv) {
              const deduct = (comp.quantity || 1) * want * baseUnitsPerSale(compProduct, linkInv);
              if (!(await deductInv(linkInv._id, deduct, `Partial fulfillment combo (${it.name} → ${comp.name})`, i))) return;
            }
            continue;
          }
          for (const ing of compRecipe) {
            const invId = await resolveIngInvId(ing, session);
            if (!invId) continue;
            const deduct = ing.qty * (comp.quantity || 1) * want;
            if (!(await deductInv(invId, deduct, `Partial fulfillment combo (${it.name} → ${comp.name})`, i))) return;
          }
        }
        continue;
      }
      // NORMAL line: its recipe (the size's, when it has one) and its add-ons.
      // Only a product with no recipe falls back to the 1:1 stock link. This
      // used to take the 1:1 link alone, so a product whose stock is reached
      // through its recipe - a bundle, anything named apart from its stock
      // item - left the warehouse without a single unit coming off.
      const product = it.productId
        ? await Product.findById(it.productId).session(session)
        : await Product.findOne({ name: it.name.replace(/\s*\(.*?\)\s*/g, '').trim() }).session(session);
      if (!product) continue;
      let recipeToUse = product.baseRecipe || [];
      const sizeMatch = it.name.match(/\(([^)]+)\)$/);
      if (sizeMatch) {
        const sizeObj = product.sizes?.find(sz => sameName(sz.name, sizeMatch[1]));
        if (sizeObj?.recipe?.length) recipeToUse = sizeObj.recipe;
      }
      if (!recipeToUse.some(r => r.invId)) {
        const linkInv = await resolveLinkedInventory(product, it.productCode, session);
        if (linkInv) {
          const deduct = want * baseUnitsPerSale(product, linkInv);
          if (!(await deductInv(linkInv._id, deduct, `Partial fulfillment (${it.name})`, i))) return;
        }
      }
      for (const ing of recipeToUse) {
        const invId = await resolveIngInvId(ing, session);
        if (!invId) continue;
        if (!(await deductInv(invId, ing.qty * want, `Partial fulfillment (${it.name})`, i))) return;
      }
      for (const selectedAddOn of (it.selectedAddOns || [])) {
        const addOnRecipe = await resolveAddOnRecipe(product, selectedAddOn.name, session);
        for (const ing of addOnRecipe || []) {
          const invId = await resolveIngInvId(ing, session);
          if (!invId) continue;
          if (!(await deductInv(invId, ing.qty * want, `Partial fulfillment add-on (${selectedAddOn.name})`, i))) return;
        }
      }
    }
    const roundBelowZero = [];
    for (const c of stockCardBatch) flagBelowZero(c, roundBelowZero);
    if (roundBelowZero.length) order.belowZeroItems = [...(order.belowZeroItems || []).filter(x => !roundBelowZero.some(r => r.invId === x.invId)), ...roundBelowZero];
    if (stockCardBatch.length) await StockCard.insertMany(stockCardBatch, { session });
    // Each round adds what it took to the order's record (Order.stockMoves).
    order.stockMoves = [...(order.stockMoves || []), ...stockMovesFrom(stockCardBatch)];

    const goodsTotal = +order.items.reduce((s, it) => s + lineUnit(it).net * (it.quantity || 0), 0).toFixed(2);
    const cash = debitAccountFor(paymentMethod || order.paymentMethod || 'Cash');
    const lines = [];

    // Prepaid, not-yet-delivered value is a customer deposit. It lives in
    // 260200 Customer Advances / Deposits - the same account the Advances
    // screen uses - so all money held for customers shows in one place. Orders
    // that started a deposit before this carry on in 260000 until it clears,
    // so each deposit is released from the account it was booked to.
    const depAcct = order.depositAccount || ((order.depositRemaining || 0) > 0.005 ? '260000' : '260200');
    const depName = depAcct === '260200' ? 'Customer Advances / Deposits' : 'Customer Deposits';

    // 1) Recognize revenue already prepaid (from the deposit) first.
    const fromDeposit = +Math.min(order.depositRemaining || 0, deltaValue).toFixed(2);
    if (fromDeposit > 0) {
      lines.push({ accountCode: depAcct, accountName: depName, debit: fromDeposit, credit: 0 });
      lines.push(...saleRevenueLines({ gross: fromDeposit, vatAmount: vatShare(order, fromDeposit) }));
      order.depositRemaining = +(order.depositRemaining - fromDeposit).toFixed(2);
    }

    // 2) Collect cash for the rest. In 'full' mode, take the entire remaining
    //    unpaid goods value now and park the not-yet-earned part as a deposit.
    const needRevenue = +(deltaValue - fromDeposit).toFixed(2);
    // A Split order handed over in parts: each part is paid the way the whole
    // order was - e.g. 60% Cash, 40% Credit - not booked to one account as "Split".
    const parts = (order.payments || []).filter((p) => p && p.method && p.method !== 'Split' && Number(p.amount) > 0);
    if (!tenders && mode === 'partial' && needRevenue > 0.005 && parts.length && (paymentMethod === 'Split' || order.paymentMethod === 'Split')) {
      const sum = parts.reduce((t, p) => t + Number(p.amount), 0);
      let left = needRevenue;
      tenders = parts.map((p, i) => {
        const amount = i === parts.length - 1 ? +left.toFixed(2) : +(needRevenue * Number(p.amount) / sum).toFixed(2);
        left -= amount;
        return { method: p.method, amount, reference: p.reference || '' };
      }).filter((t) => t.amount > 0);
    }
    if (tenders) {
      const remainingUnpaid = +(goodsTotal - (order.amountPaid || 0)).toFixed(2);
      const collectNow = +tenders.reduce((t, x) => t + x.amount, 0).toFixed(2);
      if (collectNow - remainingUnpaid > 0.005) {
        await session.abortTransaction(); session.endSession();
        return res.status(400).json({ success: false, error: `That is more than is left to pay on this order (₱${remainingUnpaid.toFixed(2)}).` });
      }
      for (const t of tenders) {
        const acct = debitAccountFor(t.method);
        lines.push({ accountCode: acct.code, accountName: acct.name, debit: t.amount, credit: 0 });
      }
      if (needRevenue > 0.005) lines.push(...saleRevenueLines({ gross: needRevenue, vatAmount: vatShare(order, needRevenue) }));
      const diff = +(collectNow - Math.max(0, needRevenue)).toFixed(2);
      if (diff > 0.005) {
        lines.push({ accountCode: depAcct, accountName: depName, debit: 0, credit: diff });
        order.depositAccount = depAcct;
        order.depositRemaining = +((order.depositRemaining || 0) + diff).toFixed(2);
      } else if (diff < -0.005) {
        lines.push({ accountCode: '120000', accountName: 'Accounts Receivable', debit: -diff, credit: 0 });
      }
      order.amountPaid = +((order.amountPaid || 0) + collectNow).toFixed(2);
    } else if (needRevenue > 0.005) {
      const remainingUnpaid = +(goodsTotal - (order.amountPaid || 0)).toFixed(2);
      const collectNow = mode === 'full' ? remainingUnpaid : needRevenue;
      lines.push({ accountCode: cash.code, accountName: cash.name, debit: collectNow, credit: 0 });
      lines.push(...saleRevenueLines({ gross: needRevenue, vatAmount: vatShare(order, needRevenue) }));
      const toDeposit = +(collectNow - needRevenue).toFixed(2);
      if (toDeposit > 0.005) {
        lines.push({ accountCode: depAcct, accountName: depName, debit: 0, credit: toDeposit });
        order.depositAccount = depAcct;
        order.depositRemaining = +((order.depositRemaining || 0) + toDeposit).toFixed(2);
      }
      order.amountPaid = +((order.amountPaid || 0) + collectNow).toFixed(2);
    }

    // 3) COGS for the units fulfilled now.
    if (totalCogs > 0) {
      lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: +totalCogs.toFixed(2), credit: 0 });
      lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: 0, credit: +totalCogs.toFixed(2) });
    }

    // 4) Discount (promo / SC-PWD / per-item) for the units fulfilled now - gross
    //    up revenue so it reflects list price and post the reduction to Sales
    //    Discounts, exactly like a normal completed sale. Cash already reflects net.
    if (discountValue > 0.005) {
      lines.push({ accountCode: '430000', accountName: 'Sales Discounts', debit: discountValue, credit: 0 });
      lines.push(...saleRevenueLines({ gross: discountValue, vatAmount: vatShare(order, discountValue) }));
    }

    // Uniform reference: every posting for an order shares the order number (the
    // source-document reference), exactly like a normal completed sale. The round
    // number and pay-mode live in the description, so the ledger groups all of an
    // order's entries together instead of scattering them under -PF{hash} refs.
    const reference = order.orderNumber;
    const priorRounds = await JournalEntry.countDocuments({ reference, description: { $regex: '^Partial fulfillment' } }).session(session);
    const totalDebit = +lines.reduce((s, l) => s + l.debit, 0).toFixed(2);
    const totalCredit = +lines.reduce((s, l) => s + l.credit, 0).toFixed(2);
    assertBalanced(lines, reference);
    await JournalEntry.create([{ reference, description: `Partial fulfillment round ${priorRounds + 1} (${mode === 'full' ? 'pay full' : mode === 'amount' ? `paid ${tenders.map((t) => `${t.method} ₱${t.amount.toFixed(2)}`).join(' + ') || 'nothing'}` : 'pay partial'}): ${order.orderNumber}`, lines, totalDebit, totalCredit }], { session });

    // Apply fulfilled units and advance status on the SAME order.
    for (const { i, want } of deltas) order.items[i].fulfilledQty = (order.items[i].fulfilledQty || 0) + want;
    order.markModified('items');
    const allFulfilled = order.items.every(it => (it.fulfilledQty || 0) >= (it.quantity || 0));
    order.status = allFulfilled ? 'Completed' : 'Partially Fulfilled';
    if (allFulfilled) order.completedAt = new Date();
    // Each tender of a split is its own journal line (and named in the entry's
    // description); the order keeps the largest one as its method.
    if (tenders?.length) order.paymentMethod = [...tenders].sort((x, y) => y.amount - x.amount)[0].method;
    else if (paymentMethod) order.paymentMethod = paymentMethod;
    if (tenders?.length === 1 && tenders[0].reference) order.paymentReference = tenders[0].reference;
    // Keep the evidence with the order, same as a full sale does.
    if (partialRef) order.paymentReference = partialRef;
    if (partialCheckDate) order.paymentCheckDate = partialCheckDate;
    if (allFulfilled) {
      const owing = await settleBatchPayment(JournalEntry, order, session);
      if (owing?.owed > 0.005 && order.arDueDate == null) {
        let termsDays = order.arTermsDays;
        const cli = termsDays == null && order.clientAccountId && mongoose.Types.ObjectId.isValid(order.clientAccountId) ? await ClientAccount.findById(order.clientAccountId).select('creditTermsDays').session(session).lean() : null;
        if (termsDays == null) termsDays = cli?.creditTermsDays;
        if (termsDays != null) { order.arTermsDays = termsDays; order.arDueDate = new Date(Date.now() + termsDays * 86400000); }
      }
    }
    // This order never passed through the main completion handler's ERP gate
    // (partial-fulfilled orders are deliberately skipped there to avoid double-
    // posting - see the wasPartiallyFulfilled check above). The final round that
    // completes it is this order's one and only transition into 'Completed', so
    // count it here.
    if (allFulfilled) await applyStatsDelta(order, 1, session);
    await order.save({ session });

    await session.commitTransaction();
    session.endSession();
    await issueDeliveryReceipt(order, deltas.map(({ i, want }) => drLine(order.items[i], i, want)));
    emitToMgr('erpUpdated');
    emitToOps('orderUpdated', order);
    alertBelowZero(req, order, roundBelowZero);
    res.json({ success: true, order });
    if (allFulfilled) maybePromoteWalkInClient(order);
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    if (isTransientTxnError(err) && mayRetry && !res.headersSent) return true;
    log.error({ err }, 'POST /api/orders/:id/partial-fulfill failed');
    if (!res.headersSent) (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
  return false;
};

// --- DROP REMAINING (logistics) - finalize a partially-fulfilled order ---------
// The units already fulfilled are DONE and posted to the ledger; only the
// not-yet-fulfilled units are dropped. The order finalizes as Completed at the
// fulfilled quantity - the fulfilled revenue/COGS stay exactly as posted, and
// the dropped units carry NO ledger entries because they were never fulfilled.
// The one money movement is refunding any prepaid-but-undelivered deposit
// (only possible when an earlier batch was paid in 'full' mode).
app.post('/api/orders/:id/drop-remaining', verifyToken, requireStaff, permit('orders.manage'), async (req, res) => {
  await runWithStatsRetry(dropRemainingOnce, req, res);
});

// Retry wrapper - same reasoning as completeOrderOnce: this route also writes
// the singleton TenantStats/ProductStats counters inside its transaction.
const dropRemainingOnce = async (req, res, mayRetry) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const order = await Order.findById(req.params.id).session(session);
    if (!order) { await session.abortTransaction(); session.endSession(); return res.status(404).json({ success: false, error: 'Order not found.' }); }
    if (order.status !== 'Partially Fulfilled') { await session.abortTransaction(); session.endSession(); return res.status(400).json({ success: false, error: 'Only a partially-fulfilled order can have its remaining dropped.' }); }

    const netUnit = (it) => +((it.price || 0) * (1 - (it.productDiscountPercent || 0) / 100)).toFixed(4);

    // Record the dropped units, then shrink each line to what was fulfilled.
    const droppedItems = [];
    for (const it of order.items) {
      const dropped = Math.max(0, (it.quantity || 0) - (it.fulfilledQty || 0));
      if (dropped > 0) droppedItems.push({ name: it.name, productCode: it.productCode || '', droppedQty: dropped, price: it.price || 0 });
      it.quantity = it.fulfilledQty || 0;
    }
    // Lines that delivered nothing drop off the completed order entirely.
    order.items = order.items.filter(it => (it.quantity || 0) > 0);
    order.markModified('items');

    // Refund any prepaid-but-undelivered value (deposit) back to cash.
    if ((order.depositRemaining || 0) > 0.005) {
      const cash = debitAccountFor(order.paymentMethod || 'Cash');
      const refund = +order.depositRemaining.toFixed(2);
      const depAcct = order.depositAccount || '260000';
      const lines = [
        { accountCode: depAcct, accountName: depAcct === '260200' ? 'Customer Advances / Deposits' : 'Customer Deposits', debit: refund, credit: 0 },
        { accountCode: cash.code, accountName: cash.name, debit: 0, credit: refund },
      ];
      const reference = order.orderNumber;
      assertBalanced(lines, reference);
      await JournalEntry.create([{ reference, description: `Deposit refund on dropped remainder: ${order.orderNumber}`, lines, totalDebit: refund, totalCredit: refund }], { session });
      order.amountPaid = +Math.max(0, (order.amountPaid || 0) - refund).toFixed(2);
      order.depositRemaining = 0;
    }

    // Recompute the header to the fulfilled goods value so it matches the revenue
    // already recognised (logistics = Non-VAT, so total == fulfilled goods value).
    const fulfilledValue = +order.items.reduce((s, it) => s + netUnit(it) * (it.quantity || 0), 0).toFixed(2);
    order.subtotal = fulfilledValue;
    order.total = fulfilledValue;

    if (order.orderNumber) {
      const owing = await settleBatchPayment(JournalEntry, order, session);
      if (owing?.owed > 0.005 && order.arDueDate == null) {
        let termsDays = order.arTermsDays;
        const cli = termsDays == null && order.clientAccountId && mongoose.Types.ObjectId.isValid(order.clientAccountId) ? await ClientAccount.findById(order.clientAccountId).select('creditTermsDays').session(session).lean() : null;
        if (termsDays == null) termsDays = cli?.creditTermsDays;
        if (termsDays != null) { order.arTermsDays = termsDays; order.arDueDate = new Date(Date.now() + termsDays * 86400000); }
      }
    }
    order.droppedItems = droppedItems;
    order.droppedBy = req.user?.name || 'system';
    order.droppedAt = new Date();
    order.status = 'Completed';
    order.completedAt = new Date();
    // Same reasoning as partial-fulfill's final round: this is this order's one
    // and only transition into 'Completed', counted against the now-shrunk
    // (fulfilled-only) items/total computed just above.
    await applyStatsDelta(order, 1, session);
    await order.save({ session });

    await logAudit(req, { action: 'drop-remaining', entity: 'Order', entityId: order._id, after: { orderNumber: order.orderNumber, droppedItems, droppedBy: order.droppedBy } });

    await session.commitTransaction();
    session.endSession();
    emitToMgr('erpUpdated');
    emitToOps('orderUpdated', order);
    res.json({ success: true, order });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    if (isTransientTxnError(err) && mayRetry && !res.headersSent) return true;
    log.error({ err }, 'POST /api/orders/:id/drop-remaining failed');
    if (!res.headersSent) (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
  return false;
};

// ── REFUND FLOW ───────────────────────────────────────────────────────────────
// Undoing a closed day's sale, or a backdated one, changes figures already
// reported and can clear a receivable: the superadmin's alone, whether by a
// refund, an exchange or a void. The open day's orders follow the permission.
const isPastSale = (order) => !!(order?.isBackdated || order?.isArchived);
async function pastSaleIsSuperadmins(req, res, next) {
  try {
    if (req.user?.role === 'superadmin' || !mongoose.Types.ObjectId.isValid(req.params.id)) return next();
    const order = await Order.findById(req.params.id, { isBackdated: 1, isArchived: 1 }).lean();
    if (isPastSale(order)) return res.status(403).json({ success: false, error: 'Only the superadmin can refund or exchange a past or backdated sale. Please ask them.' });
    return next();
  } catch (err) { return next(err); }
}
app.post('/api/orders/:id/refund', verifyToken, requireStaff, requirePermission('orders.refund'), pastSaleIsSuperadmins, async (req, res) => {
  await runWithStatsRetry(refundOnce, req, res);
});

// Retry wrapper - same reasoning as completeOrderOnce: this route also writes
// the singleton TenantStats/ProductStats counters inside its transaction.
const refundOnce = async (req, res, mayRetry) => {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const { reason, refundAmount, inventoryAction } = req.body;
    if (!reason?.trim()) return res.status(400).json({ success: false, error: 'Reason required.' });
    const order = await Order.findById(req.params.id).session(session);
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    if (order.status !== 'Completed') return res.status(400).json({ success: false, error: 'Can only refund Completed orders.' });
    if (order.transactionType === 'REFUND') return res.status(400).json({ success: false, error: 'Already refunded.' });
    // What is still refundable: the total less every partial refund already
    // paid back. Measuring against the face total let a full refund after a
    // partial one pay the partial share out a second time (784 back on a 448
    // sale). Exchanges are already netted into order.total.
    const alreadyRefunded = Number(order.refundedAmount) || 0;
    const refundable = Math.round((order.total - alreadyRefunded) * 100) / 100;
    if (refundable < 0.01) return res.status(400).json({ success: false, error: 'Nothing is left to refund on this order.' });
    const amt = Math.round((parseFloat(refundAmount) || refundable) * 100) / 100;
    if (!(amt >= 0.01) || amt > refundable + 0.001) return res.status(400).json({ success: false, error: `Refund amount must be between ₱0.01 and ₱${refundable.toFixed(2)}.` });
    // Items already returned by a partial refund went back to stock then. The
    // whole-order stock reversal below would put them back again, so once part
    // of an order has been returned, the rest goes back through partial refund.
    if (alreadyRefunded > 0 && (inventoryAction === 'Restock' || inventoryAction === 'Spoilage')) {
      return res.status(400).json({ success: false, error: 'Part of this order was already refunded. Use Partial Refund to return the remaining items to stock.' });
    }
    const reference = mkRef('REFUND', order.orderNumber);
    const lines = [
      ...saleRevenueLines({ gross: amt, vatAmount: vatShare(order, amt), side: 'debit' }),
      ...(await refundCreditLines(order, amt, session)),
    ];

    // --- INVENTORY / COGS REVERSAL ---
    // Only a FULL refund touches inventory & COGS (partial refunds adjust cash/revenue only).
    // Operator chooses per refund: 'Restock' (goods returned, put stock back & reverse COGS)
    // or 'Spoilage' (goods unusable, move COGS → waste expense). Complimentary orders carry
    // no COGS reversal here (cost was already expensed at completion).
    const isFullRefund = alreadyRefunded === 0 && Math.abs(amt - order.total) <= 0.01;
    const invAction = inventoryAction === 'Restock' || inventoryAction === 'Spoilage' ? inventoryAction : 'None';
    if (isFullRefund && invAction !== 'None' && !order.isComplimentary) {
      let totalCogs = 0;
      if (await tookNoStock(StockCard, order, session)) {
        // Nothing left the shelf with this sale, so nothing is put back.
        const cost = waitingCostOf(order, order.items.map(item => ({ item, qty: Number(item.quantity) || 0 })));
        lines.push(...waitingCostLines(cost, invAction));
        order.costPosted = +((Number(order.costPosted) || 0) - cost).toFixed(2);
      } else if (hasStockMoves(order)) {
        // Give back exactly what the sale took, at the cost it was taken at.
        const moves = movesToReturn(order);
        totalCogs = invAction === 'Restock'
          ? await restoreStockMoves(moves, { session, reference, remarks: `Refunded (Restock): ${order.orderNumber}` })
          : +moves.reduce((sum, m) => sum + m.value, 0).toFixed(2);
      } else {
        // An order from before stock moves were recorded: rebuilt from the recipe.
        const refundProducts = await loadProductsById(order.items.map(i => i.productId), session);
        for (const item of order.items) {
          const product = refundProducts.get(String(item.productId)) || null;
          if (!product) continue;

          let recipeToUse = product.baseRecipe || [];
          const sizeMatch = item.name.match(/\(([^)]+)\)$/);
          if (sizeMatch) {
            const sizeObj = product.sizes?.find(s => sameName(s.name, sizeMatch[1]));
            if (sizeObj && sizeObj.recipe?.length > 0) recipeToUse = sizeObj.recipe;
          }

          // LOGISTICS 1:1 FALLBACK - product has no recipe: reverse the linked stocked good.
          if (!recipeToUse.some(r => r.invId)) {
            const linkInv = await resolveLinkedInventory(product, item.productCode, session);
            if (linkInv) {
              const qtyUsed = item.quantity * baseUnitsPerSale(product, linkInv);
              if (invAction === 'Restock') {
                const restored = await Inventory.findOneAndUpdate(
                  { _id: linkInv._id }, { $inc: { stockQty: qtyUsed } }, { session, returnDocument: 'after' }
                );
                if (restored) {
                  totalCogs += (restored.unitCost * qtyUsed);
                  await StockCard.create([{
                    inventoryId: restored._id, itemName: restored.itemName, type: 'Adjustment',
                    reference, qtyChange: qtyUsed, balanceAfter: restored.stockQty,
                    remarks: `Refunded (Restock): ${item.name}`
                  }], { session });
                }
              } else {
                totalCogs += (linkInv.unitCost * qtyUsed);
              }
            }
          }

          // Collect every ingredient line: base recipe + add-on / modifier-option recipes.
          const recipes = [{ recipe: recipeToUse, label: item.name }];
          for (const selectedAddOn of (item.selectedAddOns || [])) {
            const resolvedRecipe = await resolveAddOnRecipe(product, selectedAddOn.name, session);
            if (resolvedRecipe?.length) recipes.push({ recipe: resolvedRecipe, label: `Add-on (${selectedAddOn.name})` });
          }

          for (const { recipe, label } of recipes) {
            for (const ing of recipe) {
              const invId = await resolveIngInvId(ing, session);
              if (!invId) continue;
              const qtyUsed = ing.qty * item.quantity;
              if (invAction === 'Restock') {
                const restored = await Inventory.findOneAndUpdate(
                  { _id: invId },
                  { $inc: { stockQty: qtyUsed } },
                  { session, returnDocument: 'after' }
                );
                if (!restored) continue;
                totalCogs += (restored.unitCost * qtyUsed);
                await StockCard.create([{
                  inventoryId: restored._id, itemName: restored.itemName, type: 'Adjustment',
                  reference, qtyChange: qtyUsed, balanceAfter: restored.stockQty,
                  remarks: `Refunded (Restock): ${label}`
                }], { session });
              } else {
                const invItem = await Inventory.findById(invId).session(session);
                if (invItem) totalCogs += (invItem.unitCost * qtyUsed);
              }
            }
          }
        }
      }

      if (totalCogs > 0) {
        if (invAction === 'Restock') {
          // Goods back on the shelf: DR Inventory / CR COGS
          lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: totalCogs, credit: 0 });
          lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: totalCogs });
        } else {
          // Goods unusable: reclass COGS → Spoilage (inventory stays gone)
          lines.push({ accountCode: '535000', accountName: 'Spoilage, Variance & Waste Expense', debit: totalCogs, credit: 0 });
          lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: totalCogs });
        }
      }
    }

    const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
    assertBalanced(lines, reference);
    await JournalEntry.create([{ date: new Date(), reference, description: `Refund for order ${order.orderNumber}: ${reason}`, lines, totalDebit, totalCredit }], { session });
    // Status moves off 'Completed' on ANY refund (partial or full) - the old
    // aggregation only ever counted status:'Completed' docs, so reverse the
    // full order here too, not just the refunded amount.
    await applyStatsDelta(order, -1, session);
    order.transactionType = 'REFUND';
    order.status = 'Refunded';
    // What has been credited back, so nothing downstream keeps treating the
    // face value as money still owed.
    order.refundedAmount = Math.round((((order.refundedAmount || 0) + amt)) * 100) / 100;
    order.voidReason = `REFUND: ${reason}`;
    await order.save({ session });
    await AuditLog.create({ userId: req.user?.name, action: 'ORDER_REFUNDED', targetReference: order.orderNumber, details: { reason, refundAmount: amt, inventoryAction: isFullRefund ? invAction : 'None (partial)', refundedBy: req.user?.name } });
    await session.commitTransaction(); session.endSession();
    emitToOps('orderUpdated', order); emitToMgr('erpUpdated');
    res.json({ success: true, order });
  } catch (err) {
    await session.abortTransaction(); session.endSession();
    if (isTransientTxnError(err) && mayRetry && !res.headersSent) return true;
    log.error({ err }, 'POST /api/orders/:id/refund failed');
    if (!res.headersSent) (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
  return false;
};

// ── PARTIAL REFUND (line-item + qty precise) ────────────────────────────────────
// Body: { items: [{ itemIndex, qty }], reason, inventoryAction: 'Restock'|'Spoilage'|'None' }
// Unlike /refund (whole-order, amount typed by the operator, terminal), this
// targets SPECIFIC lines and SPECIFIC quantities within them - "the customer is
// keeping 3 of the 5, only refund 2" - and can be called more than once on the
// same order as returns trickle in, as long as no line is ever refunded past
// what was ordered.
//
// Money: rather than re-derive VAT/discount from scratch for an arbitrary subset
// of lines (order-level discounts and VAT don't prorate cleanly line-by-line),
// the refund amount is each selected unit's share of the order's already-settled
// total - i.e. (gross of the units being returned) / (gross of the whole order)
// × order.total. Whatever discount/VAT treatment the sale actually got is
// carried through proportionally, never recomputed. Capped against what's
// already been refunded across prior partial passes so the running total can
// never exceed the order's collected amount.
app.post('/api/orders/:id/partial-refund', verifyToken, requireStaff, requirePermission('orders.refund'), pastSaleIsSuperadmins, async (req, res) => {
  await runWithStatsRetry(partialRefundOnce, req, res);
});

const partialRefundOnce = async (req, res, mayRetry) => {
  const session = await mongoose.startSession();
  // Aborts the transaction/session before responding - every validation
  // early-return below goes through this so a rejected request never leaves a
  // dangling started-but-never-resolved session.
  const fail = async (status, error) => {
    await session.abortTransaction(); session.endSession();
    res.status(status).json({ success: false, error });
    return false;
  };
  try {
    session.startTransaction();
    const { items: reqItems, reason, inventoryAction } = req.body || {};
    if (!reason?.trim()) return await fail(400, 'Reason required.');
    if (!Array.isArray(reqItems) || reqItems.length === 0) return await fail(400, 'Select at least one item to refund.');
    const order = await Order.findById(req.params.id).session(session);
    if (!order) return await fail(404, 'Order not found.');
    if (order.status !== 'Completed') return await fail(400, 'Can only refund Completed orders.');

    // Validate every requested line BEFORE mutating anything.
    const seenIdx = new Set();
    const validatedItems = [];
    for (const r of reqItems) {
      const idx = Number(r.itemIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= order.items.length) return await fail(400, `Invalid item index ${r.itemIndex}.`);
      if (seenIdx.has(idx)) return await fail(400, 'Duplicate item in the same refund - combine into one qty instead.');
      seenIdx.add(idx);
      const item = order.items[idx];
      const qty = Number(r.qty);
      const already = Number(item.refundedQty || 0);
      const maxQty = (Number(item.quantity) || 0) - already;
      if (!Number.isFinite(qty) || qty <= 0) return await fail(400, `Invalid qty for "${item.name}".`);
      if (qty > maxQty + 1e-6) return await fail(400, `Only ${maxQty} of "${item.name}" can still be refunded.`);
      validatedItems.push({ itemIndex: idx, qty, item });
    }

    // Proportional revenue share (see comment above) - never re-derives VAT/discount.
    const addOnTotal = (it) => (it.selectedAddOns || []).reduce((s, a) => s + Number(a.price || 0), 0);
    const orderGross = liveGross(order, addOnTotal);
    const refundGross = validatedItems.reduce((s, { qty, item }) => s + ((Number(item.price) || 0) + addOnTotal(item)) * qty, 0);
    const fraction = orderGross > 0 ? refundGross / orderGross : 0;
    const baseForRefund = order.isComplimentary ? (order.subtotal || 0) : (order.total || 0);
    const alreadyRefunded = Number(order.refundedAmount) || 0;   // exchanges are already netted into order.total
    const remainingRefundable = +(baseForRefund - alreadyRefunded).toFixed(2);
    if (remainingRefundable <= 0.005) return await fail(400, 'This order has already been fully refunded.');
    const refundAmount = Math.max(0, Math.min(+(baseForRefund * fraction).toFixed(2), remainingRefundable));

    const reference = await mkSeqRef('PARTIAL-REFUND');
    const lines = [];
    if (refundAmount > 0.005) {
      if (order.isComplimentary) {
        lines.push({ accountCode: '410000', accountName: 'Sales Revenue', debit: refundAmount, credit: 0 });
        lines.push({ accountCode: '540000', accountName: 'Complimentary Expense', debit: 0, credit: refundAmount });
      } else {
        lines.push(...saleRevenueLines({ gross: refundAmount, vatAmount: vatShare(order, refundAmount), side: 'debit' }));
        lines.push(...(await refundCreditLines(order, refundAmount, session)));
      }
    }

    // --- INVENTORY / COGS REVERSAL - scoped to the selected lines/qty only ---
    const invAction = inventoryAction === 'Restock' || inventoryAction === 'Spoilage' ? inventoryAction : 'None';
    let totalCogs = 0;
    const refundedItemsLog = [];
    const noStockTaken = invAction !== 'None' && await tookNoStock(StockCard, order, session);
    if (noStockTaken && !order.isComplimentary) {
      const cost = waitingCostOf(order, validatedItems);
      lines.push(...waitingCostLines(cost, invAction));
      order.costPosted = +((Number(order.costPosted) || 0) - cost).toFixed(2);
    }
    const partialRefundProducts = await loadProductsById(validatedItems.map(v => v.item.productId), session);
    for (const { itemIndex, qty, item } of validatedItems) {
      refundedItemsLog.push({ itemIndex, name: item.name, qty });
      item.refundedQty = +((Number(item.refundedQty) || 0) + qty).toFixed(6);
      if (invAction === 'None' || noStockTaken) continue;
      if (hasStockMoves(order)) {
        // This line's share of exactly what the sale took, at its cost then.
        const moves = movesToReturn(order, [{ lineIndex: itemIndex, qty }]);
        totalCogs += invAction === 'Restock'
          ? await restoreStockMoves(moves, { session, reference, remarks: `Partial refund (Restock): ${item.name}`, asBatch: true })
          : moves.reduce((sum, m) => sum + m.value, 0);
        continue;
      }

      const product = partialRefundProducts.get(String(item.productId)) || null;
      if (!product) continue;
      let recipeToUse = product.baseRecipe || [];
      const sizeMatch = item.name.match(/\(([^)]+)\)$/);
      if (sizeMatch) {
        const sizeObj = product.sizes?.find(s => sameName(s.name, sizeMatch[1]));
        if (sizeObj && sizeObj.recipe?.length > 0) recipeToUse = sizeObj.recipe;
      }

      // A returned batch gets no expiry/production date - it's undated stock
      // coming back, not a fresh delivery. Restocking via addBatch (not a flat
      // $inc) keeps expiryBatches in sync with stockQty either way.
      const restock = async (invId, qtyUsed, label) => {
        const invDoc = await Inventory.findById(invId).session(session);
        if (!invDoc) return;
        invDoc.expiryBatches = addBatch(invDoc.expiryBatches || [], {
          qty: qtyUsed, expiryDate: null, productionDate: null,
          receivedAt: new Date(), reference, unitCost: invDoc.unitCost || 0,
        });
        invDoc.expiryDate = soonestExpiry(invDoc.expiryBatches);
        invDoc.stockQty = +((invDoc.stockQty || 0) + qtyUsed).toFixed(6);
        await invDoc.save({ session });
        totalCogs += (invDoc.unitCost || 0) * qtyUsed;
        await StockCard.create([{
          inventoryId: invDoc._id, itemName: invDoc.itemName, type: 'Adjustment',
          reference, qtyChange: qtyUsed, balanceAfter: invDoc.stockQty,
          remarks: `Partial refund (Restock): ${label}`,
        }], { session });
      };

      // LOGISTICS 1:1 fallback - product has no recipe, reverse the linked stocked good.
      if (!recipeToUse.some(r => r.invId)) {
        const linkInv = await resolveLinkedInventory(product, item.productCode, session);
        if (linkInv) {
          const qtyUsed = qty * baseUnitsPerSale(product, linkInv);
          if (invAction === 'Restock') await restock(linkInv._id, qtyUsed, item.name);
          else totalCogs += (linkInv.unitCost || 0) * qtyUsed;
        }
      }

      // Base recipe + every selected add-on/modifier-option recipe.
      const recipes = [{ recipe: recipeToUse, label: item.name }];
      for (const selectedAddOn of (item.selectedAddOns || [])) {
        const resolvedRecipe = await resolveAddOnRecipe(product, selectedAddOn.name, session);
        if (resolvedRecipe?.length) recipes.push({ recipe: resolvedRecipe, label: `Add-on (${selectedAddOn.name})` });
      }
      for (const { recipe, label } of recipes) {
        for (const ing of recipe) {
          const invId = await resolveIngInvId(ing, session);
          if (!invId) continue;
          const qtyUsed = ing.qty * qty;
          if (invAction === 'Restock') {
            await restock(invId, qtyUsed, label);
          } else {
            const invItem = await Inventory.findById(invId).session(session);
            if (invItem) totalCogs += (invItem.unitCost || 0) * qtyUsed;
          }
        }
      }
    }

    if (totalCogs > 0 && !order.isComplimentary) {
      if (invAction === 'Restock') {
        lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: totalCogs, credit: 0 });
        lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: totalCogs });
      } else if (invAction === 'Spoilage') {
        lines.push({ accountCode: '535000', accountName: 'Spoilage, Variance & Waste Expense', debit: totalCogs, credit: 0 });
        lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: totalCogs });
      }
    }

    const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
    if (totalDebit > 0.005) {
      assertBalanced(lines, reference);
      await JournalEntry.create([{ date: new Date(), reference, description: `Partial refund for order ${order.orderNumber}: ${reason}`, lines, totalDebit, totalCredit }], { session });
    }

    // Only once every unit of every line has been refunded does the order
    // become terminally 'Refunded' - same stats treatment as a full refund.
    // Credited back off the sale. A partial refund leaves the order Completed
    // and its `total` untouched, so this is the only record that the debt is
    // now smaller - every A/R view nets it off.
    order.refundedAmount = Math.round((((order.refundedAmount || 0) + refundAmount)) * 100) / 100;
    // Paying off what is left settles the invoice: a refund can make an already
    // part-paid invoice fully settled without another peso arriving.
    if (!order.arSettled && !order.paidAtSale && order.paymentMethod !== 'Cash' && isFullySettled(order)) {
      order.arSettled = true;
      order.arSettledAt = new Date();
      order.arSettledAmount = order.arPaidAmount || 0;
    }

    const nowFullyRefunded = order.items.every(it => (Number(it.refundedQty) || 0) >= (Number(it.quantity) || 0) - 1e-6);
    if (nowFullyRefunded) {
      await applyStatsDelta(order, -1, session);
      order.transactionType = 'REFUND';
      order.status = 'Refunded';
    }
    order.refundHistory.push({
      reference, at: new Date(), by: req.user?.name || '', reason,
      inventoryAction: invAction, items: refundedItemsLog, amount: refundAmount,
    });
    await order.save({ session });
    await AuditLog.create({
      userId: req.user?.name, action: 'ORDER_PARTIAL_REFUNDED', targetReference: order.orderNumber,
      details: { reason, refundAmount, items: refundedItemsLog, inventoryAction: invAction, fullyRefunded: nowFullyRefunded, refundedBy: req.user?.name },
    });
    await session.commitTransaction(); session.endSession();
    emitToOps('orderUpdated', order); emitToMgr('erpUpdated');
    res.json({ success: true, order, refundAmount, fullyRefunded: nowFullyRefunded });
  } catch (err) {
    await session.abortTransaction(); session.endSession();
    if (isTransientTxnError(err) && mayRetry && !res.headersSent) return true;
    log.error({ err }, 'POST /api/orders/:id/partial-refund failed');
    if (!res.headersSent) (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
  return false;
};

// ── EXCHANGE (return some line(s)/qty, add a replacement item, net-settle) ──────
// Body: { returnItems: [{ itemIndex, qty }], newItems: [{ productId, quantity }],
//         reason, inventoryAction: 'Restock'|'Spoilage'|'None' }
// The replacement becomes a NEW line on this SAME order (addedViaExchange: true) -
// one receipt tells the whole story. Money nets to a single cash movement: the
// returned items' value (same proportional-of-order.total method as partial
// refund) against the new items' charge (plain price × qty, a real new sale, not
// prorated against anything). Whichever is bigger, the customer pays the
// difference or gets it back - never both a refund AND a separate charge.
// v1 scope: replacement items are base-product only (no size/add-on picker).
app.post('/api/orders/:id/exchange', verifyToken, requireStaff, requirePermission('orders.refund'), pastSaleIsSuperadmins, async (req, res) => {
  const session = await mongoose.startSession();
  const fail = async (status, error) => {
    await session.abortTransaction(); session.endSession();
    res.status(status).json({ success: false, error });
  };
  try {
    session.startTransaction();
    const { returnItems = [], newItems = [], reason, inventoryAction } = req.body || {};
    if (!reason?.trim()) return await fail(400, 'Reason required.');
    if (!Array.isArray(newItems) || newItems.length === 0) return await fail(400, 'An exchange needs at least one replacement item - use partial-refund for a plain return.');
    const order = await Order.findById(req.params.id).session(session);
    if (!order) return await fail(404, 'Order not found.');
    if (order.status !== 'Completed') return await fail(400, 'Can only exchange on Completed orders.');
    // Nothing was paid for a complimentary order, so an exchange has nothing to
    // give back - it used to pay the returned items' menu value out of cash
    // (P880 credited to Cash on Hand, order total -880).
    if (order.isComplimentary) return await fail(400, 'A complimentary order cannot be exchanged. Void it and ring the replacement up as a new complimentary order.');

    // --- Validate the return side (same rules as partial-refund) ---
    const seenIdx = new Set();
    const validatedReturns = [];
    for (const r of (Array.isArray(returnItems) ? returnItems : [])) {
      const idx = Number(r.itemIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= order.items.length) return await fail(400, `Invalid item index ${r.itemIndex}.`);
      if (seenIdx.has(idx)) return await fail(400, 'Duplicate item in the returned items.');
      seenIdx.add(idx);
      const item = order.items[idx];
      const qty = Number(r.qty);
      const already = Number(item.refundedQty || 0);
      const maxQty = (Number(item.quantity) || 0) - already;
      if (!Number.isFinite(qty) || qty <= 0) return await fail(400, `Invalid qty for "${item.name}".`);
      if (qty > maxQty + 1e-6) return await fail(400, `Only ${maxQty} of "${item.name}" can still be returned.`);
      validatedReturns.push({ itemIndex: idx, qty, item });
    }

    // --- Validate the replacement side + resolve each product ---
    const validatedNew = [];
    const exchangeNewProducts = await loadProductsById(newItems.map(x => x.productId), session);
    for (const n of newItems) {
      const qty = Number(n.quantity);
      if (!Number.isFinite(qty) || qty <= 0) return await fail(400, 'Replacement quantity must be greater than zero.');
      const product = exchangeNewProducts.get(String(n.productId)) || null;
      if (!product) return await fail(400, `Replacement product ${n.productId} not found.`);
      validatedNew.push({ product, qty });
    }

    // --- Money: returned value (proportional, same as partial-refund) ---
    const addOnTotal = (it) => (it.selectedAddOns || []).reduce((s, a) => s + Number(a.price || 0), 0);
    const orderGross = liveGross(order, addOnTotal);
    const returnGross = validatedReturns.reduce((s, { qty, item }) => s + ((Number(item.price) || 0) + addOnTotal(item)) * qty, 0);
    const returnFraction = orderGross > 0 ? returnGross / orderGross : 0;
    const baseForRefund = order.isComplimentary ? (order.subtotal || 0) : (order.total || 0);
    const alreadyRefunded = Number(order.refundedAmount) || 0;   // exchanges are already netted into order.total
    const remainingRefundable = Math.max(0, +(baseForRefund - alreadyRefunded).toFixed(2));
    const returnValue = Math.max(0, Math.min(+(baseForRefund * returnFraction).toFixed(2), remainingRefundable));

    // --- Money: replacement charge - a real new sale, not prorated ---
    const listCharge = +validatedNew.reduce((s, { product, qty }) => s + (Number(product.basePrice) || 0) * qty, 0).toFixed(2);
    // Under EXCLUSIVE pricing a product's price is its NET price and VAT is
    // added on top, so the replacement has to carry VAT the same way the
    // original sale did - charging the list price alone would hand over goods
    // with the VAT unbilled. Inclusive pricing already has the VAT inside.
    const exclusiveVat = (order.isVatInclusive === false && (order.vatRate || 0) > 0)
      ? +(listCharge * order.vatRate).toFixed(2)
      : 0;
    const newCharge = +(listCharge + exclusiveVat).toFixed(2);
    const netDelta = +(newCharge - returnValue).toFixed(2); // >0 customer owes more, <0 customer gets money back

    const reference = await mkSeqRef('EXCHANGE');
    const lines = [];
    const creditAcct = debitAccountFor(order.paymentMethod);
    // Two halves, posted separately rather than netted: goods went back (a
    // reversal carrying the VAT the original sale charged) and other goods went
    // out (a sale carrying VAT of its own). Netting them first would hide both,
    // and under exclusive pricing would reverse VAT that was never collected.
    if (returnValue > 0.005) {
      lines.push(...saleRevenueLines({ gross: returnValue, vatAmount: vatShare(order, returnValue), side: 'debit' }));
    }
    if (newCharge > 0.005) {
      const newVat = exclusiveVat || vatFromInclusive(newCharge, order.vatRate, order.isVatInclusive);
      lines.push(...saleRevenueLines({ gross: newCharge, vatAmount: newVat }));
    }
    if (Math.abs(netDelta) > 0.005) {
      // Money back on a split sale comes off what is still owed first, then
      // out of cash - the same rule a refund follows (refundCreditLines).
      if (netDelta > 0) lines.push({ accountCode: creditAcct.code, accountName: creditAcct.name, debit: netDelta, credit: 0 });
      else lines.push(...(await refundCreditLines(order, +(-netDelta).toFixed(2), session)));
    }

    // --- Inventory / COGS - return side (reuses the exact restock mechanism partial-refund uses) ---
    const invAction = inventoryAction === 'Restock' || inventoryAction === 'Spoilage' ? inventoryAction : 'None';
    let returnCogs = 0;
    const returnedItemsLog = [];
    const noStockTaken = invAction !== 'None' && await tookNoStock(StockCard, order, session);
    if (noStockTaken) {
      const cost = waitingCostOf(order, validatedReturns);
      lines.push(...waitingCostLines(cost, invAction));
      order.costPosted = +((Number(order.costPosted) || 0) - cost).toFixed(2);
    }
    const restock = async (invId, qtyUsed, label) => {
      const invDoc = await Inventory.findById(invId).session(session);
      if (!invDoc) return;
      invDoc.expiryBatches = addBatch(invDoc.expiryBatches || [], {
        qty: qtyUsed, expiryDate: null, productionDate: null,
        receivedAt: new Date(), reference, unitCost: invDoc.unitCost || 0,
      });
      invDoc.expiryDate = soonestExpiry(invDoc.expiryBatches);
      invDoc.stockQty = +((invDoc.stockQty || 0) + qtyUsed).toFixed(6);
      await invDoc.save({ session });
      returnCogs += (invDoc.unitCost || 0) * qtyUsed;
      await StockCard.create([{
        inventoryId: invDoc._id, itemName: invDoc.itemName, type: 'Adjustment',
        reference, qtyChange: qtyUsed, balanceAfter: invDoc.stockQty,
        remarks: `Exchange return (${invAction}): ${label}`,
      }], { session });
    };
    const exchangeReturnProducts = await loadProductsById(validatedReturns.map(v => v.item.productId), session);
    for (const { itemIndex, qty, item } of validatedReturns) {
      returnedItemsLog.push({ itemIndex, name: item.name, qty });
      item.refundedQty = +((Number(item.refundedQty) || 0) + qty).toFixed(6);
      if (invAction === 'None' || noStockTaken) continue;
      if (hasStockMoves(order)) {
        // This line's share of exactly what the sale took, at its cost then.
        const moves = movesToReturn(order, [{ lineIndex: itemIndex, qty }]);
        returnCogs += invAction === 'Restock'
          ? await restoreStockMoves(moves, { session, reference, remarks: `Exchange return (Restock): ${item.name}`, asBatch: true })
          : moves.reduce((sum, m) => sum + m.value, 0);
        continue;
      }
      const product = exchangeReturnProducts.get(String(item.productId)) || null;
      if (!product) continue;
      let recipeToUse = product.baseRecipe || [];
      const sizeMatch = item.name.match(/\(([^)]+)\)$/);
      if (sizeMatch) {
        const sizeObj = product.sizes?.find(s => sameName(s.name, sizeMatch[1]));
        if (sizeObj && sizeObj.recipe?.length > 0) recipeToUse = sizeObj.recipe;
      }
      if (!recipeToUse.some(r => r.invId)) {
        const linkInv = await resolveLinkedInventory(product, item.productCode, session);
        if (linkInv) {
          const qtyUsed = qty * baseUnitsPerSale(product, linkInv);
          if (invAction === 'Restock') await restock(linkInv._id, qtyUsed, item.name);
          else returnCogs += (linkInv.unitCost || 0) * qtyUsed;
        }
      }
      const recipes = [{ recipe: recipeToUse, label: item.name }];
      for (const selectedAddOn of (item.selectedAddOns || [])) {
        const resolvedRecipe = await resolveAddOnRecipe(product, selectedAddOn.name, session);
        if (resolvedRecipe?.length) recipes.push({ recipe: resolvedRecipe, label: `Add-on (${selectedAddOn.name})` });
      }
      for (const { recipe, label } of recipes) {
        for (const ing of recipe) {
          const invId = await resolveIngInvId(ing, session);
          if (!invId) continue;
          const qtyUsed = ing.qty * qty;
          if (invAction === 'Restock') await restock(invId, qtyUsed, label);
          else {
            const invItem = await Inventory.findById(invId).session(session);
            if (invItem) returnCogs += (invItem.unitCost || 0) * qtyUsed;
          }
        }
      }
    }

    // --- Inventory / COGS - replacement side: a REAL deduction, like a normal sale ---
    let newCogs = 0;
    const newItemsLog = [];
    // What the replacements take, against the lines they are added as - so a
    // later return of a replacement gives back exactly this (Order.stockMoves).
    const replacementMoves = [];
    let replacementLine = order.items.length;
    const belowZeroMode = await readNegativeStockMode(Settings, session);
    const exchangeBelowZero = [];
    const deduct = async (invId, qtyUsed, label) => {
      const updated = await Inventory.findOneAndUpdate(
        saleStockFilter(invId, qtyUsed, belowZeroMode, { respectReserved: false }),
        { $inc: { stockQty: -qtyUsed } },
        { session, returnDocument: 'after' }
      );
      if (!updated) throw Object.assign(new Error(`Insufficient stock for "${label}".${blockedNote(belowZeroMode)}`), { httpStatus: 400 });
      if (updated.expiryBatches?.length > 0) {
        const r = consumeBatches(updated.expiryBatches, qtyUsed);
        updated.expiryBatches = r.batches; updated.expiryDate = soonestExpiry(r.batches);
        await updated.save({ session });
      }
      newCogs += (updated.unitCost || 0) * qtyUsed;
      replacementMoves.push({ invId: String(updated._id), qty: +qtyUsed.toFixed(6), unitCost: updated.unitCost || 0, lineIndex: replacementLine });
      await StockCard.create([flagBelowZero({
        inventoryId: updated._id, itemName: updated.itemName, type: 'Sale',
        reference, qtyChange: -qtyUsed, balanceAfter: updated.stockQty, unitCost: updated.unitCost || 0,
        remarks: `Exchange replacement: ${label}`,
      }, exchangeBelowZero)], { session });
    };
    // Department resolution mirrors order-creation's category → department lookup.
    const defaultDept = BUSINESS_TYPE === 'log' ? 'Logistics' : 'Kitchen';
    const cats = await Category.find({ businessType: BUSINESS_TYPE, ...tenantScope(req) }, { name: 1, department: 1 }).session(session);
    const deptOf = (categoryName) => cats.find(c => sameName(c.name, categoryName))?.department || defaultDept;
    for (const { product, qty } of validatedNew) {
      let recipeToUse = product.baseRecipe || [];
      if (!recipeToUse.some(r => r.invId)) {
        const linkInv = await resolveLinkedInventory(product, product.productCode, session);
        if (linkInv) {
          const qtyUsed = qty * baseUnitsPerSale(product, linkInv);
          await deduct(linkInv._id, qtyUsed, product.name);
        }
      }
      for (const ing of recipeToUse) {
        const invId = await resolveIngInvId(ing, session);
        if (!invId) continue;
        await deduct(invId, ing.qty * qty, `${product.name} (${ing.name || invId})`);
      }
      order.items.push({
        productId: String(product._id), productCode: product.productCode || '', name: product.name,
        price: Number(product.basePrice) || 0, quantity: qty, refundedQty: 0,
        addedViaExchange: true, department: deptOf(product.category) || defaultDept,
        itemStatus: 'Received', selectedAddOns: [],
      });
      newItemsLog.push({ productId: String(product._id), name: product.name, qty });
      replacementLine += 1;
    }
    // Only an order that already records its stock moves gets these added: for
    // an older order, a partial record would make a later full reversal skip
    // the original lines (it would trust the record and find only these).
    if (hasStockMoves(order) && replacementMoves.length) {
      order.stockMoves = [...order.stockMoves, ...replacementMoves];
    }

    if (returnCogs > 0.005 || newCogs > 0.005) {
      const netCogs = +(newCogs - returnCogs).toFixed(2);
      if (Math.abs(netCogs) > 0.005) {
        if (netCogs > 0) lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: netCogs, credit: 0 });
        else lines.push({ accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 0, credit: -netCogs });
      }
      if (newCogs > 0.005) lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: 0, credit: newCogs });
      if (returnCogs > 0.005) {
        if (invAction === 'Restock') lines.push({ accountCode: '130000', accountName: 'Inventory Asset', debit: returnCogs, credit: 0 });
        else if (invAction === 'Spoilage') lines.push({ accountCode: '535000', accountName: 'Spoilage, Variance & Waste Expense', debit: returnCogs, credit: 0 });
      }
    }

    const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
    if (totalDebit > 0.005) {
      assertBalanced(lines, reference);
      await JournalEntry.create([{ date: new Date(), reference, description: `Exchange on order ${order.orderNumber}: ${reason}`, lines, totalDebit, totalCredit }], { session });
    }

    order.subtotal = +((order.subtotal || 0) + netDelta).toFixed(2);
    order.total = +((order.total || 0) + netDelta).toFixed(2);
    order.refundHistory.push({
      reference, at: new Date(), by: req.user?.name || '', reason: `EXCHANGE: ${reason}`,
      inventoryAction: invAction, items: returnedItemsLog, amount: returnValue,
    });
    if (exchangeBelowZero.length) order.belowZeroItems = [...(order.belowZeroItems || []).filter(x => !exchangeBelowZero.some(r => r.invId === x.invId)), ...exchangeBelowZero];
    await order.save({ session });
    await AuditLog.create({
      userId: req.user?.name, action: 'ORDER_EXCHANGED', targetReference: order.orderNumber,
      details: { reason, returnedItems: returnedItemsLog, newItems: newItemsLog, returnValue, newCharge, netDelta, inventoryAction: invAction, exchangedBy: req.user?.name },
    });
    await session.commitTransaction(); session.endSession();
    emitToOps('orderUpdated', order); emitToMgr('erpUpdated');
    alertBelowZero(req, order, exchangeBelowZero);
    res.json({ success: true, order, returnValue, newCharge, netDelta });
  } catch (err) {
    await session.abortTransaction(); session.endSession();
    if (err?.httpStatus) return res.status(err.httpStatus).json({ success: false, error: err.message });
    log.error({ err }, 'POST /api/orders/:id/exchange failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// --- DISPATCH STATUS UPDATE ---
app.patch('/api/orders/:id/dispatch', verifyToken, requireStaff, permit('orders.manage'), async (req, res) => {
  try {
    const { dispatchStatus } = req.body;
    const order = await Order.findByIdAndUpdate(req.params.id, { dispatchStatus }, { returnDocument: 'after' });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
    emitToOps('orderUpdated', order);
    res.json({ success: true, order });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});
}

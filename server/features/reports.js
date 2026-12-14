// reports routes - moved verbatim from server.js (feature-driven restructure).
// All models/helpers/middleware still live in server.js and arrive via ctx.
/* eslint-disable no-unused-vars */
import { isTransferOrder } from '../lib/stockTransfer.js';
import { atomic } from '../lib/atomicRoute.js';
import { sameName, nameKeyOf } from '../lib/caps.js';
import { roundMoney } from '../lib/money.js';
import { buildCashFlow } from '../lib/cashFlow.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { businessDateStr, businessTimeZone } from '../lib/businessTime.js';
import { basePerPack } from '../lib/units.js';
import { inventorySold } from '../lib/inventorySold.js';
import { bucketFor, resolveClientKey, RECEIVABLE_STATUSES, isReceivableStatus, arBalance } from '../lib/credit.js';
import { captureError } from '../lib/errorLog.js';
import { sectionAncestor } from '../lib/chartOfAccounts.js';
import { buildBalanceSheet } from '../lib/consolidate.js';
import { AR_PAYMENT_METHOD_FILTER } from '../lib/ledger.js';
import { itemSuppliers } from '../lib/itemSuppliers.js';
import { readCommissionRules, loadCommissionRulesFrom, commissionsFromDb, COMMISSION_RULES_KEY } from '../lib/commissions.js';


// A sale belongs to the day it was COMPLETED (paid / released), not the day the
// order was first made: a reservation made Monday and paid Wednesday is
// Wednesday's sale - the same day its journal entry posts. Orders from before
// completedAt was kept fall back to their created date.
const saleWhen = (from, to) => {
  const r = {};
  if (from) r.$gte = from;
  if (to) r.$lte = to;
  return { $or: [{ completedAt: r }, { completedAt: null, createdAt: r }] };
};
const addSaleRange = (match, from, to) => {
  if (!from && !to) return match;
  match.$and = [...(match.$and || []), saleWhen(from, to)];
  return match;
};
const SALE_DATE_EXPR = { $ifNull: ['$completedAt', '$createdAt'] };

export default function registerReports(ctx) {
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
    WALK_IN_CUSTOMER_CODE,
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
    TenantStats,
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
    RefreshSessionSchema,
    RefreshSession,
    RoleSchema,
    Role,
    AuditLogSchema,
    AuditLog,
    ChangeRequest,
    DiscountSchema,
    Discount,
    SupplierSchema,
    Supplier,
    Bill,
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
    Advance,
    RevolvingFund,
    RevolvingFundTxSchema,
    RevolvingFundTx,
    verifyToken,
    verifyClientToken,
    requireSuperAdmin,
    requireSuperOrAdmin,
    verifyOrderAuth,
    requirePermission,
    requireUserAdmin,
  } = ctx;

  // Reporting gates (superadmin bypasses inside requirePermission); requireStaff is the floor.
  const canViewReports   = [requireStaff, requirePermission('reports.view')];
  const canViewAnalytics = [requireStaff, requirePermission('analytics.view')];

// ============================================================
// PROFIT & LOSS REPORT  (date range, revenue vs expense)
// ============================================================
app.get('/api/reports/pnl', verifyToken, ...canViewReports, async (req, res) => {
  try {
    const { start, end } = req.query;
    const startDate = start ? dayStart(start) : dayStart(businessDateStr());
    const endDate = end ? dayEnd(end) : dayEnd(businessDateStr());

    const agg = await JournalEntry.aggregate([
      { $match: { date: { $gte: startDate, $lte: endDate } } },
      { $unwind: '$lines' },
      { $group: {
          _id: '$lines.accountCode',
          accountName: { $first: '$lines.accountName' },
          totalDebit:  { $sum: { $ifNull: ['$lines.debit',  0] } },
          totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } },
      }},
      { $sort: { _id: 1 } }
    ]);

    // Revenue/COGS/OpEx as before, PLUS a proper split for the two accounts
    // this endpoint used to mix in by mistake: 'other-income' (800000-family)
    // was being folded into Revenue, and 900000-family expenses were folded
    // into flat OpEx - both inflate/deflate the wrong line and hide the
    // "non-operating" distinction a normal income statement keeps separate.
    // /api/reports/pnl-monthly already got this right; this brings the
    // single-period view in line with it.
    const revenue = [], otherIncome = [], cogs = [], opex = [], otherExpense = [];
    let totalRevenue = 0, totalOtherIncome = 0, totalCogs = 0, totalOpex = 0, totalOtherExpense = 0, totalContraRevenue = 0;

    for (const r of agg) {
      const code = r._id;
      const meta = acctMeta(code);
      const balance = (r.totalCredit || 0) - (r.totalDebit || 0); // revenue = credit-balance
      const expBalance = (r.totalDebit || 0) - (r.totalCredit || 0); // expense = debit-balance

      if (!meta) continue;
      if (meta.type === 'revenue') {
        revenue.push({ code, name: meta.name, amount: +balance.toFixed(2) });
        totalRevenue += balance;
      } else if (meta.type === 'other-income') {
        otherIncome.push({ code, name: meta.name, amount: +balance.toFixed(2) });
        totalOtherIncome += balance;
      } else if (meta.type === 'contra-revenue') {
        revenue.push({ code, name: meta.name, amount: -(+expBalance.toFixed(2)) });
        totalContraRevenue += expBalance;
      } else if (meta.type === 'expense' && meta.cogs) {
        cogs.push({ code, name: meta.name, amount: +expBalance.toFixed(2) });
        totalCogs += expBalance;
      } else if (meta.type === 'expense' && String(code).startsWith('9')) {
        otherExpense.push({ code, name: meta.name, amount: +expBalance.toFixed(2) });
        totalOtherExpense += expBalance;
      } else if (meta.type === 'expense') {
        opex.push({ code, name: meta.name, amount: +expBalance.toFixed(2) });
        totalOpex += expBalance;
      }
    }

    // Sectioned view (a named group with its own subtotal - "Payroll &
    // Benefits", "Current Assets", etc.) so a screen can render grouped
    // subtotals the way a formal report does, instead of one flat list per
    // bucket. Built from the SAME rows above, just re-bucketed by
    // sectionAncestor() - purely a presentation grouping, doesn't change any
    // total computed above.
    const sectionize = (items) => {
      const bySection = new Map();
      for (const item of items) {
        const sec = sectionAncestor(item.code, acctMeta) || { code: item.code, name: item.name };
        if (!bySection.has(sec.code)) bySection.set(sec.code, { code: sec.code, name: sec.name, items: [], total: 0 });
        const bucket = bySection.get(sec.code);
        bucket.items.push(item);
        bucket.total = +(bucket.total + item.amount).toFixed(2);
      }
      return [...bySection.values()].sort((a, b) => a.code.localeCompare(b.code));
    };

    const netRevenue = totalRevenue - totalContraRevenue;
    const grossProfit = netRevenue - totalCogs;
    // Matches pnl-monthly's formula: gross profit, less operating expenses,
    // plus other income, less other (non-operating) expenses.
    const netIncome = grossProfit - totalOpex + totalOtherIncome - totalOtherExpense;

    res.json({
      success: true,
      period: { start: startDate, end: endDate },
      revenue, otherIncome, cogs, opex, otherExpense,
      sections: { revenue: sectionize(revenue), cogs: sectionize(cogs), opex: sectionize(opex), otherIncome: sectionize(otherIncome), otherExpense: sectionize(otherExpense) },
      totals: {
        revenue: +totalRevenue.toFixed(2),
        contraRevenue: +totalContraRevenue.toFixed(2),
        netRevenue: +netRevenue.toFixed(2),
        cogs: +totalCogs.toFixed(2),
        grossProfit: +grossProfit.toFixed(2),
        grossMargin: netRevenue > 0 ? +((grossProfit / netRevenue) * 100).toFixed(2) : 0,
        opex: +totalOpex.toFixed(2),
        otherIncome: +totalOtherIncome.toFixed(2),
        otherExpense: +totalOtherExpense.toFixed(2),
        netIncome: +netIncome.toFixed(2),
        netMargin: netRevenue > 0 ? +((netIncome / netRevenue) * 100).toFixed(2) : 0,
      }
    });
  } catch (err) {
    log.error({ err }, 'P&L report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// INVENTORY TURNOVER RATIO - COGS over a period ÷ average inventory value.
// COGS reuses the same accountCode/meta.cogs aggregation as /api/reports/pnl.
// Average inventory value is a 2-point (start, end) approximation: END is the
// current stockQty × unitCost (same math as /api/inventory/revalue's read-only
// onHand calc); START is reconstructed per item from the latest StockCard
// entry at or before the period start (balanceAfter × unitCost at that time),
// falling back to current stock for items with no history that far back.
// There is no daily inventory-valuation snapshot in this app, so this is an
// estimate, not an exact historical figure - the response says so explicitly.
// ============================================================
app.get('/api/reports/inventory-turnover', verifyToken, ...canViewReports, async (req, res) => {
  try {
    const { start, end } = req.query;
    const startDate = start ? dayStart(start) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const endDate = end ? dayEnd(end) : new Date();
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };

    const [agg, items] = await Promise.all([
      JournalEntry.aggregate([
        { $match: { date: { $gte: startDate, $lte: endDate } } },
        { $unwind: '$lines' },
        { $group: {
            _id: '$lines.accountCode',
            totalDebit:  { $sum: { $ifNull: ['$lines.debit',  0] } },
            totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } },
        }},
      ]),
      Inventory.find(bizScope, { stockQty: 1, unitCost: 1 }).lean(),
    ]);

    let cogs = 0;
    for (const r of agg) {
      const meta = acctMeta(r._id);
      if (meta?.type === 'expense' && meta.cogs) cogs += (r.totalDebit || 0) - (r.totalCredit || 0);
    }

    const endValue = items.reduce((s, i) => s + (i.stockQty || 0) * (i.unitCost || 0), 0);

    const invIds = items.map(i => String(i._id));
    const startSnapshots = invIds.length ? await StockCard.aggregate([
      { $match: { inventoryId: { $in: invIds }, date: { $lte: startDate } } },
      { $sort: { date: -1 } },
      { $group: { _id: '$inventoryId', balanceAfter: { $first: '$balanceAfter' }, unitCost: { $first: '$unitCost' } } },
    ]) : [];
    const snapMap = new Map(startSnapshots.map(s => [s._id, s]));
    const startValue = items.reduce((s, i) => {
      const snap = snapMap.get(String(i._id));
      const val = snap ? (snap.balanceAfter || 0) * (snap.unitCost || 0) : (i.stockQty || 0) * (i.unitCost || 0);
      return s + val;
    }, 0);

    const avgInventoryValue = (startValue + endValue) / 2;
    const turnoverRatio = avgInventoryValue > 0 ? +((cogs / avgInventoryValue).toFixed(2)) : null;

    res.json({
      success: true,
      period: { start: startDate, end: endDate },
      cogs: +cogs.toFixed(2),
      startValue: +startValue.toFixed(2),
      endValue: +endValue.toFixed(2),
      avgInventoryValue: +avgInventoryValue.toFixed(2),
      turnoverRatio,
      estimate: true,
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// MONTHLY P&L - per-account amounts bucketed by month (parent/child + ratios computed client-side)
// ============================================================
app.get('/api/reports/pnl-monthly', verifyToken, ...canViewReports, requirePermission('screen.reports.pnlmonthly'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const startDate = start ? dayStart(start) : new Date(new Date().getFullYear(), 0, 1);
    const endDate = end ? dayEnd(end) : dayEnd(businessDateStr());

    const agg = await JournalEntry.aggregate([
      { $match: { date: { $gte: startDate, $lte: endDate } } },
      { $unwind: '$lines' },
      { $group: {
        _id: { code: '$lines.accountCode', ym: { $dateToString: { format: '%Y-%m', date: '$date' } } },
        name:   { $first: '$lines.accountName' },
        debit:  { $sum: { $ifNull: ['$lines.debit', 0] } },
        credit: { $sum: { $ifNull: ['$lines.credit', 0] } },
      }},
    ]);

    // Ordered list of YYYY-MM buckets spanning the range (incl. empty months).
    const months = [];
    { const d = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
      const last = new Date(endDate.getFullYear(), endDate.getMonth(), 1);
      while (d <= last) { months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); d.setMonth(d.getMonth() + 1); } }

    const sectionOf = (code, meta) => {
      if (!meta) return null;
      if (meta.type === 'revenue') return 'revenue';
      if (meta.type === 'other-income') return 'otherincome';
      if (meta.type === 'contra-revenue') return 'contra';
      if (meta.type === 'expense' && meta.cogs) return 'cogs';
      if (meta.type === 'expense') return String(code).startsWith('9') ? 'otherexpense' : 'opex';
      return null; // balance-sheet accounts excluded from P&L
    };

    const accounts = {};
    for (const r of agg) {
      const { code, ym } = r._id;
      const meta = acctMeta(code);
      const section = sectionOf(code, meta);
      if (!section) continue;
      const amt = (section === 'revenue' || section === 'otherincome') ? (r.credit - r.debit) : (r.debit - r.credit);
      if (!accounts[code]) {
        const parentCode = meta.parent || code;
        accounts[code] = { code, name: meta.name || r.name, section, parentCode,
          parentName: ACCOUNTS[parentCode]?.name || meta.name || r.name, byMonth: {}, total: 0 };
      }
      accounts[code].byMonth[ym] = +( (accounts[code].byMonth[ym] || 0) + amt ).toFixed(2);
      accounts[code].total = +(accounts[code].total + amt).toFixed(2);
    }
    const accountList = Object.values(accounts).sort((a, b) => a.code.localeCompare(b.code));

    const blank = () => Object.fromEntries(months.map(m => [m, 0]));
    const sec = { revenue: blank(), contra: blank(), cogs: blank(), opex: blank(), otherincome: blank(), otherexpense: blank() };
    for (const a of accountList) for (const [m, v] of Object.entries(a.byMonth)) if (sec[a.section] && m in sec[a.section]) sec[a.section][m] += v;
    const netRevenue = blank(), grossProfit = blank(), netIncome = blank();
    for (const m of months) {
      netRevenue[m]  = +(sec.revenue[m] - sec.contra[m]).toFixed(2);
      grossProfit[m] = +(netRevenue[m] - sec.cogs[m]).toFixed(2);
      // Net income = gross profit − operating expenses + other income − other expenses
      netIncome[m]   = +(grossProfit[m] - sec.opex[m] + sec.otherincome[m] - sec.otherexpense[m]).toFixed(2);
      for (const k of Object.keys(sec)) sec[k][m] = +sec[k][m].toFixed(2);
    }
    const sum = (o) => +Object.values(o).reduce((s, v) => s + v, 0).toFixed(2);

    res.json({
      success: true, period: { start: startDate, end: endDate }, months, accounts: accountList,
      monthTotals: { revenue: sec.revenue, contra: sec.contra, cogs: sec.cogs, opex: sec.opex, otherincome: sec.otherincome, otherexpense: sec.otherexpense, netRevenue, grossProfit, netIncome },
      grandTotals: {
        revenue: sum(sec.revenue), contra: sum(sec.contra), netRevenue: sum(netRevenue),
        cogs: sum(sec.cogs), grossProfit: sum(grossProfit), opex: sum(sec.opex),
        otherincome: sum(sec.otherincome), otherexpense: sum(sec.otherexpense), netIncome: sum(netIncome),
      },
    });
  } catch (err) { log.error({ err }, 'pnl-monthly failed'); (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ============================================================
// BALANCE SHEET (point-in-time: as-of date)
// ============================================================
app.get('/api/reports/balance-sheet', verifyToken, ...canViewReports, async (req, res) => {
  try {
    const asOf = req.query.asOf ? dayEnd(req.query.asOf) : dayEnd(businessDateStr());

    const agg = await JournalEntry.aggregate([
      { $match: { date: { $lte: asOf } } },
      { $unwind: '$lines' },
      { $group: {
          _id: '$lines.accountCode',
          accountName: { $first: '$lines.accountName' },
          totalDebit:  { $sum: { $ifNull: ['$lines.debit',  0] } },
          totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } },
      }},
      { $sort: { _id: 1 } }
    ]);

    // Classification lives in lib/consolidate.js so this report and the
    // consolidated cross-branch books cannot drift apart - they were duplicate
    // implementations of the same rules, which is exactly how a branch total
    // ends up disagreeing with the branch's own balance sheet.
    const bsRows = agg.map(r => ({
      code: r._id, name: r.accountName,
      debit: r.totalDebit || 0, credit: r.totalCredit || 0,
    }));
    const bs = buildBalanceSheet(bsRows, acctMeta);
    const { assets, liabilities, equity } = bs;

    res.json({
      success: true,
      asOf,
      assets, liabilities, equity,
      sections: bs.sections,
      totals: bs.totals
    });
  } catch (err) {
    log.error({ err }, 'Balance sheet failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// MONTHLY BALANCE SHEET - cumulative balance as-of each month-end across a range
// ============================================================
app.get('/api/reports/balance-sheet-monthly', verifyToken, ...canViewReports, requirePermission('screen.reports.bsmonthly'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const startDate = start ? dayStart(start) : new Date(new Date().getFullYear(), 0, 1);
    const endDate = end ? dayEnd(end) : dayEnd(businessDateStr());

    const agg = await JournalEntry.aggregate([
      { $match: { date: { $lte: endDate } } }, // everything up to range end (balances are cumulative)
      { $unwind: '$lines' },
      { $group: {
        _id: { code: '$lines.accountCode', ym: { $dateToString: { format: '%Y-%m', date: '$date' } } },
        debit: { $sum: { $ifNull: ['$lines.debit', 0] } }, credit: { $sum: { $ifNull: ['$lines.credit', 0] } },
      }},
    ]);

    const months = [];
    { const d = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
      const last = new Date(endDate.getFullYear(), endDate.getMonth(), 1);
      while (d <= last) { months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); d.setMonth(d.getMonth() + 1); } }
    const inRange = new Set(months);

    const acct = {};            // code -> { meta, changes: {ym: signedDelta} }
    const earnings = {};        // ym -> net income delta
    for (const r of agg) {
      const { code, ym } = r._id; const meta = acctMeta(code); if (!meta) continue;
      if (meta.type === 'asset') (acct[code] ??= { meta, changes: {} }).changes[ym] = (acct[code].changes[ym] || 0) + (r.debit - r.credit);
      else if (meta.type === 'liability' || meta.type === 'equity') (acct[code] ??= { meta, changes: {} }).changes[ym] = (acct[code].changes[ym] || 0) + (r.credit - r.debit);
      else {
        let d;
        if (meta.type === 'revenue' || meta.type === 'other-income') d = r.credit - r.debit;
        else d = -(r.debit - r.credit); // contra + expense reduce earnings
        earnings[ym] = (earnings[ym] || 0) + d;
      }
    }

    const allMonths = [...new Set([...Object.values(acct).flatMap(a => Object.keys(a.changes)), ...Object.keys(earnings), ...months])].sort();
    const lastM = months[months.length - 1];

    const mk = (type) => Object.entries(acct).filter(([, a]) => a.meta.type === type).map(([code, a]) => {
      const byMonth = {}; let run = 0;
      for (const ym of allMonths) { run += a.changes[ym] || 0; if (inRange.has(ym)) byMonth[ym] = +run.toFixed(2); }
      return { code, name: a.meta.name, parentCode: a.meta.parent || code, parentName: ACCOUNTS[a.meta.parent || code]?.name || a.meta.name, byMonth, total: byMonth[lastM] || 0 };
    }).sort((x, y) => x.code.localeCompare(y.code));

    const assets = mk('asset'), liabilities = mk('liability'), equity = mk('equity');
    { const byMonth = {}; let run = 0; for (const ym of allMonths) { run += earnings[ym] || 0; if (inRange.has(ym)) byMonth[ym] = +run.toFixed(2); }
      equity.push({ code: '330000', name: 'Retained Earnings (computed)', parentCode: '300000', parentName: 'Equity', byMonth, total: byMonth[lastM] || 0 }); }

    const tot = (rows) => months.reduce((o, m) => { o[m] = +rows.reduce((s, r) => s + (r.byMonth[m] || 0), 0).toFixed(2); return o; }, {});
    res.json({ success: true, period: { start: startDate, end: endDate }, months, asOf: lastM, assets, liabilities, equity,
      monthTotals: { assets: tot(assets), liabilities: tot(liabilities), equity: tot(equity) } });
  } catch (err) { log.error({ err }, 'bs-monthly failed'); (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.get('/api/analytics/dashboard', verifyToken, ...canViewAnalytics, async (req, res) => {
  try {
    const now        = new Date();
    // The sales panel's period: today by default, or ?start=&end= (YYYY-MM-DD).
    // Days are the business's own (Manila), not the server clock's - a server
    // on UTC started "today" at 8 in the morning.
    const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    const periodStartKey = isDay(req.query.start) ? String(req.query.start) : businessDateStr();
    const periodEndKey = isDay(req.query.end) && String(req.query.end) >= periodStartKey ? String(req.query.end) : (isDay(req.query.start) ? periodStartKey : businessDateStr());
    const todayStart = dayStart(periodStartKey);
    const periodEnd  = dayEnd(periodEndKey);
    const day30ago   = new Date(now.getTime() - 30 * 86400000);
    const day60ago   = new Date(now.getTime() - 60 * 86400000);
    // Every query below MUST be scoped - this dashboard previously had zero
    // businessType/tenant scoping, so an fb deployment sharing a DB with a log
    // deployment (or any leftover cross-type docs) leaked into every number here.
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };

    // ── Run DB aggregations in parallel (no full table scan into memory) ──────
    const [todayAgg, tenantStatsAgg, dailyAgg, productStats, orders30d, orders7d, inventoryItems] =
      await Promise.all([

      // 1. Today's KPIs
      Order.aggregate([
        { $match: { ...bizScope, status: 'Completed', ...saleWhen(todayStart, periodEnd) } },
        { $group: {
          _id: null,
          gross:      { $sum: '$subtotal' },
          revNonComp: { $sum: { $cond: ['$isComplimentary', 0, '$total'] } },
          discounts:  { $sum: { $cond: ['$isComplimentary', '$subtotal', { $ifNull: ['$discount', 0] }] } },
          comp:       { $sum: { $cond: ['$isComplimentary', '$subtotal', 0] } },
          count:      { $sum: 1 },
          nonCompCount: { $sum: { $cond: ['$isComplimentary', 0, 1] } },
        }}
      ]),

      // 2. All-time totals - O(shard count) read from the running counters
      //    (TenantStats in server.js, kept up to date by applyStatsDelta in
      //    orders.js on every completion/void/refund) instead of scanning every
      //    completed order this tenant has ever had, on every dashboard load.
      //    TenantStats is sharded (see server.js), so sum across shards.
      TenantStats.aggregate([
        { $match: bizScope },
        { $group: {
          _id: null,
          cumulativeRevenue: { $sum: '$cumulativeRevenue' },
          cumulativeComp: { $sum: '$cumulativeComp' },
          cumulativeOrderCount: { $sum: '$cumulativeOrderCount' },
          cumulativeNonCompCount: { $sum: '$cumulativeNonCompCount' },
        } },
      ]),

      // 3. Daily revenue - last 60 days (grouped in Manila time)
      Order.aggregate([
        { $match: { ...bizScope, status: 'Completed', createdAt: { $gte: day60ago } } },
        { $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: businessTimeZone() } },
          net:  { $sum: { $cond: ['$isComplimentary', 0, '$total'] } },
          count: { $sum: 1 },
        }},
        { $sort: { _id: 1 } },
      ]),

      // 4. Product tallies - O(1)-ish read from ProductStats instead of an
      //    $unwind across all history. Size-variant merge into base product
      //    names ("Latte (Large)" → "Latte") still happens in JS below.
      ProductStats.find(bizScope, { productName: 1, cumulativeQty: 1, cumulativeRevenue: 1 }).lean(),

      // 5. Last-30d orders with items (for raw-material velocity)
      Order.find(
        { ...bizScope, status: 'Completed', createdAt: { $gte: day30ago } },
        { items: 1, createdAt: 1 }
      ).lean(),

      // 6. Last-7d orders with items
      Order.find(
        { ...bizScope, status: 'Completed', createdAt: { $gte: new Date(now.getTime() - 7 * 86400000) } },
        { items: 1, createdAt: 1 }
      ).lean(),

      // 7. Inventory (needed for velocity + stock KPIs) - include unit fields so the
      //    UI can display kg/L/pcs correctly (effectiveDisplay needs unit/displayUnit/unitMultiplier).
      Inventory.find(bizScope, { itemCode: 1, itemName: 1, stockQty: 1, unitCost: 1, unit: 1, displayUnit: 1, unitMultiplier: 1, packSize: 1, lowStockThreshold: 1, createdAt: 1 }).lean(),
    ]);

    // ── Today KPIs ─────────────────────────────────────────────────────────────
    const td = todayAgg[0] || {};
    const todayGross    = td.gross || 0;
    const todayRevenue  = td.revNonComp || 0;
    const todayDiscounts= td.discounts || 0;
    const todayComp     = td.comp || 0;
    const todayCount    = td.count || 0;
    const todayAvg      = (td.nonCompCount || 0) > 0 ? todayRevenue / td.nonCompCount : 0;

    // ── All-time totals ─────────────────────────────────────────────────────────
    const at = tenantStatsAgg[0] || {};
    const totalAllTimeRevenue       = at.cumulativeRevenue     || 0;
    const totalAllTimeComplimentary = at.cumulativeComp        || 0;
    const totalAllTimeOrders        = at.cumulativeOrderCount  || 0;

    // ── Daily revenue list ─────────────────────────────────────────────────────
    let bestDay = { date: 'N/A', revenue: 0 };
    const dailyRevenue = dailyAgg.map(({ _id, net, count }) => {
      const label = new Date(_id + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      if (net > bestDay.revenue) bestDay = { date: label, revenue: net };
      return { date: label, revenue: net, count };
    });

    // ── Top products: merge size variants ("Latte (Large)" → "Latte") then take top 5 ──
    const tpMerged = {};
    for (const r of productStats) {
      const base = (r.productName || 'Unknown').replace(/\s*\(.*?\)\s*$/, '').trim() || 'Unknown';
      if (!tpMerged[base]) tpMerged[base] = { name: base, qty: 0, revenue: 0 };
      tpMerged[base].qty += r.cumulativeQty || 0;
      tpMerged[base].revenue += r.cumulativeRevenue || 0;
    }
    const topProducts = Object.values(tpMerged).sort((a, b) => b.qty - a.qty).slice(0, 5);

    // ── Raw-material velocity (weighted ADU: 70% last-7d, 30% last-30d) ────────
    // These use small time-scoped order sets - not the full history
    const [products] = await Promise.all([
      Product.find(bizScope, { name: 1, productCode: 1, baseRecipe: 1, sizes: 1, addOns: 1, isAvailable: 1, isArchived: 1 }).lean(),
    ]);

    // Low-stock filter: an inventory item is hidden from the low-stock list when it is
    // linked ONLY to removed products - either 86'd (isAvailable=false) or actually
    // deleted (isArchived=true, set by DELETE /api/products/:id, which soft-archives
    // rather than hard-deleting). Both signals must be checked: a "Delete" in the
    // Products UI only flips isArchived, leaving isAvailable untouched, so checking
    // isAvailable alone let deleted products keep counting as active here. Items not
    // tied to any product (standalone raw materials) are unaffected.
    const recipeInvIds = (p) => [
      ...(p.baseRecipe || []),
      ...((p.sizes || []).flatMap(s => s.recipe || [])),
      ...((p.addOns || []).flatMap(a => a.recipe || [])),
    ].map(r => r && r.invId).filter(Boolean).map(String);
    const collectLinks = (prods) => {
      const names = new Set(), codes = new Set(), invIds = new Set();
      for (const p of prods) {
        if (p.name) names.add(p.name.toLowerCase());
        if (p.productCode) codes.add(p.productCode);
        for (const id of recipeInvIds(p)) invIds.add(id);
      }
      return { names, codes, invIds };
    };
    const isRemovedProduct = (p) => p.isArchived === true || p.isAvailable === false;
    const activeLinks  = collectLinks(products.filter(p => !isRemovedProduct(p)));
    const removedLinks = collectLinks(products.filter(p => isRemovedProduct(p)));
    const linkedToSet = (set, item) =>
      set.invIds.has(String(item._id)) ||
      (item.itemCode && set.codes.has(item.itemCode)) ||
      (item.itemName && set.names.has(item.itemName.toLowerCase()));
    const isRemovedProductStock = (item) => linkedToSet(removedLinks, item) && !linkedToSet(activeLinks, item);
    // LOG 1:1: inventory keyed by code/name to back recipe-less products.
    const invByCodeVel = {}, invByNameVel = {};
    inventoryItems.forEach(i => { if (i.itemCode) invByCodeVel[i.itemCode] = i; if (i.itemName) invByNameVel[i.itemName] = i; });

    const computeUsage = (subset) => {
      const usage = {};
      subset.forEach(o => {
        (o.items || []).forEach(orderItem => {
          let product = products.find(p => p._id.toString() === (orderItem.productId || '').toString());
          if (!product) {
            const base = (orderItem.name || '').replace(/\s*\(.*?\)\s*/g, '').trim();
            product = products.find(p => sameName(p.name, base));
          }
          if (!product) return;
          let recipe = product.baseRecipe || [];
          const sm = (orderItem.name || '').match(/\(([^)]+)\)$/);
          if (sm) {
            const sz = (product.sizes || []).find(s => sameName(s.name, sm[1]));
            if (sz?.recipe?.length) recipe = sz.recipe;
          }
          if (!recipe.some(r => r.invId)) {
            // 1:1 logistics good: the product itself is the consumed stock item.
            const inv = invByCodeVel[product.productCode] || invByNameVel[product.name];
            if (inv) {
              if (!usage[inv.itemName]) usage[inv.itemName] = { name: inv.itemName, qtyUsed: 0, unit: inv.unit, currentStock: inv.stockQty };
              usage[inv.itemName].qtyUsed += (orderItem.quantity || 0) * baseUnitsPerSale(product, inv);
            }
            return;
          }
          recipe.forEach(ing => {
            if (!usage[ing.name]) {
              const inv = inventoryItems.find(i => i.itemName.toLowerCase() === (ing.name || '').toLowerCase());
              usage[ing.name] = { name: ing.name, qtyUsed: 0, unit: ing.unit, currentStock: inv ? inv.stockQty : 0 };
            }
            usage[ing.name].qtyUsed += (ing.qty || 0) * (orderItem.quantity || 0);
          });
        });
      });
      return usage;
    };

    // Average over the days the business has actually been selling: a shop ten
    // days old that sold 100 uses 10 a day, not 100 / 30.
    const firstSale = await Order.findOne({ ...bizScope, status: 'Completed' }, { createdAt: 1 }).sort({ createdAt: 1 }).lean();
    const historyDays = firstSale ? Math.max(1, Math.ceil((now.getTime() - new Date(firstSale.createdAt).getTime()) / 86400000)) : 1;
    const daysElapsed30 = Math.max(1, Math.min(30, historyDays));
    const daysElapsed7  = Math.max(1, Math.min(7, historyDays));

    const u7  = computeUsage(orders7d);
    const u30 = computeUsage(orders30d);
    const allIng = new Set([...Object.keys(u7), ...Object.keys(u30)]);
    const rawMaterial = {};
    allIng.forEach(name => {
      const r7  = u7[name],  r30 = u30[name];
      const adu7  = r7  ? r7.qtyUsed  / daysElapsed7  : 0;
      const adu30 = r30 ? r30.qtyUsed / daysElapsed30 : 0;
      const wAdu  = adu7 * 0.7 + adu30 * 0.3;
      const ref   = r7 || r30;
      rawMaterial[name] = { name, unit: ref.unit, currentStock: ref.currentStock, qtyUsed: (r30 || r7).qtyUsed, weightedAdu: wAdu, adu7, adu30, trend: adu30 > 0 ? (adu7 - adu30) / adu30 : 0 };
    });

    const rmEntries = Object.values(rawMaterial);

    // ── Professional velocity / risk tuning ─────────────────────────────────────
    // Lead time = days from reorder to arrival; safety = buffer days of demand.
    // Grace windows suppress false alarms on freshly-onboarded stock - a Day-1 SKU
    // has no sales history to judge, so overstock/dead-stock alarms would be wrong.
    const LEAD_TIME_DAYS = 7;
    const SAFETY_DAYS = 3;
    const OVERSTOCK_GRACE_DAYS = 14;
    const DEADSTOCK_MIN_AGE_DAYS = 30;
    const NEW_SKU_DAYS = 14;
    const nowMs = Date.now();
    const ageDays = (item) => item?.createdAt ? Math.max(historyDays, (nowMs - new Date(item.createdAt).getTime()) / 86400000) : Infinity;
    const aduByName = Object.fromEntries(rmEntries.map(e => [e.name.toLowerCase(), e]));
    const uOf = (item) => aduByName[(item.itemName || '').toLowerCase()];

    // Velocity & Forecast: Daily Burn, Lasts, Buy 1wk/1mo, dynamic ROP, trend tag.
    const mostUsedStock = rmEntries.filter(i => i.weightedAdu > 0).sort((a, b) => b.weightedAdu - a.weightedAdu).slice(0, 5)
      .map(i => {
        const invItem = inventoryItems.find(it => it.itemName.toLowerCase() === i.name.toLowerCase());
        const burn = i.weightedAdu;
        const isNewSku = ageDays(invItem) < NEW_SKU_DAYS || i.adu30 === 0;
        return {
          ...i,
          // Carry inventory fields needed by effectiveDisplay / analyticsDisplay on the client.
          unit:        invItem?.unit,
          displayUnit: invItem?.displayUnit,
          packSize:    invItem?.packSize,
          unitMultiplier: invItem?.unitMultiplier,
          dailyAvg: burn,
          daysLeft: burn > 0 ? Math.floor(i.currentStock / burn) : Infinity,
          weeklyNeed: Math.ceil(burn * 7),
          monthlyNeed: Math.ceil(burn * 30),
          reorderPoint: Math.ceil(burn * (LEAD_TIME_DAYS + SAFETY_DAYS)),
          isNewSku,
          trendPct: i.adu30 > 0 ? (i.adu7 / i.adu30 - 1) * 100 : null,
        };
      });

    // Low Stock (risk): dynamic Reorder Point once a burn rate exists, else the
    // static min-stock threshold for Day-1 items with no velocity yet.
    const lowestStock = inventoryItems
      .filter(item => !isRemovedProductStock(item))
      .map(item => {
        const adu = uOf(item)?.weightedAdu || 0;
        const rop = adu > 0 ? Math.ceil(adu * (LEAD_TIME_DAYS + SAFETY_DAYS)) : (item.lowStockThreshold || 0);
        return { ...item, adu, reorderPoint: rop,
          daysOfSupply: adu > 0 ? item.stockQty / adu : (item.stockQty <= 0 ? 0 : Infinity),
          belowRop: item.stockQty <= rop && rop > 0 };
      })
      .filter(i => i.belowRop || i.daysOfSupply < Infinity)
      .sort((a, b) => a.daysOfSupply - b.daysOfSupply).slice(0, 5);

    // Overstock watch: only after the launch grace period (else new bulk-buys alarm).
    const highestStock = inventoryItems
      .map(item => { const adu = uOf(item)?.weightedAdu || 0; const dos = adu > 0 ? item.stockQty / adu : (item.stockQty > 0 ? Infinity : 0); return { ...item, adu, daysOfSupply: dos, tiedUpCapital: item.stockQty * (item.unitCost || 0), daysActive: ageDays(item) }; })
      .filter(i => i.daysActive > OVERSTOCK_GRACE_DAYS && i.daysOfSupply > 30 && i.stockQty > 0)
      .sort((a, b) => b.tiedUpCapital - a.tiedUpCapital).slice(0, 5);

    // Slow movers: sells, but slowly - needs a real operating window before judging.
    const slowMovers = inventoryItems
      .filter(item => !isRemovedProductStock(item))
      .map(item => { const adu = uOf(item)?.weightedAdu || 0; return { ...item, adu, daysOfSupply: adu > 0 ? item.stockQty / adu : Infinity, tiedUpCapital: item.stockQty * (item.unitCost || 0), daysActive: ageDays(item) }; })
      .filter(i => i.adu > 0 && i.stockQty > 0 && i.daysActive > DEADSTOCK_MIN_AGE_DAYS)
      .sort((a, b) => a.adu - b.adu)
      .slice(0, 8);

    // Dead stock: in stock, ZERO movement - age guard keeps Day-1 launch stock out.
    const deadStock = inventoryItems
      .filter(item => !isRemovedProductStock(item))
      .map(item => { const adu = uOf(item)?.weightedAdu || 0; return { ...item, adu, tiedUpCapital: item.stockQty * (item.unitCost || 0), daysActive: ageDays(item) }; })
      .filter(i => i.adu === 0 && i.stockQty > 0 && i.daysActive > DEADSTOCK_MIN_AGE_DAYS)
      .sort((a, b) => b.tiedUpCapital - a.tiedUpCapital)
      .slice(0, 10);

    // ── Reorder forecast: every stock item that sells, not a top five ──────────
    // What is already on its way counts as covered: the outstanding quantity
    // on open purchase orders, in the item's base unit.
    const onOrderById = {};
    try {
      const openPos = await mongoose.model('PurchaseOrder').find(
        { ...tenantScope(req), status: { $in: ['Ordered', 'Processing', 'Incomplete'] } }, { lines: 1 }).lean();
      const invById = new Map(inventoryItems.map(i => [String(i._id), i]));
      for (const po of openPos) for (const l of (po.lines || [])) {
        const item = l.invId && invById.get(String(l.invId));
        if (!item) continue;
        const left = Math.max(0, (Number(l.orderedQty) || 0) - (Number(l.receivedQty) || 0));
        const perPack = basePerPack({ unitMultiplier: item.unitMultiplier, packSize: Number(l.packSize) > 0 ? Number(l.packSize) : item.packSize });
        onOrderById[String(item._id)] = (onOrderById[String(item._id)] || 0) + left * perPack;
      }
    } catch (err) { log.error({ err }, 'reorder forecast: open POs'); }
    const STATUS_RANK = { out: 0, now: 1, soon: 2, ok: 3 };
    const dayLabel = (n) => new Date(nowMs + n * 86400000).toLocaleDateString('en-CA', { timeZone: businessTimeZone() });
    const reorderForecast = inventoryItems
      .filter(item => !isRemovedProductStock(item))
      .map(item => {
        const u = uOf(item);
        const use = u?.weightedAdu || 0;
        if (!(use > 0)) return null;
        const stock = Math.max(0, Number(item.stockQty) || 0);
        const onOrder = onOrderById[String(item._id)] || 0;
        const daysLeft = Math.floor(stock / use);
        // Enough for the days asked for, plus the wait for delivery and the
        // spare days - less what is on the shelf and what is already coming.
        const buyFor = (days) => Math.max(0, Math.ceil(use * (days + LEAD_TIME_DAYS + SAFETY_DAYS) - stock - onOrder));
        const covered = (stock + onOrder) / use;
        const status = stock <= 0 ? 'out'
          : covered <= LEAD_TIME_DAYS + SAFETY_DAYS ? 'now'
          : covered <= LEAD_TIME_DAYS + SAFETY_DAYS + 7 ? 'soon' : 'ok';
        return {
          _id: item._id, itemName: item.itemName, itemCode: item.itemCode || '',
          unit: item.unit, displayUnit: item.displayUnit, packSize: item.packSize, unitMultiplier: item.unitMultiplier,
          stockQty: stock, dailyUse: use, daysLeft, runsOutOn: dayLabel(daysLeft), onOrder,
          buy14: buyFor(14), buy30: buyFor(30), status,
          trendPct: u.adu30 > 0 && ageDays(item) >= NEW_SKU_DAYS ? (u.adu7 / u.adu30 - 1) * 100 : null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => (STATUS_RANK[a.status] - STATUS_RANK[b.status]) || (a.daysLeft - b.daysLeft))
      .slice(0, 500);

    res.json({
      success: true,
      reorderForecast,
      forecastSettings: { leadTimeDays: LEAD_TIME_DAYS, safetyDays: SAFETY_DAYS, historyDays: daysElapsed30 },
      // `today` is the chosen period (today unless start/end were given).
      today: { gross: todayGross, revenue: todayRevenue, count: todayCount, avg: todayAvg, discounts: todayDiscounts, comp: todayComp },
      period: { start: periodStartKey, end: periodEndKey, isToday: periodStartKey === businessDateStr() && periodEndKey === periodStartKey },
      allTime: { revenue: totalAllTimeRevenue, comp: totalAllTimeComplimentary, orders: totalAllTimeOrders },
      dailyRevenue,
      bestDay,
      topProducts,
      mostUsedStock,
      lowestStock,
      highestStock,
      slowMovers,
      deadStock,
    });
  } catch (err) {
    log.error({ err }, 'analytics/dashboard error');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── REPORT: COMPARE BRANCHES/LOCATIONS ────────────────────────────────────────
// Groups Completed orders by Order.location (set by the device at ring-up -
// see client localStorage 'posBranch') for today and all-time, so multiple
// branches sharing this one deployment can be compared side by side. An
// order with no location tag (every order made before this existed, or a
// single-location shop that never set one) lands in "(Unassigned)" - never
// silently dropped. Also folds in each location's live inventory value from
// the existing per-location stock report, since "unified inventory across
// locations" and "compare branches" are the same screen in the UI.
app.get('/api/analytics/by-location', verifyToken, ...canViewAnalytics, async (req, res) => {
  try {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };

    const groupStage = {
      _id: { $ifNull: [{ $cond: [{ $eq: ['$location', ''] }, null, '$location'] }, '(Unassigned)'] },
      revenue: { $sum: { $cond: ['$isComplimentary', 0, '$total'] } },
      orderCount: { $sum: 1 },
    };

    const [allTime, today, inventoryItems] = await Promise.all([
      Order.aggregate([
        { $match: { ...bizScope, status: 'Completed' } },
        { $group: groupStage },
      ]),
      Order.aggregate([
        { $match: { ...bizScope, status: 'Completed', ...saleWhen(todayStart, null) } },
        { $group: groupStage },
      ]),
      Inventory.find(bizScope, { stockQty: 1, unitCost: 1, stockLocation: 1 }).lean(),
    ]);

    const byLoc = {};
    const get = (name) => byLoc[name] || (byLoc[name] = { location: name, allTimeRevenue: 0, allTimeOrders: 0, todayRevenue: 0, todayOrders: 0, inventoryValue: 0, itemCount: 0 });
    for (const row of allTime) { const b = get(row._id); b.allTimeRevenue = +row.revenue.toFixed(2); b.allTimeOrders = row.orderCount; }
    for (const row of today) { const b = get(row._id); b.todayRevenue = +row.revenue.toFixed(2); b.todayOrders = row.orderCount; }
    for (const item of inventoryItems) {
      const b = get(item.stockLocation || '(Unassigned)');
      b.inventoryValue += (item.stockQty || 0) * (item.unitCost || 0);
      b.itemCount += 1;
    }

    const locations = Object.values(byLoc)
      .map(b => ({ ...b, inventoryValue: +b.inventoryValue.toFixed(2), avgTicket: b.allTimeOrders > 0 ? +(b.allTimeRevenue / b.allTimeOrders).toFixed(2) : 0 }))
      .sort((a, b) => b.allTimeRevenue - a.allTimeRevenue);

    res.json({ success: true, locations, hasLocationData: locations.some(l => l.location !== '(Unassigned)') });
  } catch (err) {
    log.error({ err }, 'analytics/by-location error');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ── REPORT: MENU ENGINEERING (Stars / Plowhorses / Puzzles / Dogs) ───────────
app.get('/api/reports/menu-engineering', verifyToken, ...canViewReports, requirePermission('screen.reports.menueng'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const match = { ...bizScope, status: 'Completed', isComplimentary: { $ne: true } };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const [ordersData, prods, invItems, globalAddOns] = await Promise.all([
      Order.find(match, { items: 1 }).lean(),
      Product.find(bizScope, { _id: 1, name: 1, category: 1, basePrice: 1, baseRecipe: 1, sizes: 1, addOns: 1, modifierGroups: 1 })
        // addOns / modifierGroups carry their own recipes: an Extra Shot costs
        // real beans. Without them the report counts the add-on's REVENUE but
        // none of its cost, overstating margin on exactly the items these
        // reports are used to judge.
        .populate('modifierGroups').lean(),
      Inventory.find(bizScope, { _id: 1, itemCode: 1, itemName: 1, unitCost: 1, unitMultiplier: 1 }).lean(),
      // An add-on's own recipe, for the ones a product does not carry a copy of.
      AddOn.find({}, { name: 1, recipe: 1 }).lean(),
    ]);
    const addOnMap = Object.fromEntries(globalAddOns.map(a => [nameKeyOf(a.name), a.recipe || []]));
    const prodMap = Object.fromEntries(prods.map(p => [p._id.toString(), p]));
    const invMap = {};
    invItems.forEach(i => { invMap[i._id.toString()] = i; if (i.itemCode) invMap[i.itemCode] = i; if (i.itemName) invMap[i.itemName] = i; });
    const stat = {};
    for (const o of ordersData) {
      for (const it of (o.items || [])) {
        for (const line of reportLinesForItem(it, prods, prodMap, invMap, addOnMap)) {
          const key = line.name;
          if (!stat[key]) stat[key] = { name: key, category: line.category || 'Uncategorized', qty: 0, revenue: 0, cogs: 0 };
          stat[key].qty += line.qty;
          stat[key].revenue += line.revenue;
          stat[key].cogs += line.cogs;
        }
      }
    }
    const rows = Object.values(stat).map(s => ({
      ...s, profit: s.revenue - s.cogs, margin: s.revenue > 0 ? (s.revenue - s.cogs) / s.revenue * 100 : 0,
    }));
    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const avgQty = rows.length ? totalQty / rows.length : 0;
    const avgMargin = rows.length ? rows.reduce((s, r) => s + r.margin, 0) / rows.length : 0;
    rows.forEach(r => {
      const hiVol = r.qty >= avgQty, hiMargin = r.margin >= avgMargin;
      r.quadrant = hiVol && hiMargin ? 'Star' : hiVol && !hiMargin ? 'Plowhorse' : !hiVol && hiMargin ? 'Puzzle' : 'Dog';
    });
    rows.sort((a, b) => b.revenue - a.revenue);
    res.json({ success: true, items: rows, avgQty, avgMargin, start: start || null, end: end || null });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── REPORT: COMPLIMENTARY ────────────────────────────────────────────────────
// What was given away: every completed complimentary order in the range -
// who it was for, why, who approved it, what it would have sold for and what
// it cost - with totals by reason and by person.
app.get('/api/reports/complimentary', verifyToken, ...canViewReports, requirePermission('screen.reports.complimentary'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const match = { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: true };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const orders = await Order.find(match, {
      orderNumber: 1, createdAt: 1, completedAt: 1, items: 1, subtotal: 1, complimentaryCost: 1, employeeName: 1, customerName: 1,
      complimentaryReasonType: 1, complimentaryReasonNote: 1, complimentaryApprovedBy: 1, complimentaryReferenceNumber: 1, cashier: 1,
    }).sort({ createdAt: -1 }).lean();
    const r2 = (n) => roundMoney(n);
    const rows = orders.map((o) => ({
      orderId: o._id, orderNumber: o.orderNumber, date: o.completedAt || o.createdAt,
      forWhom: o.employeeName || o.customerName || '-',
      reason: o.complimentaryReasonType || 'UNSPECIFIED', note: o.complimentaryReasonNote || '',
      approvedBy: o.complimentaryApprovedBy || '', reference: o.complimentaryReferenceNumber || '', cashier: o.cashier || '',
      items: (o.items || []).map((it) => `${it.quantity} x ${it.name}`).join(', '),
      value: r2(o.subtotal), cost: r2(o.complimentaryCost),
    }));
    const group = (key) => Object.values(rows.reduce((m, r) => {
      const k = r[key] || '-';
      m[k] = m[k] || { name: k, count: 0, value: 0, cost: 0 };
      m[k].count += 1; m[k].value = r2(m[k].value + r.value); m[k].cost = r2(m[k].cost + r.cost);
      return m;
    }, {})).sort((a, b) => b.value - a.value);
    res.json({
      success: true, start: start || null, end: end || null, rows,
      totals: { count: rows.length, value: r2(rows.reduce((t, r) => t + r.value, 0)), cost: r2(rows.reduce((t, r) => t + r.cost, 0)) },
      byReason: group('reason'), byPerson: group('forWhom'),
    });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── REPORT: CASHIER VARIANCE TREND ───────────────────────────────────────────
app.get('/api/reports/cashier-variance', verifyToken, ...canViewReports, requirePermission('screen.reports.variance'), async (req, res) => {
  try {
    const owner = await ownerIdentity();
    const agg = await Shift.aggregate([
      { $match: { status: { $in: ['Closed', 'Reconciled'] }, variance: { $ne: null }, cashierId: { $nin: owner.ids }, cashierName: { $nin: owner.names } } },
      { $group: {
        _id: '$cashierName',
        shifts: { $sum: 1 },
        totalVariance: { $sum: '$variance' },
        avgVariance: { $avg: '$variance' },
        shortCount: { $sum: { $cond: [{ $lt: ['$variance', 0] }, 1, 0] } },
        worstShort: { $min: '$variance' },
      }},
      { $sort: { avgVariance: 1 } },
    ]);
    res.json({ success: true, cashiers: agg.map(c => ({ cashierName: c._id || 'Unknown', ...c })) });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── DAILY CLOSING CHECK ──────────────────────────────────────────────────────
// One day, three things side by side: what was sold (and how it was paid),
// what the drawer was counted at against what it should have held, and what
// went to the bank. A difference is caught the same day instead of at month end.
app.get('/api/reports/daily-closing', verifyToken, requireStaff, requirePermission('shifts.view'), async (req, res) => {
  try {
    const dayKey = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : businessDateStr();
    const from = dayStart(dayKey), to = dayEnd(dayKey);
    const r2 = (n) => roundMoney(n);
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const [orders, shifts, deposits] = await Promise.all([
      Order.find({ ...bizScope, status: 'Completed', isComplimentary: { $ne: true }, isBackdated: { $ne: true }, ...saleWhen(from, to) },
        { total: 1, paymentMethod: 1, payments: 1 }).lean(),
      Shift.find({ shiftStart: { $gte: from, $lte: to } }).sort({ shiftStart: 1 }).lean(),
      BankDeposit.find({ createdAt: { $gte: from, $lte: to } }).sort({ createdAt: 1 }).lean(),
    ]);
    // Sales by how they were paid; a split sale counts each part under its own.
    const byMethod = {};
    for (const o of orders) {
      const parts = (o.payments || []).length ? o.payments : [{ method: o.paymentMethod || 'Cash', amount: o.total }];
      for (const p of parts) byMethod[p.method || 'Cash'] = r2((byMethod[p.method || 'Cash'] || 0) + (Number(p.amount) || 0));
    }
    const cashSales = r2(byMethod.Cash || 0);
    const drawers = shifts.map(sh => ({
      _id: sh._id, cashier: sh.scope === 'drawer' ? 'Shop drawer' : (sh.cashierName || ''), status: sh.status,
      startingCash: r2(sh.startingCash), cashSales: r2(sh.salesTotal), payIns: r2(sh.payInsTotal), payOuts: r2(sh.payOutsTotal),
      expected: sh.expectedCash == null ? null : r2(sh.expectedCash), counted: sh.actualCash == null ? null : r2(sh.actualCash),
      variance: sh.variance == null ? null : r2(sh.variance), needsReview: !!sh.needsReview,
    }));
    const closed = drawers.filter(d => d.status !== 'Open' && d.counted != null);
    const variance = r2(closed.reduce((sum, d) => sum + (d.variance || 0), 0));
    const deposited = r2(deposits.reduce((sum, d) => sum + (Number(d.amount) || 0), 0));
    const counted = r2(closed.reduce((sum, d) => sum + (d.counted || 0), 0));
    const floats = r2(closed.reduce((sum, d) => sum + (d.startingCash || 0), 0));
    // What is still in the building: everything counted, less what went to the bank.
    const issues = [];
    const openCount = drawers.filter(d => d.status === 'Open').length;
    if (openCount) issues.push(`${openCount} drawer session(s) still open - not counted yet.`);
    if (orders.length && !drawers.length) issues.push('There were sales but no drawer session - nobody counted the cash.');
    if (Math.abs(variance) > 0.005) issues.push(`The drawer count is ${variance > 0 ? 'over' : 'short'} by ₱${Math.abs(variance).toFixed(2)}.`);
    if (drawers.some(d => d.needsReview)) issues.push('A drawer difference is large enough to need a review.');
    if (closed.length && deposited > counted + 0.005) issues.push('More was deposited than was counted in the drawer.');
    res.json({
      success: true, date: dayKey,
      sales: { total: r2(orders.reduce((sum, o) => sum + (o.total || 0), 0)), count: orders.length, cash: cashSales, byMethod },
      drawers, totals: { counted, floats, variance, deposited, leftInDrawer: r2(counted - deposited) },
      deposits: deposits.map(d => ({ _id: d._id, amount: r2(d.amount), by: d.depositedBy || '', reference: d.reference || '', at: d.createdAt })),
      issues,
    });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── OWNER OVERVIEW ───────────────────────────────────────────────────────────
// One read for the owner's page: sales, the month's result, cash, what is owed
// either way, stock, and what is waiting for a decision. Money figures come
// from the ledger wherever the ledger holds them, so this page and the
// reports it links to cannot disagree.
app.get('/api/owner/overview', verifyToken, requireStaff, requirePermission('owner.view'), async (req, res) => {
  try {
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const now = new Date();
    const todayKey = businessDateStr(now);
    const todayStart = dayStart(todayKey);
    // The period sales and profit cover (default: this month so far), and the
    // one just before it of the same length, to compare against. What is owed,
    // the cash and the stock are always as of now - a balance, not a period.
    const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    const startKey = isDay(req.query.start) ? req.query.start : `${todayKey.slice(0, 7)}-01`;
    const endKey = isDay(req.query.end) ? req.query.end : todayKey;
    if (startKey > endKey) return res.status(400).json({ success: false, error: 'The start date is after the end date.' });
    const monthStart = dayStart(startKey);
    const periodEnd = endKey >= todayKey ? now : dayEnd(endKey);
    const spanMs = periodEnd.getTime() - monthStart.getTime();
    const lastMonthStart = new Date(monthStart.getTime() - spanMs - 1);
    const lastMonthSameDay = new Date(monthStart.getTime() - 1);
    const r2 = (n) => roundMoney(n);
    const salesBetween = async (from, to) => {
      const [row] = await Order.aggregate([
        { $match: { ...bizScope, status: 'Completed', isComplimentary: { $ne: true }, ...saleWhen(from, to) } },
        // Paid by Stock Transfer: stock sent to a branch, not a sale - taken off.
        { $addFields: { _sale: { $subtract: ['$total', { $cond: [
          { $regexMatch: { input: { $ifNull: ['$paymentMethod', ''] }, regex: 'stock\\s*transfer|branch\\s*transfer', options: 'i' } }, '$total',
          { $reduce: { input: { $ifNull: ['$payments', []] }, initialValue: 0, in: { $add: ['$$value', { $cond: [
            { $regexMatch: { input: { $ifNull: ['$$this.method', ''] }, regex: 'stock\\s*transfer|branch\\s*transfer', options: 'i' } }, { $ifNull: ['$$this.amount', 0] }, 0] }] } } }] }] } } },
        { $match: { _sale: { $gt: 0.005 } } },
        { $group: { _id: null, total: { $sum: '$_sale' }, count: { $sum: 1 } } },
      ]);
      return { total: r2(row?.total), count: row?.count || 0 };
    };
    // Net movement per account prefix: debit minus credit.
    const ledger = async (match) => {
      const rows = await JournalEntry.aggregate([
        ...(match ? [{ $match: match }] : []),
        { $unwind: '$lines' },
        { $group: { _id: { $substrCP: ['$lines.accountCode', 0, 3] }, net: { $sum: { $subtract: [{ $ifNull: ['$lines.debit', 0] }, { $ifNull: ['$lines.credit', 0] }] } } } },
      ]);
      return (test) => r2(rows.filter(r => test(String(r._id || ''))).reduce((sum, r) => sum + r.net, 0));
    };
    const [today, mtd, lastMtd, all, thisMonth, arOrders, bills, items, requisitions, fundSpends, changes, openOrders] = await Promise.all([
      salesBetween(todayStart, now),
      salesBetween(monthStart, periodEnd),
      salesBetween(lastMonthStart, lastMonthSameDay),
      ledger(null),
      ledger({ date: { $gte: monthStart, $lte: periodEnd } }),
      // Every receivable, opening balances carried in from before included - the A/R list and the cash outlook read the same.
      Order.find({ ...bizScope, status: { $in: RECEIVABLE_STATUSES }, paymentMethod: AR_PAYMENT_METHOD_FILTER, isComplimentary: { $ne: true }, arSettled: { $ne: true }, paidAtSale: { $ne: true } },
        { total: 1, arPaidAmount: 1, refundedAmount: 1, arDueDate: 1, paidAtSale: 1 }).limit(20000).lean(),
      Bill.find({ ...bizScope, status: { $in: ['Pending', 'Approved', 'Partially Paid'] } }, { amount: 1, paidAmount: 1, dueDate: 1, status: 1 }).lean(),
      Inventory.find(bizScope, { stockQty: 1, unitCost: 1, lowStockThreshold: 1 }).lean(),
      mongoose.model('RequisitionSlip').countDocuments({ status: 'Pending' }),
      RevolvingFundTx.countDocuments({ type: 'disbursement', 'validation.status': 'Unvalidated' }),
      ChangeRequest.countDocuments({ status: 'Pending' }),
      mongoose.model('PurchaseOrder').countDocuments({ ...tenantScope(req), status: { $in: ['Ordered', 'Processing', 'Incomplete'] } }),
    ]);
    // Backdated sales in the period with no cost of goods sold behind them:
    // while there are any, the profit shown is too high.
    const uncosted = await Order.countDocuments({
      ...bizScope, isBackdated: true, status: 'Completed', isComplimentary: { $ne: true }, createdAt: { $gte: monthStart, $lte: periodEnd },
      $and: [{ $or: [{ costPosted: { $exists: false } }, { costPosted: { $lte: 0 } }] }, { $or: [{ stockMoves: { $exists: false } }, { stockMoves: { $size: 0 } }] }],
    });

    const owed = arOrders.map(o => Math.max(0, r2(arBalance(o)))).map((bal, i) => ({ bal, due: arOrders[i].arDueDate })).filter(x => x.bal > 0.004);
    const overdueAr = owed.filter(x => x.due && new Date(x.due) < now);
    const openBills = bills.map(b => ({ left: Math.max(0, r2((b.amount || 0) - (b.paidAmount || 0))), due: b.dueDate, status: b.status })).filter(b => b.left > 0.004);
    const in7 = new Date(now.getTime() + 7 * 86400000);
    const income = -thisMonth(c => c.startsWith('4'));
    const costOfSales = thisMonth(c => c.startsWith('51'));
    const expenses = r2(thisMonth(c => /^[5-9]/.test(c)) - costOfSales);
    const cash = { onHand: all(c => c === '111'), bank: all(c => c === '112'), eWallet: all(c => c === '113'), petty: all(c => c === '114') };

    res.json({
      success: true, asOf: now, period: { start: startKey, end: endKey, previousStart: businessDateStr(lastMonthStart), previousEnd: businessDateStr(lastMonthSameDay) },
      sales: { today: today.total, todayCount: today.count, monthToDate: mtd.total, monthCount: mtd.count, lastMonthToDate: lastMtd.total },
      month: { income: r2(income), costOfSales, expenses, netIncome: r2(income - costOfSales - expenses), uncostedSales: uncosted },
      cash: { ...cash, total: r2(cash.onHand + cash.bank + cash.eWallet + cash.petty) },
      receivables: { total: r2(owed.reduce((s, x) => s + x.bal, 0)), count: owed.length, overdue: r2(overdueAr.reduce((s, x) => s + x.bal, 0)), overdueCount: overdueAr.length },
      payables: {
        total: r2(openBills.reduce((s, b) => s + b.left, 0)), count: openBills.length,
        overdue: r2(openBills.filter(b => b.due && new Date(b.due) < todayStart).reduce((s, b) => s + b.left, 0)),
        dueSoon: r2(openBills.filter(b => b.due && new Date(b.due) >= todayStart && new Date(b.due) <= in7).reduce((s, b) => s + b.left, 0)),
      },
      stock: {
        value: r2(items.reduce((s, i) => s + Math.max(0, i.stockQty || 0) * (i.unitCost || 0), 0)),
        out: items.filter(i => (i.stockQty || 0) <= 0).length,
        low: items.filter(i => (i.stockQty || 0) > 0 && (i.lowStockThreshold || 0) > 0 && i.stockQty <= i.lowStockThreshold).length,
      },
      waiting: { requisitions, fundSpends, bills: bills.filter(b => b.status === 'Pending').length, changes, openOrders },
    });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── REPORT: PURCHASE ORDER SUGGESTION (from low stock + velocity) ────────────
app.get('/api/reports/purchase-order', verifyToken, ...canViewReports, async (req, res) => {
  try {
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const days = Math.max(1, parseInt(req.query.days) || 7); // cover N days of supply
    const since = new Date(Date.now() - 30 * 86400000);
    const [inv, orders, products] = await Promise.all([
      Inventory.find(bizScope, { itemCode: 1, itemName: 1, stockQty: 1, unit: 1, unitCost: 1, lowStockThreshold: 1, displayUnit: 1, unitMultiplier: 1, packSize: 1 }).lean(),
      Order.find({ ...bizScope, status: 'Completed', createdAt: { $gte: since } }, { items: 1 }).lean(),
      Product.find(bizScope, { _id: 1, name: 1, productCode: 1, baseRecipe: 1, sizes: 1 }).lean(),
    ]);
    const prodMap = Object.fromEntries(products.map(p => [p._id.toString(), p]));
    // The days there have actually been sales to average over (a month at most).
    const firstSale = await Order.findOne({ ...bizScope, status: 'Completed' }, { createdAt: 1 }).sort({ createdAt: 1 }).lean();
    const historyDays = Math.min(30, firstSale ? Math.max(1, Math.ceil((Date.now() - new Date(firstSale.createdAt).getTime()) / 86400000)) : 1);
    // Already on its way on open purchase orders (base units) - not suggested again.
    const onOrder = {};
    const invByIdStr = new Map(inv.map(i => [i._id.toString(), i]));
    const openPos = await mongoose.model('PurchaseOrder').find({ ...tenantScope(req), status: { $in: ['Ordered', 'Processing', 'Incomplete'] } }, { lines: 1 }).lean();
    for (const po of openPos) for (const l of (po.lines || [])) {
      const item = l.invId && invByIdStr.get(String(l.invId));
      if (!item) continue;
      const left = Math.max(0, (Number(l.orderedQty) || 0) - (Number(l.receivedQty) || 0));
      onOrder[String(item._id)] = (onOrder[String(item._id)] || 0) + left * basePerPack({ unitMultiplier: item.unitMultiplier, packSize: Number(l.packSize) > 0 ? Number(l.packSize) : item.packSize });
    }
    // Days allowed for a delivery to arrive, plus spare - as the Reorder Forecast.
    const WAIT_DAYS = 10;   // 7 days delivery + 3 spare, unless the item's supplier has its own lead time
    const waitFor = (invId) => { const lt = bestSupplierByInv[String(invId)]?.leadTimeDays; return lt != null ? lt + 3 : WAIT_DAYS; };
    // Who each item comes from (cheapest catalog quote, else whoever it was last
    // bought from) and that supplier's delivery time - the same answer Stock
    // movement uses (lib/itemSuppliers.js), so drafts split by supplier.
    const bestSupplierByInv = {};
    try {
      const found = await itemSuppliers({ Supplier, PurchaseOrder: mongoose.model('PurchaseOrder'), tenant: tenantScope(req) });
      for (const [k, v] of found) bestSupplierByInv[k] = v;
    } catch (err) { captureError(req, err); }
    // LOG 1:1: resolve the inventory doc that backs a recipe-less product (by code/name).
    const invByCode = {}, invByName = {};
    inv.forEach(i => { if (i.itemCode) invByCode[i.itemCode] = i; if (i.itemName) invByName[i.itemName] = i; });
    // 30-day usage per inventory id (base units)
    const usage = {};
    for (const o of orders) {
      for (const it of (o.items || [])) {
        const base = (it.name || '').replace(/\s*\(.*?\)\s*/g, '').trim();
        const prod = prodMap[it.productId] || products.find(p => sameName(p.name, base));
        if (!prod) continue;
        let recipe = prod.baseRecipe || [];
        const sm = (it.name || '').match(/\(([^)]+)\)$/);
        if (sm) { const sz = prod.sizes?.find(s => sameName(s.name, sm[1])); if (sz?.recipe?.length) recipe = sz.recipe; }
        if (recipe.some(r => r.invId)) {
          for (const ing of recipe) { if (ing.invId) usage[ing.invId] = (usage[ing.invId] || 0) + (ing.qty || 0) * (it.quantity || 0); }
        } else {
          // 1:1 logistics good: one sold unit consumes unitMultiplier base units.
          const linked = invByCode[prod.productCode] || invByName[prod.name];
          if (linked) usage[linked._id.toString()] = (usage[linked._id.toString()] || 0) + (it.quantity || 0) * baseUnitsPerSale(prod, linked);
        }
      }
    }
    const lines = inv.map(i => {
      const adu = (usage[i._id.toString()] || 0) / historyDays; // avg daily usage (base units)
      const threshold = i.lowStockThreshold || 0;
      const lowFlag = threshold > 0 && i.stockQty <= threshold;
      // Selling out: what is on the shelf and on order will not last the wait
      // for a delivery. This is what catches an item with no low-stock
      // threshold set - before, only items with one were ever suggested.
      const coming = onOrder[i._id.toString()] || 0;
      const sellingOut = adu > 0 && (Math.max(0, i.stockQty) + coming) <= adu * waitFor(i._id);
      if (!lowFlag && !sellingOut) return null;

      // For LOG mode display in pcs (pack units); otherwise promote g→kg, ml→L.
      const { displayUnit: effUnit, mult: effMult } = effectiveDisplay(i);
      const isLogBiz = (BUSINESS_TYPE || '').toLowerCase() === 'log';
      const packBase = isLogBiz && i.packSize > 0 ? i.packSize * effMult : effMult;
      const displayUnit = isLogBiz ? 'pcs' : effUnit;
      const divisor = isLogBiz ? packBase : effMult;

      // Best qty = whichever is larger: velocity-based cover OR refill to 2× threshold.
      // This ensures items with low/no velocity still get a sensible restock target.
      const velocityTarget = adu * (days + waitFor(i._id)); // base units: N days of cover, plus the wait for delivery
      const refillTarget   = lowFlag ? threshold * 2 : 0; // bring back to 2× the alert floor
      const bestTarget     = Math.max(velocityTarget, refillTarget);
      const needBase       = Math.max(0, bestTarget - Math.max(0, i.stockQty) - coming);
      if (!(needBase > 0)) return null;

      const best = bestSupplierByInv[i._id.toString()] || null;
      return {
        invId: i._id, itemCode: i.itemCode || '', unit: i.unit || '', unitCost: i.unitCost || 0,
        itemName: i.itemName, currentStock: Math.round(i.stockQty / divisor), displayUnit,
        avgDailyUse: +(adu / divisor).toFixed(3), suggestedOrder: Math.ceil(needBase / divisor), needBase,
        estCost: +((needBase) * (i.unitCost || 0)).toFixed(2), lowStock: lowFlag, sellingOut,
        supplierId: best?.supplierId || null, supplierName: best?.supplierName || null, leadTimeDays: best?.leadTimeDays ?? null,
      };
    }).filter(Boolean);
    // What Analytics -> Stock movement says to buy (fast and slow sellers, over
    // the last 30 days, at its cover / delivery / spare days) is suggested here
    // too - it counts sales the recipe matching above can miss. Where both have
    // a figure for an item, the larger one is kept.
    try {
      const mv = ctx.computeStockMovement ? await ctx.computeStockMovement(req, {}) : null;
      const byInv = new Map(lines.map(l => [String(l.invId), l]));
      for (const r of (mv?.rows || [])) {
        if (!(r.recommend > 0)) continue;
        const i = invByIdStr.get(String(r._id));
        if (!i) continue;
        const needBase = r.recommend * (r.baseUnits || 1);
        const { displayUnit: effUnit, mult: effMult } = effectiveDisplay(i);
        const isLogBiz = (BUSINESS_TYPE || '').toLowerCase() === 'log';
        const divisor = isLogBiz ? (i.packSize > 0 ? i.packSize * effMult : effMult) : effMult;
        const suggestedOrder = Math.ceil(needBase / divisor - 1e-9);
        const cur = byInv.get(String(i._id));
        if (cur) {
          if (suggestedOrder > cur.suggestedOrder) { cur.suggestedOrder = suggestedOrder; cur.needBase = needBase; cur.estCost = +(needBase * (i.unitCost || 0)).toFixed(2); }
          cur.movement = r.class;
          continue;
        }
        const best = bestSupplierByInv[i._id.toString()] || null;
        const line = {
          invId: i._id, itemCode: i.itemCode || '', unit: i.unit || '', unitCost: i.unitCost || 0,
          itemName: i.itemName, currentStock: Math.round(i.stockQty / divisor), displayUnit: isLogBiz ? 'pcs' : effUnit,
          avgDailyUse: +((r.adu * (r.baseUnits || 1)) / divisor).toFixed(3), suggestedOrder, needBase,
          estCost: +(needBase * (i.unitCost || 0)).toFixed(2), lowStock: false, sellingOut: false, movement: r.class,
          supplierId: best?.supplierId || null, supplierName: best?.supplierName || null, leadTimeDays: best?.leadTimeDays ?? null,
        };
        lines.push(line); byInv.set(String(i._id), line);
      }
    } catch (err) { captureError(req, err); }
    lines.sort((a, b) => (b.suggestedOrder - a.suggestedOrder));
    const totalEstCost = lines.reduce((s, l) => s + l.estCost, 0);
    res.json({ success: true, coverDays: days, lines, totalEstCost });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── GROSS PROFIT BY CATEGORY ─────────────────────────────────────────────────
app.get('/api/reports/profit-by-category', verifyToken, ...canViewReports, requirePermission('screen.reports.profitcat'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const match = { ...bizScope, status: 'Completed', isComplimentary: { $ne: true } };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const [ordersData, prods, invItems, globalAddOns] = await Promise.all([
      Order.find(match, { items: 1 }).lean(),
      Product.find(bizScope, { _id: 1, name: 1, category: 1, basePrice: 1, baseRecipe: 1, sizes: 1, addOns: 1, modifierGroups: 1 })
        // addOns / modifierGroups carry their own recipes: an Extra Shot costs
        // real beans. Without them the report counts the add-on's REVENUE but
        // none of its cost, overstating margin on exactly the items these
        // reports are used to judge.
        .populate('modifierGroups').lean(),
      Inventory.find(bizScope, { _id: 1, itemCode: 1, itemName: 1, unitCost: 1, unitMultiplier: 1 }).lean(),
      // An add-on's own recipe, for the ones a product does not carry a copy of.
      AddOn.find({}, { name: 1, recipe: 1 }).lean(),
    ]);
    const addOnMap = Object.fromEntries(globalAddOns.map(a => [nameKeyOf(a.name), a.recipe || []]));
    const prodMap  = Object.fromEntries(prods.map(p => [p._id.toString(), p]));
    const invMap   = {};
    invItems.forEach(i => { invMap[i._id.toString()] = i; if (i.itemCode) invMap[i.itemCode] = i; if (i.itemName) invMap[i.itemName] = i; });
    const stats    = {};
    for (const order of ordersData) {
      for (const item of (order.items || [])) {
        for (const line of reportLinesForItem(item, prods, prodMap, invMap, addOnMap)) {
          const cat = line.category || 'Uncategorized';
          if (!stats[cat]) stats[cat] = { category: cat, revenue: 0, estimatedCOGS: 0, items: 0 };
          stats[cat].revenue += line.revenue;
          stats[cat].estimatedCOGS += line.cogs;
          stats[cat].items++;
        }
      }
    }
    const result = Object.values(stats).map(c => ({
      ...c,
      grossProfit: c.revenue - c.estimatedCOGS,
      margin: c.revenue > 0 ? ((c.revenue - c.estimatedCOGS) / c.revenue) * 100 : 0
    })).sort((a, b) => b.revenue - a.revenue);
    res.json({ success: true, categories: result });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── SELLER COMMISSIONS ────────────────────────────────────────────────────────
// Per-seller commission over a date. The seller is the order's salesperson
// (picked at the POS, or the client's assigned one) and, for orders that
// predate salespeople, whoever rang it up (Order.cashier), matched against
// User.name.
// range: sales total × that user's commissionRate. Complimentary orders are
// excluded - same convention as profit-by-category - since no revenue actually
// came in to take a commission from. Every user with any sales in range is
// listed, including a 0%-rate one, so an admin can see who still needs a rate
// set rather than have them silently vanish from the report.

// ?source=backdated | live narrows a sales report to backdated sales (entered
// after the fact - Ledger -> Backdate Sale, or an import) or to live ones (the
// till, the client portal). Anything else means all of them - the default, so
// every existing caller is unchanged.
const salesSourceFilter = (source) => (source === 'backdated' ? { isBackdated: true }
  : source === 'live' ? { isBackdated: { $ne: true } } : {});
// Product, category and tier rates (lib/commissions.js); the person's own %
// is on their account. Payroll reads the same figures.
const loadCommissionRules = () => loadCommissionRulesFrom(Settings);
const commissionsFor = (match) => commissionsFromDb(mongoose, match);

app.get('/api/commission-rules', verifyToken, ...canViewReports, requirePermission('screen.reports.commissions'), async (req, res) => {
  try { res.json({ success: true, rules: await loadCommissionRules() }); }
  catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.put('/api/commission-rules', verifyToken, requireUserAdmin, async (req, res) => {
  try {
    const read = readCommissionRules(req.body);
    if (read.error) return res.status(400).json({ success: false, error: read.error });
    const before = await loadCommissionRules();
    await Settings.findOneAndUpdate({ key: COMMISSION_RULES_KEY }, { $set: { value: read.rules } }, { upsert: true });
    await logAudit(req, { action: 'update', entity: 'CommissionRules', before, after: read.rules });
    res.json({ success: true, rules: read.rules });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Same % for several people at once (or everyone): Admin Panel > Commission.
app.put('/api/users-commission-rate', verifyToken, requireUserAdmin, async (req, res) => {
  try {
    const rate = Number(req.body?.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) return res.status(400).json({ success: false, error: 'A rate is a percent from 0 to 100.' });
    const names = Array.isArray(req.body?.names) ? req.body.names.map(String) : null;
    const q = names ? { name: { $in: names } } : {};
    // A delegate (users.manage) cannot change a superadmin's account - nor
    // their own rate: a delegate set everyone's, their own included, to 100%.
    if (String(req.user?.role || '').toLowerCase() !== 'superadmin') {
      q.role = { $not: /^superadmin$/i };
      q._id = { $ne: req.user?._id };
    }
    const r = await User.updateMany(q, { $set: { commissionRate: rate } });
    await logAudit(req, { action: 'update', entity: 'CommissionRate', after: { rate, names: names || 'everyone', changed: r.modifiedCount } });
    res.json({ success: true, changed: r.modifiedCount });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.get('/api/reports/commissions', verifyToken, ...canViewReports, requirePermission('screen.reports.commissions'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const match = { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, ...salesSourceFilter(req.query.source) };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const { sellers, totalCommission } = await commissionsFor(match);
    res.json({ success: true, sellers, totalCommission });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── SALES BY CHANNEL (wholesale / retail) ────────────────────────────────────
// Orders placed before channels were recorded count as wholesale when their
// buyer's account carries a "wholesale" segment today.
app.get('/api/reports/sales-by-channel', verifyToken, ...canViewReports, requirePermission('screen.reports.saleschannel'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    const orders = await Order.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true },
      ...saleWhen(dayStart(start), dayEnd(end)),
    }, { channel: 1, clientId: 1, clientAccountId: 1, subtotal: 1, discount: 1, total: 1, items: 1, refundedAmount: 1 }).limit(50000).lean();
    const ids = [...new Set(orders.map(o => o.clientAccountId || o.clientId).filter(id => id && mongoose.Types.ObjectId.isValid(String(id))))];
    const wholesaleIds = new Set((await ClientAccount.find({ _id: { $in: ids }, segments: { $regex: /wholesale/i } }, { _id: 1 }).lean()).map(c => String(c._id)));
    const acc = {};
    for (const o of orders) {
      const ch = o.channel === 'Wholesale' || wholesaleIds.has(String(o.clientAccountId || o.clientId || '')) ? 'Wholesale' : 'Retail';
      const a = acc[ch] || (acc[ch] = { channel: ch, orders: 0, units: 0, gross: 0, discount: 0, net: 0, products: new Map() });
      a.orders += 1;
      a.gross += Number(o.subtotal) || 0;
      a.discount += Number(o.discount) || 0;
      a.net += (Number(o.total) || 0) - (Number(o.refundedAmount) || 0);
      for (const it of o.items || []) {
        const q = Number(it.quantity) || 0;
        a.units += q;
        const p = a.products.get(it.name) || { name: it.name, qty: 0, sales: 0 };
        p.qty += q; p.sales += (Number(it.price) || 0) * q;
        a.products.set(it.name, p);
      }
    }
    const totalNet = Object.values(acc).reduce((s, a) => s + a.net, 0);
    const channels = ['Retail', 'Wholesale'].map(ch => acc[ch] || { channel: ch, orders: 0, units: 0, gross: 0, discount: 0, net: 0, products: new Map() }).map(a => ({
      channel: a.channel, orders: a.orders, units: a.units,
      gross: roundMoney(a.gross), discount: roundMoney(a.discount), net: roundMoney(a.net),
      share: totalNet > 0 ? roundMoney((a.net / totalNet) * 100) : 0,
      topProducts: [...a.products.values()].sort((x, y) => y.sales - x.sales).slice(0, 10).map(p => ({ ...p, sales: roundMoney(p.sales) })),
    }));
    res.json({ success: true, channels, totalNet: roundMoney(totalNet) });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── SALES BY CUSTOMER ─────────────────────────────────────────────────────────
// Completed sales totalled per buyer, largest first, with what each still owes.
// A buyer is their client account when the order has one; otherwise the name
// on the order, so walk-in sales stay together under WALK-IN.
app.get('/api/reports/sales-by-customer', verifyToken, ...canViewReports, requirePermission('screen.reports.salescustomer'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    const orders = await Order.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true },
      ...saleWhen(dayStart(start), dayEnd(end)),
    }, { customerName: 1, clientId: 1, clientAccountId: 1, subtotal: 1, discount: 1, total: 1, refundedAmount: 1, items: 1, createdAt: 1, paymentMethod: 1, arSettled: 1, amountPaid: 1 }).limit(100000).lean();
    const ids = [...new Set(orders.map(o => String(o.clientAccountId || o.clientId || '')).filter(id => mongoose.Types.ObjectId.isValid(id)))];
    const accounts = new Map((await ClientAccount.find({ _id: { $in: ids } }, { name: 1, clientCode: 1, segments: 1 }).lean()).map(c => [String(c._id), c]));
    const acc = new Map();
    for (const o of orders) {
      const id = String(o.clientAccountId || o.clientId || '');
      const account = accounts.get(id);
      const key = account ? `acct:${id}` : `name:${String(o.customerName || 'WALK-IN').trim().toUpperCase() || 'WALK-IN'}`;
      const row = acc.get(key) || {
        customerId: account ? id : '', customerNumber: String(account?.clientCode || '').toUpperCase(),
        customer: account?.name || (String(o.customerName || '').trim().toUpperCase() || 'WALK-IN'),
        segments: account?.segments || [],
        orders: 0, units: 0, gross: 0, discount: 0, net: 0, lastSale: null,
      };
      row.orders += 1;
      row.units += (o.items || []).reduce((s, it) => s + (Number(it.quantity) || 0), 0);
      row.gross += Number(o.subtotal) || 0;
      row.discount += Number(o.discount) || 0;
      row.net += (Number(o.total) || 0) - (Number(o.refundedAmount) || 0);
      if (!row.lastSale || o.createdAt > row.lastSale) row.lastSale = o.createdAt;
      acc.set(key, row);
    }
    const totalNet = [...acc.values()].reduce((s, r) => s + r.net, 0);
    const customers = [...acc.values()]
      .map(r => ({ ...r, gross: roundMoney(r.gross), discount: roundMoney(r.discount), net: roundMoney(r.net), share: totalNet > 0 ? roundMoney((r.net / totalNet) * 100) : 0 }))
      .sort((a, b) => b.net - a.net);
    res.json({ success: true, customers, totalNet: roundMoney(totalNet), orders: orders.length });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── SALES BY PAYMENT METHOD ───────────────────────────────────────────────────
app.get('/api/reports/sales-by-payment', verifyToken, ...canViewReports, requirePermission('screen.reports.payments'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const match = { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, ...salesSourceFilter(req.query.source) };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const result = await Order.aggregate([
      { $match: match },
      { $group: { _id: '$paymentMethod', count: { $sum: 1 }, total: { $sum: '$total' }, subtotal: { $sum: '$subtotal' }, discount: { $sum: '$discount' } } },
      { $sort: { total: -1 } }
    ]);
    const grandTotal = result.reduce((s, r) => s + (r.total || 0), 0);
    res.json({ success: true, grandTotal, breakdown: result.map(r => ({ method: r._id, count: r.count, total: r.total, subtotal: r.subtotal, discount: r.discount, pct: grandTotal > 0 ? (r.total / grandTotal * 100) : 0 })) });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── SALES TREND - daily revenue buckets over a bounded range, plus a rolling
// moving average and the % change vs. the immediately-prior period of equal
// length. `period` only picks the default range length (week=7d, month=30d);
// an explicit start/end always wins. Same $dateToString/Asia-Manila bucketing
// as the analytics dashboard's dailyRevenue, and the same validateDateRange
// bound (92 days) every other export/report in this file uses.
app.get('/api/reports/sales-trend', verifyToken, ...canViewReports, async (req, res) => {
  try {
    const period = req.query.period === 'month' ? 'month' : 'week';
    const days = period === 'month' ? 30 : 7;
    const defaultEnd = new Date();
    const defaultStart = new Date(defaultEnd.getTime() - (days - 1) * 86400000);
    // Default window must be expressed in the SAME timezone the buckets are
    // grouped by (the business's own, below), or "today" resolves to a UTC date
    // whose local day-end can fall before the current moment - silently dropping
    // sales made during the early-morning hours.
    const startStr = req.query.start || businessDateStr(defaultStart);
    const endStr = req.query.end || businessDateStr(defaultEnd);
    const range = validateDateRange(startStr, endStr);
    if (!range.ok) return res.status(400).json({ success: false, error: range.error });
    const { startDate, endDate } = range;

    // Immediately-prior period of equal length, for the vs.-prior % change.
    const spanMs = endDate.getTime() - startDate.getTime();
    const priorEnd = new Date(startDate.getTime() - 1);
    const priorStart = new Date(startDate.getTime() - spanMs - 1);

    const bizScope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const [buckets, priorAgg] = await Promise.all([
      Order.aggregate([
        { $match: { ...bizScope, status: 'Completed', ...saleWhen(startDate, endDate) } },
        { $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: SALE_DATE_EXPR, timezone: businessTimeZone() } },
            net: { $sum: { $cond: ['$isComplimentary', 0, '$total'] } },
        }},
        { $sort: { _id: 1 } },
      ]),
      Order.aggregate([
        { $match: { ...bizScope, status: 'Completed', ...saleWhen(priorStart, priorEnd) } },
        { $group: { _id: null, net: { $sum: { $cond: ['$isComplimentary', 0, '$total'] } } } },
      ]),
    ]);

    const currentTotal = buckets.reduce((s, b) => s + (b.net || 0), 0);
    const priorTotal = priorAgg[0]?.net || 0;
    const changePct = priorTotal > 0
      ? +(((currentTotal - priorTotal) / priorTotal) * 100).toFixed(1)
      : (currentTotal > 0 ? 100 : 0);

    // 7-day rolling average of daily revenue, regardless of period - the range
    // length changes with period, the smoothing window doesn't need to.
    const window = 7;
    const series = buckets.map(b => ({ date: b._id, revenue: +(b.net || 0).toFixed(2) }));
    const withMovingAvg = series.map((b, i) => {
      const slice = series.slice(Math.max(0, i - window + 1), i + 1);
      const avg = slice.reduce((s, x) => s + x.revenue, 0) / slice.length;
      return { ...b, movingAvg: +avg.toFixed(2) };
    });

    res.json({
      success: true, period, buckets: withMovingAvg,
      currentTotal: +currentTotal.toFixed(2), priorTotal: +priorTotal.toFixed(2), changePct,
      range: { start: startDate, end: endDate },
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.get('/api/reports/sales-summary', verifyToken, ...canViewReports, requirePermission('screen.reports.salessummary'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const match = { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, ...salesSourceFilter(req.query.source) };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const orders = await Order.find(match, {
      orderNumber: 1, total: 1, subtotal: 1, paymentMethod: 1, payments: 1, createdAt: 1, completedAt: 1,
      customerName: 1, clientId: 1, clientAccountId: 1, 'items.name': 1, refundedAmount: 1,
      isBackdated: 1, 'items.productId': 1, 'items.quantity': 1, 'items.price': 1, 'items.sizeName': 1,
    }).sort({ createdAt: 1 }).lean();
    // A backdated sale was keyed at what the client paid, so its gross is today's
    // SRP of what it sold: where the items went for less, that is its discount.
    const bdIds = [...new Set(orders.filter(o => o.isBackdated).flatMap(o => (o.items || []).map(i => String(i.productId || ''))))].filter(id => mongoose.Types.ObjectId.isValid(id));
    const bdNames = [...new Set(orders.filter(o => o.isBackdated).flatMap(o => (o.items || []).filter(i => !i.productId).map(i => String(i.name || '').replace(/\s*\([^)]*\)\s*$/, ''))))];
    const srpProducts = (bdIds.length || bdNames.length) ? await Product.find({ businessType: BUSINESS_TYPE, $or: [{ _id: { $in: bdIds } }, { name: { $in: bdNames } }] }, { name: 1, basePrice: 1, sizes: 1 }).lean() : [];
    const srpById = new Map(srpProducts.map(p => [String(p._id), p])), srpByName = new Map(srpProducts.map(p => [String(p.name).trim().toUpperCase(), p]));
    const srpGross = (o) => roundMoney((o.items || []).reduce((t, it) => {
      const qty = Number(it.quantity) || 0;
      const p = srpById.get(String(it.productId || '')) || srpByName.get(String(it.name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toUpperCase());
      const size = it.sizeName || (String(it.name || '').match(/\(([^)]+)\)$/) || [])[1];
      const sized = size && (p?.sizes || []).find(z => String(z.name || '').toUpperCase() === String(size).toUpperCase());
      const srp = Number(sized?.price) || Number(p?.basePrice) || 0;
      return t + qty * Math.max(srp, Number(it.price) || 0);
    }, 0));
    for (const o of orders) if (o.isBackdated) { const g = srpGross(o); if (g > (Number(o.subtotal) || 0)) o.subtotal = g; }
    // By the day of the sale, as each row is dated - not the day it was ordered.
    orders.sort((a, b) => new Date(a.completedAt || a.createdAt) - new Date(b.completedAt || b.createdAt));

    // Resolve to the client's standard CUS-1000-A0000 code, not the raw ObjectId
    // stored on the order (clientId / clientAccountId are internal references).
    // No linked ClientAccount = a genuine walk-in - gets the reserved walk-in code,
    // never a blank ID.
    const clientRefIds = [...new Set(orders.map(o => o.clientId || o.clientAccountId).filter(Boolean))];
    const clientDocs = clientRefIds.length ? await ClientAccount.find({ _id: { $in: clientRefIds } }, { clientCode: 1, segments: 1 }).lean() : [];
    const clientCodeById = Object.fromEntries(clientDocs.map(c => [String(c._id), c.clientCode]));
    // Market segment: the client's price tier (the segment their prices come
    // from), else their first segment tag. No account = walk-in.
    const tierNames = new Set((mongoose.modelNames().includes('PriceTier') ? await mongoose.model('PriceTier').find({}, { name: 1 }).lean() : []).map(t => t.name));
    const segmentById = Object.fromEntries(clientDocs.map(c => [String(c._id), (c.segments || []).find(x => tierNames.has(x)) || (c.segments || [])[0] || 'No segment']));
    const segmentOf = (o) => { const id = String(o.clientId || o.clientAccountId || ''); return id && segmentById[id] ? segmentById[id] : 'Walk-in'; };

    // A "Split" sale saved without its parts: read them back from the sale's
    // own entry, account by account, so no report ever says just "Split".
    const bareSplits = orders.filter(o => o.paymentMethod === 'Split' && !(o.payments || []).some(p => p.method && p.method !== 'Split' && Number(p.amount) > 0));
    if (bareSplits.length) {
      const METHOD_OF = { '111000': 'Cash', '112000': 'Bank Transfer', '113000': 'E-Wallet', '115000': 'Check', '120000': 'On Account', '260100': 'Client Credit', '260200': 'Deposit' };
      // A till sale's entry carries the order number as its reference; a
      // backdated one names it in its description ("Backdated sale: ORD-...").
      const nums = bareSplits.map(o => String(o.orderNumber));
      const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const ents = (await JournalEntry.find({ $or: [{ reference: { $in: nums }, description: /^Sales & COGS/ }, { description: new RegExp(`^Backdated sale: (${nums.map(esc).join('|')})(\\s|$|\\()`) }] }, { reference: 1, description: 1, lines: 1 }).sort({ _id: 1 }).lean())
        .map(e => ({ ...e, reference: /^Backdated sale: /.test(e.description || '') ? String(e.description).slice(16).split(/[\s(]/)[0] : e.reference }));
      const partsOf = new Map();
      for (const e of ents) {
        const parts = new Map();
        for (const l of e.lines || []) {
          const code = String(l.accountCode), d = Number(l.debit) || 0;
          if (!(d > 0) || /^5/.test(code) || code === '130000') continue;
          const m = METHOD_OF[code] || (/^11/.test(code) ? l.accountName : null);
          if (m) parts.set(m, roundMoney((parts.get(m) || 0) + d));
        }
        if (parts.size) partsOf.set(String(e.reference), [...parts].map(([method, amount]) => ({ method, amount })));
      }
      for (const o of bareSplits) { const p = partsOf.get(String(o.orderNumber)); if (p) o.payments = p; }
    }
    const CREDIT_METHODS = ['On Account', 'Credit', 'Charge', 'A/R'];
    // Paid by "Stock Transfer": stock sent to a branch, not a sale. Kept out of
    // the sales and totals, and listed on its own under the A/R collected.
    const IS_TRANSFER = (m) => /stock\s*transfer|branch\s*transfer/i.test(String(m || ''));
    const transfers = [];
    const rows = orders.map(o => {
      const all = (o.payments && o.payments.length) ? o.payments : [{ method: o.paymentMethod || 'Cash', amount: o.total || 0 }];
      const moved = roundMoney(all.filter(p => IS_TRANSFER(p.method)).reduce((t, p) => t + (Number(p.amount) || 0), 0));
      if (moved > 0) {
        const refId = o.clientId || o.clientAccountId || '';
        transfers.push({ date: o.completedAt || o.createdAt, orderNumber: o.orderNumber, customerId: (clientCodeById[String(refId)] || WALK_IN_CUSTOMER_CODE).toUpperCase(),
          customerName: (o.customerName || 'WALK-IN').toUpperCase(), method: all.find(p => IS_TRANSFER(p.method))?.method || 'Stock Transfer', amount: moved, srp: moved, cost: null, share: moved / (Number(o.total) || moved || 1),
          items: [...new Set((o.items || []).map(i => i.name).filter(Boolean))] });
        if (moved >= (Number(o.total) || 0) - 0.005) return null;
        const keep = ((Number(o.total) || 0) - moved) / (Number(o.total) || 1);
        o = { ...o, payments: all.filter(p => !IS_TRANSFER(p.method)), total: roundMoney((Number(o.total) || 0) - moved), subtotal: roundMoney((Number(o.subtotal) || 0) * keep) };
      }
      // Credit (sold on account) is owed, not received: its own column, never E-Wallet.
      const ch = { cash: 0, ewallet: 0, bank: 0, delivery: 0, credit: 0 };
      const methods = {};
      const splits = (o.payments && o.payments.length)
        ? o.payments
        : [{ method: o.paymentMethod || 'Cash', amount: o.total || 0 }];
      for (const p of splits) {
        const amt = Number(p.amount) || 0;
        const m = p.method || 'Cash';
        ch[CREDIT_METHODS.includes(m) ? 'credit' : paymentChannel(m)] += amt;
        // On Account, Credit, Charge, A/R: all the same - sold on credit, owed.
        const label = CREDIT_METHODS.includes(m) ? 'On Account / Credit (A/R)' : m;
        methods[label] = (methods[label] || 0) + amt;
      }
      const refId = o.clientId || o.clientAccountId || '';
      return {
        date: o.completedAt || o.createdAt, orderNumber: o.orderNumber,
        customerId: (clientCodeById[String(refId)] || WALK_IN_CUSTOMER_CODE).toUpperCase(),
        customerName: (o.customerName || 'WALK-IN').toUpperCase(),
        segment: segmentOf(o),
        // Subtotal is the sale before discount and delivery fee; Total is what
        // was charged. Both are shown, side by side.
        ...ch, methods, subtotal: Number(o.subtotal) || 0, total: Number(o.total) || 0,
        // Handed back since (a partial refund leaves the sale Completed), so the
        // report can show what the sale came to in the end.
        refunded: roundMoney(Number(o.refundedAmount) || 0),
        // Product names, so the report can be searched by product.
        items: [...new Set((o.items || []).map(i => i.name).filter(Boolean))],
      };
    }).filter(Boolean);
    // Stock sent to branches through the hub (HT-…): never a sale, listed here
    // with the rest, at cost as on its slip. Voided, refused or not yet approved ones are left out.
    if (mongoose.modelNames().includes('CrossTransfer')) {
      const hubMatch = { businessType: BUSINESS_TYPE, direction: 'outbound', status: { $in: ['Pending', 'Accepted', 'Released', 'Received'] } };
      if (start || end) hubMatch.createdAt = { ...(start ? { $gte: dayStart(start) } : {}), ...(end ? { $lte: dayEnd(end) } : {}) };
      const hub = await mongoose.model('CrossTransfer').find(hubMatch, { shipmentRef: 1, reference: 1, partnerName: 1, partnerSlug: 1, billedTo: 1, itemName: 1, qtyBase: 1, unitCost: 1, createdAt: 1 }).sort({ createdAt: 1 }).limit(5000).lean();
      const byShip = new Map();
      for (const t of hub) {
        const key = t.shipmentRef || String(t.reference || '').replace(/-L\d+$/, '') || String(t._id);
        if (!byShip.has(key)) byShip.set(key, { date: t.createdAt, orderNumber: key, customerId: '', customerName: String(t.billedTo || t.partnerName || t.partnerSlug || '').toUpperCase(), method: 'Hub transfer (at cost)', amount: 0, srp: null, cost: 0, items: [] });
        const sh = byShip.get(key);
        sh.amount = roundMoney(sh.amount + roundMoney((Number(t.qtyBase) || 0) * (Number(t.unitCost) || 0)));
        sh.cost = sh.amount;
        if (t.itemName && !sh.items.includes(t.itemName)) sh.items.push(t.itemName);
      }
      transfers.push(...byShip.values());
      transfers.sort((x, y) => new Date(x.date) - new Date(y.date));
    }
    // What the transferred stock cost: from the stock card each sale wrote
    // (quantity out x the cost on the card), in proportion when only part of
    // the sale was paid by transfer.
    const saleRefs = transfers.filter(x => x.cost === null).map(x => String(x.orderNumber));
    if (saleRefs.length) {
      const costs = await StockCard.aggregate([
        { $match: { reference: { $in: saleRefs }, type: 'Sale', qtyChange: { $lt: 0 } } },
        { $group: { _id: '$reference', cost: { $sum: { $multiply: [{ $abs: '$qtyChange' }, { $ifNull: ['$unitCost', 0] }] } } } },
      ]);
      const costOf = new Map(costs.map(c => [String(c._id), c.cost]));
      for (const x of transfers) if (x.cost === null) x.cost = roundMoney((costOf.get(String(x.orderNumber)) || 0) * Math.min(1, x.share || 1));
    }
    for (const x of transfers) delete x.share;
    const transferTotals = {
      total: roundMoney(transfers.reduce((t, x) => t + x.amount, 0)), count: transfers.length,
      // At SRP: the transfer sales as priced. At cost: those plus the hub shipments.
      srp: roundMoney(transfers.reduce((t, x) => t + (Number(x.srp) || 0), 0)),
      cost: roundMoney(transfers.reduce((t, x) => t + (Number(x.cost) || 0), 0)),
    };

    const totals = rows.reduce((t, r) => {
      t.cash += r.cash; t.ewallet += r.ewallet; t.bank += r.bank; t.delivery += r.delivery; t.credit += r.credit; t.total += r.total; t.subtotal += r.subtotal; t.refunded += r.refunded;
      for (const [m, a] of Object.entries(r.methods)) t.methods[m] = (t.methods[m] || 0) + a;
      return t;
    }, { cash: 0, ewallet: 0, bank: 0, delivery: 0, credit: 0, subtotal: 0, total: 0, refunded: 0, methods: {} });
    totals.refunded = roundMoney(totals.refunded);
    totals.subtotal = roundMoney(totals.subtotal);
    totals.credit = roundMoney(totals.credit);

    // A/R collected in this same range, whenever the sale itself was made: a
    // sale on account appears above on its own day, and the money for it on
    // the day it came in - so "what came in today" includes yesterday's (or
    // last month's) credit sales settled today. A bounced check never was
    // money and is left out. Dated by when it was collected (the record's own
    // time for a collection saved before that date was kept).
    const when = { $ifNull: ['$arPayments.collectionDate', '$arPayments.createdAt'] };
    const inRange = [];
    if (start) inRange.push({ $gte: [when, dayStart(start)] });
    if (end) inRange.push({ $lte: [when, dayEnd(end)] });
    const paid = await Order.aggregate([
      { $match: { businessType: BUSINESS_TYPE, ...tenantScope(req), 'arPayments.0': { $exists: true } } },
      { $unwind: '$arPayments' },
      { $match: { 'arPayments.checkStatus': { $ne: 'Bounced' }, ...(inRange.length ? { $expr: { $and: inRange } } : {}) } },
      { $project: {
        _id: 0, when, orderNumber: 1, saleDate: '$createdAt', customerName: 1, clientId: 1, clientAccountId: 1,
        method: '$arPayments.paymentMethod', reference: { $ifNull: ['$arPayments.referenceNumber', ''] },
        checkNumber: { $ifNull: ['$arPayments.checkNumber', ''] },
        checkBank: { $ifNull: ['$arPayments.checkBank', ''] },
        checkDate: '$arPayments.checkDate', checkStatus: { $ifNull: ['$arPayments.checkStatus', ''] },
        depositDate: '$arPayments.depositDate',
        amount: '$arPayments.amount', collectedBy: { $ifNull: ['$arPayments.collectedBy', ''] },
        recordedBy: { $ifNull: ['$arPayments.recordedBy', ''] },
      } },
      { $sort: { customerName: 1, when: 1 } },
    ]);
    const DAY = 86400000;
    const collections = paid.map((p) => {
      // Where the money is now: a check on hand or deposited is not in the
      // bank yet; anything else was taken as paid on the day.
      const held = p.checkNumber && (p.checkStatus === 'On Hand' || (!p.checkStatus && !p.depositDate));
      const status = p.checkNumber
        ? (p.checkStatus || (p.depositDate ? 'Deposited' : 'On Hand'))
        : (p.depositDate ? 'Deposited' : 'Received');
      return {
        date: p.when, orderNumber: p.orderNumber, saleDate: p.saleDate,
        customerName: (p.customerName || 'WALK-IN').toUpperCase(),
        method: p.method || 'Cash',
        reference: p.checkNumber ? `Check ${p.checkNumber}` : p.reference,
        checkNumber: p.checkNumber || '', checkBank: p.checkBank || '',
        checkDate: p.checkDate || null, depositDate: p.depositDate || null,
        status, undeposited: !!held,
        // How long the customer took to pay this sale.
        daysToPay: p.saleDate && p.when ? Math.max(0, Math.round((new Date(p.when) - new Date(p.saleDate)) / DAY)) : null,
        amount: roundMoney(Number(p.amount) || 0), collectedBy: p.collectedBy || p.recordedBy || '',
      };
    });
    const collectionTotals = collections.reduce((t, c) => {
      t.total = roundMoney(t.total + c.amount);
      t.count += 1;
      t.methods[c.method] = roundMoney((t.methods[c.method] || 0) + c.amount);
      if (c.undeposited) t.undeposited = roundMoney(t.undeposited + c.amount);
      const k = c.customerName;
      t.customers[k] = { count: (t.customers[k]?.count || 0) + 1, amount: roundMoney((t.customers[k]?.amount || 0) + c.amount) };
      return t;
    }, { total: 0, count: 0, undeposited: 0, methods: {}, customers: {} });

    // Sales by market segment, largest first.
    const segMap = new Map();
    for (const r of rows) {
      const g = segMap.get(r.segment) || { segment: r.segment, count: 0, total: 0, refunded: 0 };
      g.count += 1; g.total = roundMoney(g.total + (Number(r.total) || 0)); g.refunded = roundMoney(g.refunded + (Number(r.refunded) || 0));
      segMap.set(r.segment, g);
    }
    const grand = [...segMap.values()].reduce((t, g) => t + g.total, 0) || 1;
    const bySegment = [...segMap.values()].map(g => ({ ...g, share: Math.round((g.total / grand) * 1000) / 10 })).sort((a, b) => b.total - a.total);
    res.json({ success: true, rows, totals, collections, collectionTotals, transfers, transferTotals, bySegment });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── INVENTORY SOLD ──────────────────────────────────────────────────────────
// The stock behind the Sales page's range: the same sales (completed in it, not
// complimentary, the same source and search), by stock item.
app.get('/api/reports/inventory-sold', verifyToken, ...canViewReports, requirePermission('screen.reports.salessummary'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end || Number.isNaN(dayStart(start).getTime()) || Number.isNaN(dayEnd(end).getTime())) return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const match = { ...scope, status: 'Completed', isComplimentary: { $ne: true }, ...salesSourceFilter(req.query.source) };
    addSaleRange(match, dayStart(start), dayEnd(end));
    const [orders, products, inventory] = await Promise.all([
      Order.find(match, { orderNumber: 1, customerName: 1, clientId: 1, clientAccountId: 1, billingNumber: 1, orNumber: 1, drNumber: 1, stockMoves: 1, paymentMethod: 1, payments: 1,
        'items.name': 1, 'items.productId': 1, 'items.productCode': 1, 'items.price': 1, 'items.quantity': 1, 'items.refundedQty': 1, 'items.isCombo': 1, 'items.comboItems': 1 }).lean(),
      Product.find(scope, { name: 1, productCode: 1, baseSize: 1, baseRecipe: 1, sizes: 1 }).lean(),
      Inventory.find(scope, { itemName: 1, itemCode: 1, unit: 1, unitCost: 1, stockQty: 1, packSize: 1, unitMultiplier: 1 }).lean(),
    ]);
    const refOf = (o) => String(o.clientId || o.clientAccountId || '');
    const ids = [...new Set(orders.map(refOf))].filter(id => mongoose.Types.ObjectId.isValid(id) && id);
    const clients = new Map(ids.length ? (await ClientAccount.find({ _id: { $in: ids } }, { clientCode: 1, name: 1 }).lean()).map(c => [String(c._id), c]) : []);
    for (const o of orders) {
      const c = clients.get(refOf(o));
      o.customerCode = c?.clientCode || WALK_IN_CUSTOMER_CODE;
      o.customerName = `${o.customerName || 'WALK-IN'} ${c?.name || ''}`;
    }
    // Stock sent to a branch on a "Stock Transfer" sale left the shelf but was
    // not sold: counted apart, under the sold stock.
    const moved = orders.filter(isTransferOrder), sold = orders.filter(o => !isTransferOrder(o));
    // Stock sent to branches through the hub (HT-…) is never an order: each
    // shipment reads as one, its lines taken off at the cost on the slip.
    if (mongoose.modelNames().includes('CrossTransfer')) {
      const hub = await mongoose.model('CrossTransfer').find({ businessType: BUSINESS_TYPE, direction: 'outbound', status: { $in: ['Pending', 'Accepted', 'Released', 'Received'] }, createdAt: { $gte: dayStart(start), $lte: dayEnd(end) } },
        { shipmentRef: 1, reference: 1, partnerName: 1, partnerSlug: 1, billedTo: 1, itemId: 1, qtyBase: 1, unitCost: 1 }).limit(5000).lean();
      const byShip = new Map();
      for (const t of hub) {
        if (!t.itemId || !(Number(t.qtyBase) > 0)) continue;
        const k = t.shipmentRef || String(t.reference || '').replace(/-L\d+$/, '') || String(t._id);
        if (!byShip.has(k)) byShip.set(k, { orderNumber: k, customerName: String(t.billedTo || t.partnerName || t.partnerSlug || ''), items: [], stockMoves: [] });
        byShip.get(k).stockMoves.push({ invId: t.itemId, qty: Number(t.qtyBase), unitCost: Number(t.unitCost) || 0 });
      }
      moved.push(...byShip.values());
    }
    const transfers = moved.length ? inventorySold({ orders: moved, products, inventory, unitsPerSale: baseUnitsPerSale, search: req.query.q }) : null;
    res.json({ success: true, orders: sold.length, ...inventorySold({ orders: sold, products, inventory, unitsPerSale: baseUnitsPerSale, search: req.query.q }),
      transfers: transfers ? { orders: moved.length, ...transfers } : null });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── SALES LINE ITEMS ─────────────────────────────────────────────────────────
// One row per order LINE (not per order) - the item-level detail Summary Sales
// deliberately leaves out. Same Completed/non-comp filter and date range as
// sales-summary, so the two reports reconcile against each other.
app.get('/api/reports/sales-line-items', verifyToken, ...canViewReports, requirePermission('screen.reports.salessummary'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const match = { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, ...salesSourceFilter(req.query.source) };
    addSaleRange(match, start ? dayStart(start) : null, end ? dayEnd(end) : null);
    const orders = await Order.find(match, {
      orderNumber: 1, paymentMethod: 1, createdAt: 1, completedAt: 1, customerName: 1, clientId: 1, clientAccountId: 1, items: 1,
      billingNumber: 1, orNumber: 1, drNumber: 1, deliveryReceipts: 1, discount: 1,
    }).sort({ createdAt: 1 }).lean();

    const clientRefIds = [...new Set(orders.map(o => o.clientId || o.clientAccountId).filter(Boolean))];
    const clientCodeById = clientRefIds.length
      ? Object.fromEntries((await ClientAccount.find({ _id: { $in: clientRefIds } }, { clientCode: 1 }).lean())
          .map(c => [String(c._id), c.clientCode]))
      : {};

    // Resolve each combo component's own product code so the report shows it.
    const compIds = [...new Set(orders.flatMap(o => (o.items || [])
      .filter(it => it.isCombo && Array.isArray(it.comboItems))
      .flatMap(it => it.comboItems.map(c => c.productId).filter(Boolean))))];
    const codeByProductId = compIds.length
      ? Object.fromEntries((await Product.find({ _id: { $in: compIds } }, { productCode: 1 }).lean())
          .map(p => [String(p._id), p.productCode || '']))
      : {};

    // SRP for a sale made before lines carried it: the product's current SRP,
    // for a line sold as the product itself (not a size).
    const oldLineIds = [...new Set(orders.flatMap(o => (o.items || [])
      .filter(it => it.listPrice == null && it.productId && !it.isCombo).map(it => String(it.productId))))]
      .filter(id => mongoose.Types.ObjectId.isValid(id));
    const srpNow = oldLineIds.length
      ? new Map((await Product.find({ _id: { $in: oldLineIds } }, { name: 1, basePrice: 1 }).lean()).map(p => [String(p._id), p]))
      : new Map();

    const rows = [];
    for (const o of orders) {
      const refId = o.clientId || o.clientAccountId || '';
      const customerId = (clientCodeById[String(refId)] || WALK_IN_CUSTOMER_CODE).toUpperCase();
      const customerName = (o.customerName || 'WALK-IN').toUpperCase();
      // The document-level fields the daily sales report asks for: posting date
      // (when the sale completed and reached the books), document date (when
      // the order was taken), and the billing / delivery / invoice numbers.
      const docFields = {
        postingDate: o.completedAt || o.createdAt, documentDate: o.createdAt,
        billingNumber: o.billingNumber || '', orNumber: o.orNumber || '',
        drNumbers: (o.deliveryReceipts || []).map(d => d.drNumber).join(', ') || o.drNumber || '',
      };
      // Each line's discount: its own (product/cashier) percent first, then its
      // share of any order-level discount, spread by what is left of each line.
      const lineInfo = (o.items || []).map((it) => {
        const qty = Number(it.quantity) || 0;
        const gross = (Number(it.price) || 0) * qty + (it.selectedAddOns || []).reduce((s, a) => s + (Number(a.price) || 0), 0) * qty;
        const pct = Math.max(Number(it.productDiscountPercent) || 0, Number(it.discountPercent) || 0);
        return { gross, own: Math.round(gross * pct) / 100 };
      });
      const ownTotal = lineInfo.reduce((s, l) => s + l.own, 0);
      const orderLevel = Math.max(0, (Number(o.discount) || 0) - ownTotal);
      const base = lineInfo.reduce((s, l) => s + (l.gross - l.own), 0);
      for (const [idx, it] of (o.items || []).entries()) {
        const qty = Number(it.quantity) || 0;
        const lineTotal = lineInfo[idx].gross;
        const share = base > 0 ? orderLevel * (lineInfo[idx].gross - lineInfo[idx].own) / base : 0;
        const lineDiscount = Math.round((lineInfo[idx].own + share) * 100) / 100;
        const isCombo = it.isCombo && Array.isArray(it.comboItems) && it.comboItems.length > 0;
        const netSales = Math.round((lineTotal - lineDiscount) * 100) / 100;
        // SRP beside what was actually charged: a client on a price tier shows
        // its SRP and the lower (or higher) price it paid; a sale at SRP shows
        // the same figure in both. Add-ons are counted in both, as charged.
        const addOnUnit = (it.selectedAddOns || []).reduce((sum, a) => sum + (Number(a.price) || 0), 0);
        const old = srpNow.get(String(it.productId || ''));
        const baseSrp = it.listPrice != null ? Number(it.listPrice)
          : (old && sameName(old.name, it.name) ? Number(old.basePrice) || 0 : Number(it.price) || 0);
        rows.push({
          date: o.completedAt || o.createdAt, orderNumber: o.orderNumber, paymentMethod: o.paymentMethod,
          customerId, customerName, ...docFields,
          itemCode: (it.productCode || '').toUpperCase(), itemName: (it.name || '').toUpperCase(), quantity: qty, lineTotal,
          unitPrice: qty ? Math.round((lineTotal / qty) * 100) / 100 : 0,
          srp: roundMoney(baseSrp + addOnUnit),
          unitAfterDiscount: qty ? Math.round((netSales / qty) * 100) / 100 : 0,
          grossSales: lineTotal, discount: lineDiscount, netSales,
          isCombo,
        });
        // For a promo/combo, list the products it includes as indented sub-rows.
        // They carry the component quantity but ₱0 - the combo row holds the price,
        // so components are informational and don't double-count the grand total.
        if (isCombo) {
          for (const comp of it.comboItems) {
            rows.push({
              date: o.completedAt || o.createdAt, orderNumber: o.orderNumber, paymentMethod: o.paymentMethod,
              customerId, customerName, ...docFields,
              unitPrice: 0, grossSales: 0, discount: 0, netSales: 0,
              itemCode: (codeByProductId[String(comp.productId)] || '').toUpperCase(),
              itemName: (comp.name || '').toUpperCase() + (comp.sizeName ? ` (${comp.sizeName})` : ''),
              quantity: (Number(comp.quantity) || 1) * qty, lineTotal: 0,
              isComponent: true,
            });
          }
        }
      }
    }
    const grandTotal = rows.reduce((s, r) => s + r.lineTotal, 0);
    const totals = rows.reduce((t, r) => ({ gross: t.gross + (r.grossSales || 0), discount: t.discount + (r.discount || 0), net: t.net + (r.netSales || 0) }), { gross: 0, discount: 0, net: 0 });
    res.json({ success: true, rows, grandTotal, totals: { gross: roundMoney(totals.gross), discount: roundMoney(totals.discount), net: roundMoney(totals.net) } });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── STATEMENT OF CASH FLOWS (direct method) ──────────────────────────────────
// Read from the ledger, like the P&L and balance sheet: every entry that moved
// cash, classified by what was on the other side of it (lib/cashFlow.js).
// Opening cash is every cash line dated before the range; the closing figure
// is checked against the ledger's own cash balance at the end of it.
app.get('/api/reports/cash-flow', verifyToken, ...canViewReports, requirePermission('screen.reports.cashflow'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    const from = dayStart(start), to = dayEnd(end);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return res.status(400).json({ success: false, error: 'Invalid date range.' });
    const CASH = /^11[1-5]/;
    const cashBalanceBefore = async (when, inclusive) => {
      const agg = await JournalEntry.aggregate([
        { $match: { date: inclusive ? { $lte: when } : { $lt: when }, 'lines.accountCode': CASH } },
        { $unwind: '$lines' },
        { $match: { 'lines.accountCode': CASH } },
        { $group: { _id: null, dr: { $sum: { $ifNull: ['$lines.debit', 0] } }, cr: { $sum: { $ifNull: ['$lines.credit', 0] } } } },
      ]);
      return roundMoney((agg[0]?.dr || 0) - (agg[0]?.cr || 0));
    };
    const [openingCash, ledgerClosing, entries] = await Promise.all([
      cashBalanceBefore(from, false),
      cashBalanceBefore(to, true),
      JournalEntry.find({ date: { $gte: from, $lte: to }, 'lines.accountCode': CASH }, { lines: 1 }).lean(),
    ]);
    const cf = buildCashFlow({ entries, openingCash });
    res.json({ success: true, period: { start: from, end: to }, ...cf, ledgerClosingCash: ledgerClosing, ties: Math.abs(ledgerClosing - cf.closingCash) < 0.01 });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── DAILY SALES SUMMARY: one row per sales document ─────────────────────────
// Posting date, document date, customer number and name, billing / delivery /
// invoice numbers and the amount - the summary the daily sales report calls
// for, beside the detailed line report above. Filtered by POSTING date (when
// the sale reached the books), which is what the day's deposit ties to.
app.get('/api/reports/sales-documents', verifyToken, ...canViewReports, requirePermission('screen.reports.salessummary'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    const from = dayStart(start), to = dayEnd(end);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return res.status(400).json({ success: false, error: 'Invalid date range.' });
    const orders = await Order.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, ...salesSourceFilter(req.query.source),
      $or: [{ completedAt: { $gte: from, $lte: to } }, { completedAt: null, createdAt: { $gte: from, $lte: to } }],
    }, {
      orderNumber: 1, createdAt: 1, completedAt: 1, customerName: 1, clientId: 1, clientAccountId: 1, paymentMethod: 1,
      billingNumber: 1, orNumber: 1, drNumber: 1, deliveryReceipts: 1, subtotal: 1, discount: 1, total: 1, vatAmount: 1, 'items.name': 1, 'items.productCode': 1,
    }).sort({ completedAt: 1, createdAt: 1 }).limit(20000).lean();
    const refIds = [...new Set(orders.map(o => o.clientId || o.clientAccountId).filter(Boolean))].filter(id => mongoose.Types.ObjectId.isValid(String(id)));
    const accounts = refIds.length ? await ClientAccount.find({ _id: { $in: refIds } }, { clientCode: 1, name: 1 }).lean() : [];
    const codeById = Object.fromEntries(accounts.map(c => [String(c._id), c.clientCode]));
    const nameById = Object.fromEntries(accounts.map(c => [String(c._id), c.name]));
    const rows = orders.map(o => ({
      postingDate: o.completedAt || o.createdAt, documentDate: o.createdAt,
      customerNumber: (codeById[String(o.clientId || o.clientAccountId || '')] || WALK_IN_CUSTOMER_CODE).toUpperCase(),
      // A sale on a client's account is theirs, whatever the till typed as the name.
      customerName: (nameById[String(o.clientId || o.clientAccountId || '')] || o.customerName || 'WALK-IN').toUpperCase(),
      orderNumber: o.orderNumber, billingNumber: o.billingNumber || '', orNumber: o.orNumber || '',
      drNumbers: (o.deliveryReceipts || []).map(d => d.drNumber).join(', ') || o.drNumber || '',
      paymentMethod: o.paymentMethod || '',
      // What was on it, so the page's search finds an order by product.
      items: [...new Set((o.items || []).flatMap(i => [i.name, i.productCode]).filter(Boolean))],
      gross: roundMoney(o.subtotal || 0), discount: roundMoney(o.discount || 0), amount: roundMoney(o.total || 0), vat: roundMoney(o.vatAmount || 0),
    }));
    const total = roundMoney(rows.reduce((s, r) => s + r.amount, 0));
    res.json({ success: true, rows, total, count: rows.length });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// ── REPORT: NON-VAT PERCENTAGE TAX (3%) ──────────────────────────────────────
// Read-only. Computes the 3% non-VAT percentage tax over a REQUIRED date range.
// Base = net collected (gross receipts actually received) = Σ order.total, mirroring
// the sales reports' "Completed, non-complimentary" filter (so voids & comps are
// excluded). 410000 is booked gross-of-discount, so an explicit "less: sales
// discounts" line is returned and the figure reconciles to cash received.
// Aggregate-based - no in-memory full scan. No schema/journal changes (report only).
// The report and the accrual below read the SAME figure, so what the books
// carry is what the return will show.
// Only NON-VAT sales count: an order stamped with a VAT rate was a VAT sale
// (it owes output VAT, never this tax), so a month in which the business
// registered for VAT part-way through is taxed only on the days before. And
// money handed back on a partial refund was never a receipt, so it comes off.
async function percentageTaxBetween(req, startDate, endDate) {
  const agg = await Order.aggregate([
    { $match: { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, vatRate: { $in: [0, null] }, createdAt: { $gte: startDate, $lte: endDate } } },
    { $group: {
        _id: null,
        netCollected: { $sum: { $subtract: [{ $ifNull: ['$total', 0] }, { $ifNull: ['$refundedAmount', 0] }] } },
        discounts:    { $sum: { $ifNull: ['$discount', 0] } },
        orders:       { $sum: 1 },
    } },
  ]);
  const a = agg[0] || { netCollected: 0, discounts: 0, orders: 0 };
  return { a, tax: computePercentageTax({ netCollected: a.netCollected, discounts: a.discounts }) };
}

// ── ACCRUE PERCENTAGE TAX FOR A MONTH ─────────────────────────────────────
// Books the month's 3% percentage tax: DR 745000 Percentage Tax Expense /
// CR 230400 Percentage Tax Payable, dated the last day of the month.
//
// It posts the DIFFERENCE between what the month owes now and what has
// already been accrued for it. So running it again after a sale in that month
// was voided corrects the books (a negative difference reverses the excess),
// and running it with nothing changed posts nothing. Refused for a closed
// month. Whether VAT applies is decided per sale (see percentageTaxBetween),
// not by today's setting, so a month from before VAT registration can still
// be accrued after it.
//
// Runs as one transaction that first bumps a per-month lock counter: two
// clicks at once used to both read "nothing accrued yet" and post twice.
app.post('/api/reports/percentage-tax/accrue', verifyToken, requireStaff, requirePermission('accounting.manage'), atomic(mongoose, async (req, res) => {
  try {
    const m = /^(\d{4})-(\d{2})$/.exec(String(req.body?.month || ''));
    if (!m) return res.status(400).json({ success: false, error: 'Give the month as YYYY-MM.' });
    const year = Number(m[1]); const month = Number(m[2]);
    if (month < 1 || month > 12) return res.status(400).json({ success: false, error: 'Give the month as YYYY-MM.' });

    const startDate = new Date(year, month - 1, 1, 0, 0, 0, 0);
    const endDate = new Date(year, month, 0, 23, 59, 59, 999);      // last day of the month
    if (endDate > new Date()) {
      return res.status(400).json({ success: false, error: 'A month can only be accrued once it has ended.' });
    }
    const lock = await periodLockFor(endDate);
    if (lock) return res.status(423).json({ success: false, error: `${m[1]}-${m[2]} is closed. Reopen it to accrue, or accrue before closing.` });

    const refBase = `PCT-${m[1]}-${m[2]}`;
    await mongoose.model('Counter').findOneAndUpdate({ _id: `LOCK-${refBase}` }, { $inc: { seq: 1 } }, { upsert: true });
    const { a, tax } = await percentageTaxBetween(req, startDate, endDate);
    if (!a.orders) {
      const vatRow = await Settings.findOne({ key: 'vatEnabled' }).lean();
      if (vatRow?.value === true || vatRow?.value === 'true') {
        return res.status(400).json({ success: false, error: 'This business is VAT-registered and had no non-VAT sales that month, so it owes no 3% percentage tax for it.' });
      }
    }
    const prior = await JournalEntry.aggregate([
      { $match: { reference: { $regex: `^${refBase}` } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '230400' } },
      { $group: { _id: null, cr: { $sum: { $ifNull: ['$lines.credit', 0] } }, dr: { $sum: { $ifNull: ['$lines.debit', 0] } } } },
    ]);
    const alreadyAccrued = Math.round(((prior[0]?.cr || 0) - (prior[0]?.dr || 0)) * 100) / 100;
    const delta = Math.round((tax.taxDue - alreadyAccrued) * 100) / 100;
    if (Math.abs(delta) < 0.01) {
      return res.json({ success: true, posted: false, taxDue: tax.taxDue, alreadyAccrued, note: 'Already up to date - nothing to post.' });
    }

    const priorCount = await JournalEntry.countDocuments({ reference: { $regex: `^${refBase}` } });
    const reference = priorCount ? `${refBase}-ADJ${priorCount}` : refBase;
    const amt = Math.abs(delta);
    const lines = delta > 0
      ? [{ accountCode: '745000', accountName: 'Percentage Tax Expense', debit: amt, credit: 0 },
         { accountCode: '230400', accountName: 'Percentage Tax Payable', debit: 0, credit: amt }]
      : [{ accountCode: '230400', accountName: 'Percentage Tax Payable', debit: amt, credit: 0 },
         { accountCode: '745000', accountName: 'Percentage Tax Expense', debit: 0, credit: amt }];
    const entry = await JournalEntry.create({
      date: endDate, reference,
      description: `${delta > 0 ? 'Percentage tax accrued' : 'Percentage tax accrual reduced'} for ${m[1]}-${m[2]} (3% of ₱${tax.netCollected.toLocaleString('en-PH', { minimumFractionDigits: 2 })} gross receipts)`,
      lines, totalDebit: amt, totalCredit: amt,
      postedBy: req.user?.name || '',
    });
    await logAudit(req, { action: 'accrue', entity: 'PercentageTax', entityId: reference, after: { month: `${m[1]}-${m[2]}`, taxDue: tax.taxDue, alreadyAccrued, posted: delta } });
    emitToMgr?.('erpUpdated');
    res.json({ success: true, posted: true, reference, amount: delta, taxDue: tax.taxDue, alreadyAccrued, entry });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
}));

app.get('/api/reports/percentage-tax', verifyToken, ...canViewReports, requirePermission('screen.reports.percentagetax'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) {
      return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    }
    const startDate = dayStart(start);
    const endDate = dayEnd(end);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      return res.status(400).json({ success: false, error: 'Invalid date range.' });
    }

    // A VAT-registered business owes 12% VAT and is NOT liable for the 3%
    // percentage tax (NIRC §116) - the two are mutually exclusive. Returning a
    // figure here while VAT is on would invite someone to pay a tax they do not
    // owe, so the report reports its own inapplicability instead - unless the
    // range still holds non-VAT sales (the days before VAT registration),
    // which do owe it.
    const { a, tax } = await percentageTaxBetween(req, startDate, endDate);
    const vatRow = await Settings.findOne({ key: 'vatEnabled' }).lean();
    if ((vatRow?.value === true || vatRow?.value === 'true') && !a.orders) {
      return res.json({
        success: true,
        notApplicable: true,
        reason: 'This business is VAT-registered. VAT-registered taxpayers are not liable for the 3% percentage tax under NIRC §116.',
        period: { start: startDate, end: endDate },
        orders: 0, grossSales: 0, discounts: 0, netCollected: 0,
        rate: PERCENTAGE_TAX_RATE, taxDue: 0, lines: [],
      });
    }

    res.json({
      success: true,
      period: { start: startDate, end: endDate },
      orders: a.orders,
      ...tax,
      // Explicit, auditable breakdown - the discount subtraction is a visible line.
      lines: [
        { label: 'Gross sales (before discounts)', amount: tax.grossSales },
        { label: 'Less: sales discounts',          amount: -tax.discounts },
        { label: 'Net collected (gross receipts)',  amount: tax.netCollected },
        { label: `Percentage tax due (${(PERCENTAGE_TAX_RATE * 100).toFixed(0)}%)`, amount: tax.taxDue },
      ],
    });
  } catch (err) {
    log.error({ err }, 'Percentage-tax report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});
// ============================================================
// VAT RETURN - what was collected, what is creditable, what is owed.
//
// Read straight from the ledger rather than recomputed from orders: the
// accounts ARE the return. Output VAT (230300) is what customers paid on our
// sales; input VAT (170300) is VAT charged by VAT-registered suppliers, which
// is creditable against it. The difference is what goes to the BIR.
//
// A non-VAT business gets an explicit "not applicable" instead of a page of
// zeroes it might mistake for a filing obligation - the mirror of what the
// percentage-tax report does for a VAT-registered one.
// ============================================================
app.get('/api/reports/vat', verifyToken, ...canViewReports, requirePermission('screen.reports.vatreturn'), async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) {
      return res.status(400).json({ success: false, error: 'A start and end date are both required.' });
    }
    const startDate = dayStart(start);
    const endDate = dayEnd(end);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      return res.status(400).json({ success: false, error: 'Invalid date range.' });
    }

    const vatRow = await Settings.findOne({ key: 'vatEnabled' }).lean();
    const vatOn = vatRow?.value === true || vatRow?.value === 'true';
    if (!vatOn) {
      return res.json({
        success: true,
        notApplicable: true,
        reason: 'This business is not VAT-registered. It files the 3% percentage tax under NIRC §116 instead - see the Percentage Tax report.',
        period: { start: startDate, end: endDate },
        outputVat: 0, inputVat: 0, netPayable: 0, vatableSales: 0, vatExemptSales: 0, lines: [],
      });
    }

    const movement = async (code) => {
      const [row] = await JournalEntry.aggregate([
        { $match: { date: { $gte: startDate, $lte: endDate } } },
        { $unwind: '$lines' },
        { $match: { 'lines.accountCode': code } },
        { $group: {
          _id: null,
          debit: { $sum: { $ifNull: ['$lines.debit', 0] } },
          credit: { $sum: { $ifNull: ['$lines.credit', 0] } },
        } },
      ]);
      return { debit: +(row?.debit || 0).toFixed(2), credit: +(row?.credit || 0).toFixed(2) };
    };

    // Output VAT sits on the credit side (collected), less any debits from
    // refunds and voids. Input VAT is the mirror image.
    const out = await movement('230300');
    const inp = await movement('170300');
    const outputVat = +(out.credit - out.debit).toFixed(2);
    const inputVat = +(inp.debit - inp.credit).toFixed(2);
    const netPayable = +(outputVat - inputVat).toFixed(2);

    // Sales split, from the orders themselves: the return asks for VATable and
    // VAT-exempt (SC/PWD) sales, which the ledger's revenue total does not
    // separate.
    const [sales] = await Order.aggregate([
      { $match: { businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true }, ...saleWhen(startDate, endDate) } },
      { $group: {
        _id: null,
        vatableSales: { $sum: { $ifNull: ['$vatableSales', 0] } },
        vatExemptSales: { $sum: { $ifNull: ['$vatExemptSales', 0] } },
        orders: { $sum: 1 },
      } },
    ]);

    res.json({
      success: true,
      period: { start: startDate, end: endDate },
      orders: sales?.orders || 0,
      vatableSales: +(sales?.vatableSales || 0).toFixed(2),
      vatExemptSales: +(sales?.vatExemptSales || 0).toFixed(2),
      outputVat, inputVat, netPayable,
      lines: [
        { label: 'VATable sales (net of VAT)', amount: +(sales?.vatableSales || 0).toFixed(2) },
        { label: 'VAT-exempt sales (SC/PWD)', amount: +(sales?.vatExemptSales || 0).toFixed(2) },
        { label: 'Output VAT collected on sales', amount: outputVat },
        { label: 'Less: input VAT on purchases', amount: -inputVat },
        { label: netPayable >= 0 ? 'VAT payable to the BIR' : 'Excess input VAT carried forward', amount: netPayable },
      ],
    });
  } catch (err) {
    log.error({ err }, 'VAT report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// BOOKS HEALTH - do the documents and the ledger still agree?
//
// Every screen in the app is a subledger: open invoices, unpaid bills, stock on
// the shelf, deposits held, petty cash. Each has a control account in the
// general ledger that is supposed to equal it. An entry posted to the right
// account in the wrong amount - or a document changed without its entry -
// breaks that equality silently, and the first symptom is usually an
// accountant's question months later.
//
// This runs the checks an accountant would run, in one pass, and names the
// difference. Every line is derived: nothing here writes, and a red line points
// at the subledger to reconcile rather than inviting a plug entry.
// ============================================================
app.get('/api/reports/books-health', verifyToken, ...canViewReports, async (req, res) => {
  try {
    const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
    const r2 = (n) => roundMoney(n);

    // Ledger balances, in each account's natural direction, so a positive
    // number always means "what the account is supposed to hold".
    const glRows = await JournalEntry.aggregate([
      { $unwind: '$lines' },
      { $group: {
        _id: '$lines.accountCode',
        debit: { $sum: { $ifNull: ['$lines.debit', 0] } },
        credit: { $sum: { $ifNull: ['$lines.credit', 0] } },
      } },
    ]);
    const gl = new Map(glRows.map(r => {
      const natural = normalBalanceForCode(r._id) === 'Debit' ? r.debit - r.credit : r.credit - r.debit;
      return [String(r._id), r2(natural)];
    }));
    const glOf = (...codes) => r2(codes.reduce((s, c) => s + (gl.get(c) || 0), 0));

    const [orders, bills, inventory, clients, suppliers, advances, funds] = await Promise.all([
      Order.find({ ...scope, status: { $nin: ['Cancelled', 'Voided', 'Parked'] } },
        { total: 1, arPaidAmount: 1, refundedAmount: 1, arSettled: 1, paidAtSale: 1, paymentMethod: 1, isComplimentary: 1, status: 1, isParked: 1, depositRemaining: 1, depositAccount: 1, arPayments: 1, arAccount: 1 }).lean(),
      Bill.find({ ...scope, status: { $ne: 'Paid' } }, { amount: 1, paidAmount: 1, status: 1, source: 1 }).lean(),
      Inventory.find(scope, { stockQty: 1, unitCost: 1 }).lean(),
      ClientAccount.find(tenantScope(req), { creditBalance: 1 }).lean(),
      Supplier.find(tenantScope(req), { creditBalance: 1 }).lean(),
      Advance.find({ ...scope, status: { $in: ['Open', 'Partially Liquidated'] } }, { type: 1, amount: 1, liquidatedAmount: 1 }).lean(),
      RevolvingFund.find({ ...scope, isActive: true }, { currentBalance: 1 }).lean(),
    ]);

    // A/R: what completed, unsettled, non-cash sales still owe.
    const arDocs = r2(orders
      .filter(o => isReceivableStatus(o.status) && o.paymentMethod !== 'Cash' && !o.isComplimentary && o.arSettled !== true && !o.paidAtSale && o.isParked !== true && o.arAccount !== '170400')
      // Netting the refund is what keeps this agreeing with the ledger: a
      // partial refund credits 120000 there, so a subledger still counting the
      // face value reports a divergence that does not exist.
      .reduce((s, o) => s + Math.max(0, (Number(o.total) || 0) - (Number(o.refundedAmount) || 0) - (Number(o.arPaidAmount) || 0)), 0));

    // A bill is in Accounts Payable once its debt is booked: a delivery's bill
    // (source PO) from the moment the goods are received - even while it waits
    // for the supplier's invoice, or is disputed - an opening payable always,
    // and a typed-in bill once approved. Counting only approved bills showed
    // every received-but-not-yet-invoiced delivery as a gap.
    const inAp = (b) => b.source === 'PO' || b.source === 'Opening' || ['Approved', 'Partially Paid'].includes(b.status);
    const apDocs = r2(bills.filter(inAp).reduce((s, b) => s + Math.max(0, (Number(b.amount) || 0) - (Number(b.paidAmount) || 0)), 0));
    const stockDocs = r2(inventory.reduce((s, i) => s + (Number(i.stockQty) || 0) * (Number(i.unitCost) || 0), 0));
    const clientCredit = r2(clients.reduce((s, c) => s + (Number(c.creditBalance) || 0), 0));
    const supplierCredit = r2(suppliers.reduce((s, x) => s + (Number(x.creditBalance) || 0), 0));
    const advanceLeft = (type) => r2(advances.filter(a => a.type === type)
      .reduce((s, a) => s + ((Number(a.amount) || 0) - (Number(a.liquidatedAmount) || 0)), 0));
    const fundDocs = r2(funds.reduce((s, f) => s + (Number(f.currentBalance) || 0), 0));

    // Deposits: prepaid-but-undelivered value on orders, plus customer advances
    // recorded on the Advances screen. Legacy orders sit in 260000.
    const orderDeposits = orders.filter(o => (o.depositRemaining || 0) > 0);
    const depositsNew = r2(orderDeposits.filter(o => (o.depositAccount || '260200') === '260200').reduce((s, o) => s + o.depositRemaining, 0) + advanceLeft('customer'));
    const depositsLegacy = r2(orderDeposits.filter(o => o.depositAccount === '260000').reduce((s, o) => s + o.depositRemaining, 0));

    // Checks received and not yet cleared or bounced.
    const checksOnHand = r2(orders.reduce((s, o) => s + (o.arPayments || [])
      .filter(p => ['On Hand', 'Deposited'].includes(p.checkStatus))
      .reduce((t, p) => t + (Number(p.amount) || 0), 0), 0));

    const check = (key, label, documents, ledger, fix) => {
      const difference = r2(documents - ledger);
      return { key, label, documents: r2(documents), ledger: r2(ledger), difference, ok: Math.abs(difference) < 0.01, fix };
    };

    const checks = [
      check('ar', 'Receivables', arDocs, glOf('120000'), 'Open invoices in the A/R Report should add up to Accounts Receivable.'),
      check('ap', 'Payables', apDocs, glOf('220000'), 'Unpaid bills in the books (received deliveries, opening payables, approved bills) should add up to Accounts Payable.'),
      check('inventory', 'Inventory', stockDocs, glOf('130000'), 'Stock on hand × unit cost should equal the Inventory account. Balance Sheet → Reconcile Inventory posts the difference.'),
      check('deposits', 'Customer deposits', depositsNew, glOf('260200'), 'Deposits held on orders and on the Advances screen should equal Customer Advances / Deposits.'),
      ...(depositsLegacy > 0 || Math.abs(glOf('260000')) > 0.01
        ? [check('depositsLegacy', 'Customer deposits (pre-change)', depositsLegacy, glOf('260000'), 'Deposits started before deposits moved to 260200. Clears itself as those orders finish.')]
        : []),
      check('clientCredit', 'Client credit balances', clientCredit, glOf('260100'), 'Credit balances on client accounts should equal Client Credit Balance.'),
      check('supplierCredit', 'Supplier credit balances', supplierCredit, glOf('160100'), 'Credit balances on suppliers should equal Supplier Credit Balance.'),
      check('employeeAdvances', 'Employee advances', advanceLeft('employee'), glOf('170100'), 'Open employee advances should equal Advances to Employees.'),
      check('supplierAdvances', 'Supplier advances', advanceLeft('supplier'), glOf('170200'), 'Open supplier advances and prepaid POs should equal Advances to Suppliers.'),
      check('revolvingFunds', 'Petty cash / revolving funds', fundDocs, glOf('114000'), 'Fund balances should equal Petty Cash / Revolving Fund.'),
      check('checks', 'Checks on hand', checksOnHand, glOf('115000'), 'Checks received and not yet cleared should equal Checks on Hand.'),
    ];

    // Stock card vs stock on hand. The stock card is the movement ledger behind
    // every balance (append-only, see StockCardSchema): each item's balance
    // should equal the sum of its movements. A difference means stock moved
    // without a movement being written - the kind of drift no money check
    // sees, because the value can still tie.
    const cardTotals = await StockCard.aggregate([
      { $group: { _id: '$inventoryId', total: { $sum: { $ifNull: ['$qtyChange', 0] } } } },
    ]);
    const cardOf = new Map(cardTotals.map(c => [String(c._id), c.total]));
    const stockItems = await Inventory.find(scope, { itemName: 1, stockQty: 1, unit: 1 }).lean();
    const drifting = stockItems
      .map(i => ({ itemName: i.itemName, unit: i.unit || '', onHand: +(Number(i.stockQty) || 0).toFixed(4), cardTotal: +(Number(cardOf.get(String(i._id))) || 0).toFixed(4) }))
      .map(i => ({ ...i, difference: +(i.onHand - i.cardTotal).toFixed(4) }))
      .filter(i => Math.abs(i.difference) > 0.001);
    checks.push({
      key: 'stockCard', label: 'Stock card vs stock on hand', count: true,
      documents: stockItems.length, ledger: stockItems.length - drifting.length,
      difference: drifting.length, ok: drifting.length === 0,
      detail: drifting.slice(0, 50),
      fix: 'Each item stock balance should equal the sum of its stock card. Count the items listed and post the difference as a stock count.',
    });

    // The accounting equation, from the ledger alone.
    let assets = 0, liabilities = 0, equity = 0, income = 0, expenses = 0;
    for (const [code, amount] of gl) {
      const head = String(code)[0];
      if (head === '1') assets += amount;
      else if (head === '2') liabilities += amount;
      else if (head === '3') equity += amount;
      else if (head === '4' || head === '8') income += amount;
      else expenses += amount;
    }
    const earnings = r2(income - expenses);
    const equation = {
      key: 'equation', label: 'Assets = Liabilities + Equity',
      documents: r2(assets), ledger: r2(liabilities + equity + earnings),
      difference: r2(assets - (liabilities + equity + earnings)),
      ok: Math.abs(r2(assets - (liabilities + equity + earnings))) < 0.01,
      fix: 'Every entry balances individually, so a difference here means an account is classified under the wrong head.',
    };

    res.json({
      success: true,
      checkedAt: new Date(),
      checks: [...checks, equation],
      failing: [...checks, equation].filter(c => !c.ok).length,
      vat: { outputVat: glOf('230300'), inputVat: glOf('170300'), netPayable: r2(glOf('230300') - glOf('170300')) },
    });
  } catch (err) {
    log.error({ err }, 'Books health report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// A/R REPORT - every open receivable as of a date, aged, with what has
// already been collected against it.
//
// Distinct from /api/finance/ar-ageing (a live per-client summary for the
// ledger tab): this is the printable invoice-level schedule an owner or an
// auditor asks for - one line per invoice, face value, collected to date,
// balance, age bucket - plus per-client and per-bucket subtotals.
//
// `asOf` (default today) ages the invoices and, importantly, excludes
// collections deposited AFTER that date, so re-running last month's report
// still reproduces last month's numbers instead of silently restating them.
// ============================================================
app.get('/api/reports/ar-aging', verifyToken, ...canViewReports, requirePermission('screen.reports.arreport'), async (req, res) => {
  try {
    const asOf = req.query.asOf ? dayEnd(req.query.asOf) : new Date();
    if (Number.isNaN(asOf.getTime())) return res.status(400).json({ success: false, error: 'Invalid asOf date.' });

    // Anything completed on or before asOf that was ever a receivable. Orders
    // fully settled by asOf are dropped further down - they can't be dropped
    // here, because an invoice settled LAST week was still outstanding as of a
    // report date two weeks ago.
    const rows = await Order.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      status: { $in: RECEIVABLE_STATUSES },
      paymentMethod: AR_PAYMENT_METHOD_FILTER,
      isComplimentary: { $ne: true }, paidAtSale: { $ne: true },
      createdAt: { $lte: asOf },
    }, {
      orderNumber: 1, customerName: 1, total: 1, paymentMethod: 1, createdAt: 1,
      arDueDate: 1, arTermsDays: 1, arPaidAmount: 1, arPayments: 1,
      clientAccountId: 1, clientId: 1,
    }).sort({ createdAt: 1 }).lean();

    const clients = await ClientAccount.find({}, { name: 1, clientCode: 1, creditLimit: 1 }).lean();
    const { keyOf } = resolveClientKey(clients);
    const codeByName = new Map(clients.map(c => [c.name, c.clientCode || '']));

    const invoices = [];
    for (const o of rows) {
      // Only collections DEPOSITED on or before asOf count toward the
      // as-of balance - that is what makes the report reproducible.
      const paidAsOf = (o.arPayments || [])
        .filter(p => new Date(p.depositDate || p.collectionDate || p.createdAt) <= asOf)
        .reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const face = Number(o.total) || 0;
      const balance = Math.round((face - paidAsOf) * 100) / 100;
      if (balance <= 0.01) continue;                       // settled as of the report date

      const ageDays = Math.floor((asOf - new Date(o.createdAt)) / 86400000);
      invoices.push({
        _id: o._id,
        orderNumber: o.orderNumber,
        client: keyOf(o),
        clientCode: codeByName.get(keyOf(o)) || '',
        paymentMethod: o.paymentMethod,
        invoiceDate: o.createdAt,
        dueDate: o.arDueDate || null,
        termsDays: o.arTermsDays ?? null,
        faceTotal: Math.round(face * 100) / 100,
        paid: Math.round(paidAsOf * 100) / 100,
        balance,
        ageDays,
        bucket: bucketFor(ageDays),
        overdue: o.arDueDate ? new Date(o.arDueDate) < asOf : false,
        lastCollection: (o.arPayments || []).length
          ? (o.arPayments || []).reduce((a, b) =>
              new Date(a.collectionDate || a.createdAt) > new Date(b.collectionDate || b.createdAt) ? a : b).collectionDate || null
          : null,
      });
    }

    const blank = () => ({ current: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0, count: 0 });
    const totals = blank();
    const byClientMap = new Map();
    for (const inv of invoices) {
      totals[inv.bucket] += inv.balance; totals.total += inv.balance; totals.count += 1;
      if (!byClientMap.has(inv.client)) byClientMap.set(inv.client, { client: inv.client, clientCode: inv.clientCode, ...blank() });
      const c = byClientMap.get(inv.client);
      c[inv.bucket] += inv.balance; c.total += inv.balance; c.count += 1;
    }
    const round = (o) => { for (const k of ['current', 'd31_60', 'd61_90', 'd90_plus', 'total']) o[k] = Math.round(o[k] * 100) / 100; return o; };

    res.json({
      success: true,
      asOf,
      invoices: invoices.sort((a, b) => b.ageDays - a.ageDays),
      byClient: [...byClientMap.values()].map(round).sort((a, b) => b.total - a.total),
      totals: round(totals),
      overdueTotal: Math.round(invoices.filter(i => i.overdue).reduce((s, i) => s + i.balance, 0) * 100) / 100,
    });
  } catch (err) {
    log.error({ err }, 'A/R report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// COLLECTION REPORT - money actually collected against A/R in a date range.
//
// The A/R report answers "what is still owed"; this answers "what came in".
// Every collection posted through settle-ar is one line, and the range can be
// read on either date, because the two answer different questions:
//   basis=collection (default) - what the collectors brought in that week
//   basis=deposit              - what actually hit the bank that week, which
//                                is the figure that ties to a bank statement
// Undeposited collections (collected in range, deposited after it, or not yet)
// are called out separately - that gap is exactly where cash goes missing.
// ============================================================
app.get('/api/reports/collections', verifyToken, ...canViewReports, requirePermission('screen.reports.collections'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const basis = req.query.basis === 'deposit' ? 'deposit' : 'collection';
    const from = start ? dayStart(start) : dayStart(new Date(Date.now() - 30 * 86400000));
    const to = end ? dayEnd(end) : dayEnd(new Date());
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()))
      return res.status(400).json({ success: false, error: 'Invalid date range.' });
    if (from > to) return res.status(400).json({ success: false, error: 'Start date must be on or before the end date.' });

    // Any order carrying at least one collection - the date filter is applied
    // per payment below, since one invoice can be collected across months.
    const orders = await Order.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      'arPayments.0': { $exists: true },
    }, {
      billingNumber: 1, orderNumber: 1, customerName: 1, total: 1, paymentMethod: 1, createdAt: 1,
      arPaidAmount: 1, arPayments: 1, arSettled: 1, clientAccountId: 1, clientId: 1,
    }).lean();

    const clients = await ClientAccount.find({}, { name: 1, clientCode: 1 }).lean();
    const { keyOf } = resolveClientKey(clients);

    const rows = [];
    let undepositedTotal = 0;
    for (const o of orders) {
      for (const p of (o.arPayments || [])) {
        const collectedOn = p.collectionDate ? new Date(p.collectionDate) : new Date(p.createdAt);
        const depositedOn = p.depositDate ? new Date(p.depositDate) : null;
        const basisDate = basis === 'deposit' ? depositedOn : collectedOn;
        if (!basisDate || basisDate < from || basisDate > to) continue;
        const amt = Math.round((Number(p.amount) || 0) * 100) / 100;
        // "In transit": collected inside the window but not yet banked, or
        // banked only after the window closed.
        const inTransit = !depositedOn || depositedOn > to;
        if (basis === 'collection' && inTransit) undepositedTotal += amt;
        rows.push({
          orderId: o._id,
          paymentId: p._id,
          orderNumber: o.orderNumber, billingNumber: o.billingNumber || '',
          client: keyOf(o),
          invoiceTotal: Math.round((Number(o.total) || 0) * 100) / 100,
          amount: amt,
          collectionDate: collectedOn,
          depositDate: depositedOn,
          // Days the money sat with the collector before it was banked.
          floatDays: depositedOn ? Math.max(0, Math.floor((dayStart(depositedOn) - dayStart(collectedOn)) / 86400000)) : null,
          depositedTo: p.paymentMethod || '',
          referenceNumber: p.referenceNumber || '',
          note: p.note || '',
          collectedBy: p.collectedBy || '',
          recordedBy: p.recordedBy || '',
          journalRef: p.journalRef || '',
          settledInvoice: !!o.arSettled,
        });
      }
    }

    const sum = (list) => Math.round(list.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const groupBy = (key, label) => {
      const m = new Map();
      for (const r of rows) {
        const k = r[key] || '(none)';
        if (!m.has(k)) m.set(k, { [label]: k, amount: 0, count: 0 });
        const g = m.get(k); g.amount += r.amount; g.count += 1;
      }
      return [...m.values()].map(g => ({ ...g, amount: Math.round(g.amount * 100) / 100 })).sort((a, b) => b.amount - a.amount);
    };

    // Daily series on whichever date basis was asked for - the shape the UI
    // charts and the one that ties to a bank statement when basis=deposit.
    const dailyMap = new Map();
    for (const r of rows) {
      const d = (basis === 'deposit' ? r.depositDate : r.collectionDate);
      const k = businessDateStr(d);
      dailyMap.set(k, Math.round(((dailyMap.get(k) || 0) + r.amount) * 100) / 100);
    }

    res.json({
      success: true,
      period: { start: from, end: to, basis },
      collections: rows.sort((a, b) => new Date(b[basis === 'deposit' ? 'depositDate' : 'collectionDate']) - new Date(a[basis === 'deposit' ? 'depositDate' : 'collectionDate'])),
      totalCollected: sum(rows),
      count: rows.length,
      // Only meaningful on the collection basis - on a deposit basis every row
      // is by definition already banked.
      undepositedTotal: Math.round(undepositedTotal * 100) / 100,
      byClient: groupBy('client', 'client'),
      byMethod: groupBy('depositedTo', 'method'),
      byCollector: groupBy('collectedBy', 'collector'),
      daily: [...dailyMap.entries()].map(([date, amount]) => ({ date, amount })).sort((a, b) => a.date.localeCompare(b.date)),
    });
  } catch (err) {
    log.error({ err }, 'Collection report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// PRICE CHANGE LOG - every price and cost change across the whole catalogue,
// in one place.
//
// The per-product history (GET /api/products/:id/price-history) answers "what
// has this item cost over time". This answers the other question an owner
// actually asks: "what did anyone change last month, and who signed it off" -
// without opening products one at a time. Reads the same AuditLog trail, so a
// change made directly and one that went through the approval queue both
// appear, distinguishable by `viaApproval`.
// ============================================================
app.get('/api/reports/price-changes', verifyToken, ...canViewReports, requirePermission('screen.reports.pricelog'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const filter = {
      action: { $in: ['PRODUCT_PRICE_CHANGED', 'PRODUCT_RECIPE_COST_CHANGED'] },
    };
    if (start || end) {
      filter.timestamp = {};
      if (start) filter.timestamp.$gte = dayStart(start);
      if (end) filter.timestamp.$lte = dayEnd(end);
    }
    if (req.query.changedBy) filter.userId = String(req.query.changedBy).trim();

    const rows = await AuditLog.find(filter).sort({ timestamp: -1 }).limit(1000).lean();

    // Resolve each row back to a live product so the log can link through and
    // show the current price next to what it was changed to. targetReference is
    // a productCode when the product has one, else the raw _id - both are
    // looked up, the same way the per-product history does it.
    const refs = [...new Set(rows.map(r => r.targetReference).filter(Boolean))];
    const ids = refs.filter(r => mongoose.Types.ObjectId.isValid(r));
    const products = await Product.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      $or: [{ productCode: { $in: refs } }, ...(ids.length ? [{ _id: { $in: ids } }] : [])],
    }, { name: 1, productCode: 1, basePrice: 1, costOverride: 1 }).lean();

    const byRef = new Map();
    for (const p of products) {
      if (p.productCode) byRef.set(p.productCode, p);
      byRef.set(String(p._id), p);
    }

    const changes = rows.map(r => {
      const isPrice = r.action === 'PRODUCT_PRICE_CHANGED';
      const product = byRef.get(r.targetReference) || null;
      const oldValue = isPrice ? r.details?.oldPrice : r.details?.oldCost;
      const newValue = isPrice ? r.details?.newPrice : r.details?.newCost;
      const from = Number(oldValue) || 0;
      const to = Number(newValue) || 0;
      return {
        date: r.timestamp,
        type: isPrice ? 'price' : 'cost',
        productId: product ? String(product._id) : null,
        productName: r.details?.name || product?.name || r.targetReference,
        productCode: product?.productCode || '',
        oldValue, newValue,
        delta: Math.round((to - from) * 100) / 100,
        // Percent move is what makes an outlier jump off the page; guarded so a
        // change from zero doesn't render as Infinity.
        percent: from > 0 ? Math.round(((to - from) / from) * 1000) / 10 : null,
        reason: r.details?.reason || '',
        changedBy: r.userId || '',
        viaApproval: !!r.details?.viaApproval,
        requestedBy: r.details?.requestedBy || '',
        approvedBy: r.details?.approvedBy || '',
        currentValue: product ? (isPrice ? product.basePrice : product.costOverride) : null,
      };
    });

    // Still-open requests, so the log shows what is about to change as well as
    // what already has.
    const pending = await ChangeRequest.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      entity: 'Product', status: 'Pending',
    }).sort({ createdAt: -1 }).limit(200).lean();

    const increases = changes.filter(c => c.type === 'price' && c.delta > 0);
    const decreases = changes.filter(c => c.type === 'price' && c.delta < 0);

    res.json({
      success: true,
      period: { start: start || null, end: end || null },
      changes,
      pending: pending.map(r => ({
        _id: r._id, date: r.createdAt, productName: r.entityName,
        changes: r.changes, reason: r.reason, requestedBy: r.requestedBy,
      })),
      summary: {
        total: changes.length,
        priceChanges: changes.filter(c => c.type === 'price').length,
        costChanges: changes.filter(c => c.type === 'cost').length,
        increases: increases.length,
        decreases: decreases.length,
        // The biggest single move in the window - the one worth a second look.
        largestIncrease: increases.length ? increases.reduce((a, b) => (b.percent ?? 0) > (a.percent ?? 0) ? b : a) : null,
        largestDecrease: decreases.length ? decreases.reduce((a, b) => (b.percent ?? 0) < (a.percent ?? 0) ? b : a) : null,
        pendingCount: pending.length,
        // How many changes went through review rather than straight in.
        viaApproval: changes.filter(c => c.viaApproval).length,
      },
    });
  } catch (err) {
    log.error({ err }, 'Price change log failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// A/P REPORT - every unpaid bill as of a date, aged, per supplier.
//
// The mirror of /api/reports/ar-aging: that one answers "who owes me and how
// old is it", this answers "who do I owe and when is it due". The two are
// deliberately aged on DIFFERENT dates, because the questions differ:
//
//   A/R ages on invoice date - how long a debt has been outstanding is what
//        tells you whether you will ever collect it.
//   A/P ages on DUE date     - nobody cares how long ago a bill was raised;
//        what matters is how far past its payment date it is, because that is
//        what damages a supplier relationship or triggers a penalty.
//
// A bill with no due date has nothing to be late against, so it is reported
// as "undated" rather than silently bucketed as current (which would understate
// what is overdue) or as 90+ (which would invent a crisis).
//
// `asOf` re-runs a past position: bills raised after that date are excluded,
// and bills paid after it are counted as still open, so last month's report
// still reproduces last month's numbers.
// ============================================================
app.get('/api/reports/ap-aging', verifyToken, ...canViewReports, requirePermission('screen.reports.apreport'), async (req, res) => {
  try {
    const asOf = req.query.asOf ? dayEnd(req.query.asOf) : new Date();
    if (Number.isNaN(asOf.getTime())) return res.status(400).json({ success: false, error: 'Invalid asOf date.' });

    // Approved and Pending bills are both real obligations - an unapproved bill
    // is money the supplier is already owed, it just hasn't been authorised for
    // payment yet. Rejected bills are not debts. Paid ones are filtered by date
    // below rather than by status, so an as-of report sees them as still open.
    const bills = await Bill.find({
      businessType: BUSINESS_TYPE, ...tenantScope(req),
      status: { $in: ['Pending', 'Approved', 'Paid'] },
      createdAt: { $lte: asOf },
    }, {
      billNumber: 1, supplierId: 1, supplierName: 1, source: 1, poNumber: 1,
      description: 1, amount: 1, status: 1, dueDate: 1, scheduledPaymentDate: 1,
      createdAt: 1, paidAt: 1, approvedAt: 1,
    }).sort({ dueDate: 1 }).lean();

    const open = [];
    for (const b of bills) {
      // Paid ON OR BEFORE the report date is settled as of then; paid after it
      // was still outstanding at the time.
      if (b.status === 'Paid' && b.paidAt && new Date(b.paidAt) <= asOf) continue;

      const amount = Math.round((Number(b.amount) || 0) * 100) / 100;
      if (amount <= 0.01) continue;

      const due = b.dueDate ? new Date(b.dueDate) : null;
      // Days PAST DUE - negative means it isn't due yet.
      const daysPastDue = due ? Math.floor((asOf - due) / 86400000) : null;
      const bucket = due === null ? 'undated' : bucketFor(Math.max(0, daysPastDue));

      open.push({
        _id: b._id,
        billNumber: b.billNumber,
        supplierId: b.supplierId ? String(b.supplierId) : null,
        supplier: b.supplierName || 'Unattributed',
        source: b.source,
        poNumber: b.poNumber || '',
        description: b.description || '',
        amount,
        status: b.status,
        billDate: b.createdAt,
        dueDate: due,
        scheduledPaymentDate: b.scheduledPaymentDate || null,
        daysPastDue,
        overdue: daysPastDue !== null && daysPastDue > 0,
        bucket,
        // Waiting on someone before it can even be scheduled - a Pending bill
        // that is already overdue is an approval problem, not a cash one.
        awaitingApproval: b.status === 'Pending',
      });
    }

    const blank = () => ({ current: 0, d31_60: 0, d61_90: 0, d90_plus: 0, undated: 0, total: 0, count: 0 });
    const totals = blank();
    const bySupplierMap = new Map();
    for (const b of open) {
      totals[b.bucket] += b.amount; totals.total += b.amount; totals.count += 1;
      const key = b.supplier;
      if (!bySupplierMap.has(key)) bySupplierMap.set(key, { supplier: key, supplierId: b.supplierId, ...blank() });
      const g = bySupplierMap.get(key);
      g[b.bucket] += b.amount; g.total += b.amount; g.count += 1;
    }
    const round = (o) => {
      for (const k of ['current', 'd31_60', 'd61_90', 'd90_plus', 'undated', 'total']) o[k] = Math.round(o[k] * 100) / 100;
      return o;
    };

    const sum = (list) => Math.round(list.reduce((s, b) => s + b.amount, 0) * 100) / 100;
    // What falls due in the next week - the number that drives "do we have the
    // cash", which an aged bucket alone never answers.
    const weekAhead = new Date(asOf.getTime() + 7 * 86400000);
    const dueSoon = open.filter(b => b.dueDate && !b.overdue && new Date(b.dueDate) <= weekAhead);

    res.json({
      success: true,
      asOf,
      bills: open.sort((a, b) => {
        // Most overdue first; undated bills sink to the bottom.
        if (a.daysPastDue === null) return 1;
        if (b.daysPastDue === null) return -1;
        return b.daysPastDue - a.daysPastDue;
      }),
      bySupplier: [...bySupplierMap.values()].map(round).sort((a, b) => b.total - a.total),
      totals: round(totals),
      overdueTotal: sum(open.filter(b => b.overdue)),
      overdueCount: open.filter(b => b.overdue).length,
      dueSoonTotal: sum(dueSoon),
      dueSoonCount: dueSoon.length,
      awaitingApprovalTotal: sum(open.filter(b => b.awaitingApproval)),
      awaitingApprovalCount: open.filter(b => b.awaitingApproval).length,
    });
  } catch (err) {
    log.error({ err }, 'A/P report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// ============================================================
// PAYMENTS REPORT - money actually paid OUT to suppliers in a date range.
//
// The exact counterpart of the collection report: that one is what came in,
// this is what went out. Reads the A/P journal debits rather than Bill rows,
// so a direct supplier payment that never had a bill raised against it still
// appears - otherwise the report would quietly understate what left the bank.
// ============================================================
app.get('/api/reports/supplier-payments', verifyToken, ...canViewReports, requirePermission('screen.reports.supplierpay'), async (req, res) => {
  try {
    const { start, end } = req.query;
    const from = start ? dayStart(start) : dayStart(new Date(Date.now() - 30 * 86400000));
    const to = end ? dayEnd(end) : dayEnd(new Date());
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()))
      return res.status(400).json({ success: false, error: 'Invalid date range.' });
    if (from > to) return res.status(400).json({ success: false, error: 'Start date must be on or before the end date.' });

    // A DEBIT to 220000 is A/P going down - i.e. a supplier being paid.
    const rows = await JournalEntry.aggregate([
      { $match: { date: { $gte: from, $lte: to } } },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': '220000', 'lines.debit': { $gt: 0 } } },
      { $group: {
        _id: '$_id',
        date:         { $first: '$date' },
        reference:    { $first: '$reference' },
        description:  { $first: '$description' },
        supplierName: { $first: '$supplierName' },
        supplierId:   { $first: '$supplierId' },
        lines:        { $first: '$lines' },
        amount:       { $sum: '$lines.debit' },
      }},
      { $sort: { date: -1 } },
      { $limit: 1000 },
    ]);

    // Which account the money actually left. The A/P line is the debit; the
    // credit side of the same entry is the cash/bank account that funded it.
    const entryIds = rows.map(r => r._id);
    const fullEntries = await JournalEntry.find({ _id: { $in: entryIds } }, { lines: 1 }).lean();
    const paidFromById = new Map(fullEntries.map(e => {
      const credit = (e.lines || []).find(l => (l.credit || 0) > 0);
      return [String(e._id), credit ? { code: credit.accountCode, name: credit.accountName } : null];
    }));

    const payments = rows.map(r => ({
      date: r.date,
      reference: r.reference || '',
      description: r.description || '',
      supplier: r.supplierName || 'Unattributed',
      supplierId: r.supplierId ? String(r.supplierId) : null,
      amount: Math.round((Number(r.amount) || 0) * 100) / 100,
      paidFrom: paidFromById.get(String(r._id))?.name || '',
      paidFromCode: paidFromById.get(String(r._id))?.code || '',
    }));

    const groupBy = (key, label) => {
      const m = new Map();
      for (const p of payments) {
        const k = p[key] || '(none)';
        if (!m.has(k)) m.set(k, { [label]: k, amount: 0, count: 0 });
        const g = m.get(k); g.amount += p.amount; g.count += 1;
      }
      return [...m.values()].map(g => ({ ...g, amount: Math.round(g.amount * 100) / 100 })).sort((a, b) => b.amount - a.amount);
    };

    const dailyMap = new Map();
    for (const p of payments) {
      const k = businessDateStr(p.date);
      dailyMap.set(k, Math.round(((dailyMap.get(k) || 0) + p.amount) * 100) / 100);
    }

    res.json({
      success: true,
      period: { start: from, end: to },
      payments,
      totalPaid: Math.round(payments.reduce((s, p) => s + p.amount, 0) * 100) / 100,
      count: payments.length,
      bySupplier: groupBy('supplier', 'supplier'),
      byAccount: groupBy('paidFrom', 'account'),
      daily: [...dailyMap.entries()].map(([date, amount]) => ({ date, amount })).sort((a, b) => a.date.localeCompare(b.date)),
    });
  } catch (err) {
    log.error({ err }, 'Supplier payments report failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});
}

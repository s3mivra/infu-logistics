import 'dotenv/config';
import { requestContext, currentActor } from './lib/requestContext.js';
import { roundMoney, toCentavos } from './lib/money.js';
import { createAutoRestorer } from './lib/autoRestore.js';
import { uppercasePartyNames } from './lib/partyNames.js';
import { releaseCancelledOrderNumbers } from './lib/orderNumbers.js';
import { repairBackdatedSalesOnPayables } from './lib/saleAccounts.js';
import { markPaidAtSale } from './lib/backdatedReturn.js';
import { closeDayOrders, putAwayFinished, AUTO_CLOSE_NAME } from './lib/dayClose.js';
import { LEDGER_WRITE_OPS, inLedgerMaintenance, refuseLedgerRewrite, withLedgerMaintenance } from './lib/ledgerGuard.js';
import express from 'express';
import { businessDayStart, businessDateStr, businessClosingDateStr, setBusinessTimeZone, DEFAULT_BUSINESS_TZ } from './lib/businessTime.js';
import { deliveryFeeVat } from './lib/vatPosting.js';
import { seriesPrefix } from './lib/docSeries.js';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import * as Sentry from '@sentry/node';
import { z } from 'zod';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import compression from 'compression';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import crypto from 'crypto';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { assertBalanced, debitAccountFor, suggestedSettleAccount } from './lib/ledger.js';
import { createIdempotencyMiddleware } from './lib/idempotency.js';
import { ACCOUNTS, EXPENSE_CATEGORIES, CODE_MAP } from './lib/chartOfAccounts.js';
import { resolveUnit, displayToBase, effectiveDisplay, UNIT_TO_BASE, unitTypeOf, basePerPack } from './lib/units.js';
import { zTitle, zText, zMoneyLoose, zMoneyStrict, MONEY_MAX } from './lib/normalize.js';
import { addBatch, consumeBatches, consumeSpecificBatch, soonestExpiry, sortBatchesFEFO, batchesTotal } from './lib/expiry.js';
import { stripQueryOperators, forwardAsyncErrors, clientErrorStatus } from './lib/requestSafety.js';
import { withFloorActions, withSplitScreens, withOrderOverride } from './lib/authz.js';
import { requireStaff, evaluateStaffAccess, evaluateClientAccess, requirePermission, requireAnyPermission, requireUserAdmin, guardStaffEscalation, resolvePermissions, hasPermission, PERMISSIONS, PERMISSION_KEYS, ROLE_DEFAULT_PERMISSIONS } from './lib/authz.js';
import { computePercentageTax, PERCENTAGE_TAX_RATE } from './lib/tax.js';
import { computeOrderVat, extractVat, normaliseVatRate, DEFAULT_VAT_RATE } from './lib/vat.js';
import { validateDateRange } from './lib/reportRange.js';
import { initErrorLog, logSafeUrl } from './lib/errorLog.js';
import { claimJob, runExclusive, waitForRelease } from './lib/jobLock.js';
import { applyCaps, capsExisting, sameName, nameKeyOf } from './lib/caps.js';
const CAPS_TEXT_ON = process.env.CAPS_TEXT === 'on';   // names in capitals: off for now (see applyCaps below)
import { nameGuard, transactionGuard, findDuplicateBackdatedSale, findDuplicateBill, findDuplicateExpense, findDuplicateRestock } from './lib/dupes.js';
import { fieldCryptPlugin, encryptValue } from './lib/fieldCrypt.js';
import registerTenants from './features/tenants.js';
import registerAddons from './features/addons.js';
import registerUsers from './features/users.js';
import registerClientPortal from './features/client-portal.js';
import registerPricing from './features/pricing.js';
import registerInventory from './features/inventory.js';
import registerProducts from './features/products.js';
import registerQrSessions from './features/qr-sessions.js';
import registerOrders from './features/orders.js';
import registerFinance from './features/finance.js';
import registerReports from './features/reports.js';
import registerShifts from './features/shifts.js';
import registerScheduling from './features/scheduling.js';
import registerDiscountRules from './features/discount-rules.js';
import registerPriceTiers from './features/price-tiers.js';
import registerAdminTools from './features/admin-tools.js';
import registerAudit from './features/audit.js';
import registerSettings from './features/settings.js';
import registerPurchaseOrders from './features/purchase-orders.js';
import registerBills from './features/bills.js';
import registerSetupImport from './features/setup-import.js';
import registerCheckVouchers from './features/check-vouchers.js';
import registerAdvances from './features/advances.js';
import registerReservations from './features/reservations.js';
import registerBackup from './features/backup.js';
import registerDataExport from './features/data-export.js';
import registerFixedAssets from './features/fixed-assets.js';
import registerRequisitions from './features/requisitions.js';
import registerProduction from './features/production.js';
import registerBankReconciliation from './features/bank-reconciliation.js';
import registerPayroll from './features/payroll.js';
import registerQuotations from './features/quotations.js';
import registerCollections from './features/collections.js';
import registerChangeRequests from './features/change-requests.js';
import registerNotifications from './features/notifications.js';
import registerActionItems from './features/action-items.js';
import registerClients from './features/clients.js';
import registerHub from './features/hub.js';
import registerBranchNetwork from './features/branch-network.js';
import registerInventorySheet from './features/inventory-sheet.js';
import registerAttachments from './features/attachments.js';
import registerBudgets from './features/budgets.js';
import registerExceptions from './features/exceptions.js';
import registerRangeReport from './features/range-report.js';
import registerDuplicateSales from './features/duplicate-sales.js';
import registerPromisedStock from './features/promised-stock.js';
import registerChangePayment from './features/change-payment.js';
import registerChangePrices from './features/change-prices.js';
import registerHelpRequests from './features/help-requests.js';
import registerScanner from './features/scanner.js';
import registerSaleAccounts from './features/sale-accounts.js';
import registerBatchReceivables from './features/batch-receivables.js';
import registerClosing from './features/closing.js';
import registerInsights from './features/insights.js';
import registerOwnerInsights from './features/owner-insights.js';
import registerCafeExtras from './features/cafe-extras.js';
import registerOpsExtras from './features/ops-extras.js';
import registerNotify from './features/notify.js';
import registerStockMovement from './features/stock-movement.js';
import registerCosting from './features/costing.js';
import registerPurchases from './features/purchases.js';
import registerPrivacy from './features/privacy.js';
import registerStockControl from './features/stock-control.js';
import registerTimeOff from './features/timeoff.js';
import defineClientModels from './models/defineClientModels.js';
import defineWorkflowModels from './models/defineWorkflowModels.js';
import defineCatalogModels from './models/defineCatalogModels.js';

// Production unless told otherwise (2026-11 audit, M42). Every safeguard below
// - secret strength, the default admin password, Secure cookies, LAN CORS,
// hidden error details - used to switch on only for NODE_ENV === 'production'
// exactly, so a typo or a missing variable silently ran a live shop in
// development mode. Only an explicit 'development' or 'test' relaxes them.
const NODE_ENV = String(process.env.NODE_ENV || '').trim().toLowerCase();
const IS_PROD = !['development', 'test'].includes(NODE_ENV);

const log = pino({
  level: process.env.LOG_LEVEL || (IS_PROD ? 'info' : 'debug'),
  base: { service: 'semivra-pos' },
  ...(!IS_PROD && { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss.l' } } })
});

// Optional error monitoring - completely inert unless SENTRY_DSN is set.
const SENTRY_ON = !!process.env.SENTRY_DSN;
if (SENTRY_ON) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 0, // error reporting only; no perf tracing overhead
  });
  log.info('Sentry error monitoring enabled');
}

// Fail fast on missing required env vars
if (!process.env.MONGO_URI || !process.env.JWT_SECRET) {
  console.error('❌ MONGO_URI and JWT_SECRET must be set in .env - server will not start.');
  process.exit(1);
}

// Production config hardening - refuse to boot with weak/default secrets so a
// deployment can never silently ship a guessable signing key or admin password.
if (IS_PROD) {
  if (NODE_ENV !== 'production') {
    console.warn(`⚠️  NODE_ENV is ${NODE_ENV ? '"' + NODE_ENV + '"' : 'not set'} - running with production safeguards. Set NODE_ENV=development to relax them on a developer machine.`);
  }
  const weakReasons = [];
  if ((process.env.JWT_SECRET || '').length < 32) {
    weakReasons.push('JWT_SECRET must be at least 32 chars (use `openssl rand -hex 32`)');
  }
  if (!process.env.ADMIN_PASS || process.env.ADMIN_PASS === 'ChangeMe@2026!') {
    weakReasons.push('ADMIN_PASS must be set to a strong, non-default value');
  }
  if (!(process.env.ALLOWED_ORIGINS || process.env.FRONTEND_URL)) {
    weakReasons.push('ALLOWED_ORIGINS (or FRONTEND_URL) must list your frontend origin(s)');
  }
  // Every tenant's database sits in one mongod. Without a login, any process
  // that can reach it - another tenant's API included - can read every
  // tenant's books. That is warned about, loudly, but it does NOT stop the
  // app: tenants are started by the control plane with no hand-edited .env,
  // and refusing to boot here took every tenant down on the next "Update all
  // apps". The control plane shows the same warning on its health panel.
  // user[:password]@ before the host list (a multi-host URI is not a valid URL).
  const mongoHasLogin = /^mongodb(\+srv)?:\/\/[^@/]+@/.test(String(process.env.MONGO_URI || ''));
  if (!mongoHasLogin) {
    console.warn('⚠️  MongoDB has no login (MONGO_URI carries no username). Any process that reaches the database can read every tenant. See platform/MONGO_AUTH.md.');
  }
  if (weakReasons.length) {
    console.error('❌ Insecure production config - server will not start:\n  - ' + weakReasons.join('\n  - '));
    process.exit(1);
  }
}

const app = express();
// Every route registered from here on sends a thrown error to the error
// middleware rather than crashing the process - see lib/requestSafety.js.
forwardAsyncErrors(app);
const server = http.createServer(app);

// Hardened edge posture:
// - Hide Express version fingerprint
// - Trust the single upstream proxy (Railway/Vercel) so req.ip + rate-limit keys
//   reflect the real client IP, not the load balancer's.
app.disable('x-powered-by');
// How many proxies sit in front of the API. The platform puts two there
// (Caddy -> the tenant's nginx -> api): trusting only one made req.ip Caddy's
// address for every visitor, so every IP-keyed limit was one bucket for the
// whole tenant (five wrong passwords from anyone locked out everyone).
// TRUST_PROXY=2 is set by platform/tenant-compose.yml; a single nginx in front
// (docker-compose.yml) is the default of 1.
app.set('trust proxy', (() => {
  const n = Number.parseInt(process.env.TRUST_PROXY ?? '1', 10);
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 1;
})());
// Makes the acting user visible to code deep in a request (journal entries
// stamp postedBy from it). Must come before every route.
app.use(requestContext);
// A 4xx error thrown inside a handler keeps its status and message even where
// the route's own catch block answers 500 - see lib/requestSafety.js.
app.use(clientErrorStatus);

// Readiness (2026-11 audit, M45). The port opens at once, but the database
// connects and the startup migrations run afterwards - and requests used to be
// served against a half-migrated database while /health said ok. Until both are
// done every request but /health gets a 503 with Retry-After, which the client
// and the load balancer already treat as 'try again shortly'. Tests drive the
// app in-process while startup runs, as before.
let startupState = 'starting';   // 'starting' | 'ready' | 'failed'
app.use((req, res, next) => {
  if (startupState === 'ready' || NODE_ENV === 'test' || req.path === '/health') return next();
  res.set('Retry-After', '5');
  return res.status(503).json({
    success: false,
    error: startupState === 'failed' ? 'The server could not finish starting.' : 'The server is starting - try again in a few seconds.',
  });
});

// Hardened security headers. This is a JSON API consumed by a separate SPA origin,
// so the restrictive default CSP is relaxed to avoid breaking nothing-served-here,
// while HSTS, nosniff, frameguard, and referrer policy are enforced.
app.use(helmet({
  contentSecurityPolicy: false,            // API serves no HTML; CSP belongs on the frontend host
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // allow the SPA origin to read responses
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
}));

app.use(compression());

// --- CORS CONFIG (env-driven for production, LAN auto-allow for dev) ---
// 'fb' = food & beverage (QR ordering), 'log' = logistics (client-login ordering)
const BUSINESS_TYPE = (process.env.BUSINESS_TYPE || 'fb').toLowerCase();
// Reserved standard customer ID for walk-in/guest sales (no linked ClientAccount).
// Never issued by the CUS-1000 sequence - real signups start at CUS-1000-A0002
// (the counter is pre-seeded to 1 at boot so the first real signup increments past it).
const WALK_IN_CUSTOMER_CODE = 'CUS-1000-A0001';
const ENV_ORIGINS = (process.env.ALLOWED_ORIGINS || process.env.FRONTEND_URL || '')
  .split(',').map(s => s.trim()).filter(Boolean);
// The Vite dev server's origin is a developer convenience, never a production one.
const allowedOrigins = [
  ...(!IS_PROD ? ['http://localhost:3000'] : []),
  ...ENV_ORIGINS
];

const corsOriginCheck = (origin, callback) => {
  if (!origin) return callback(null, true);
  if (allowedOrigins.includes(origin)) return callback(null, true);
  // LAN auto-allow only when not in production
  if (!IS_PROD && (origin.startsWith('http://192.168.') || origin.startsWith('http://172.') || origin.startsWith('http://10.'))) {
    return callback(null, true);
  }
  callback(new Error(`CORS blocked: ${origin}`));
};

// The app's own address is always allowed: the page and the API are served
// on one host (nginx passes the public Host through), so a page whose origin
// IS the address the request came in on is the app itself, not another site.
// Without this, a client reached on a host missing from ALLOWED_ORIGINS - a
// domain changed after the client was created, a renamed subdomain - could
// not even sign in ("CORS blocked").
export const sameHostOrigin = (origin, req) => {
  if (!origin || !req) return false;
  let o;
  try { o = new URL(origin); } catch { return false; }
  // Host only: nginx sets it from the address the browser asked for, and a
  // page cannot set it. (X-Forwarded-Host is an ordinary header anyone can send.)
  const host = String(req.headers?.host || '').trim().toLowerCase();
  return !!host && host === o.host.toLowerCase();
};
const CORS_BASE = { methods: ["GET", "POST", "PUT", "PATCH", "DELETE"], credentials: true };
// Express and Socket.io both hand their `cors` option to the `cors` package,
// which accepts this per-request form - so one rule covers both.
const corsForRequest = (req, cb) => cb(null, {
  ...CORS_BASE,
  origin: (origin, done) => (sameHostOrigin(origin, req) ? done(null, true) : corsOriginCheck(origin, done)),
});

app.use(cors(corsForRequest));

const io = new Server(server, { cors: corsForRequest });

// Structured request logging (skips noisy health checks)
app.use(pinoHttp({
  logger: log,
  autoLogging: { ignore: req => req.url === '/health' },
  customLogLevel: (req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  serializers: {
    req: req => ({ method: req.method, url: logSafeUrl(req.url), id: req.id }),
    res: res => ({ statusCode: res.statusCode })
  }
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));
app.use(cookieParser());
// No `$` query operators from request bodies or query strings - see lib/requestSafety.js.
app.use(stripQueryOperators);

// Collapses duplicate POSTs that are in flight at the same time, so a laggy
// connection cannot turn one press of a Create button into several records.
// Must sit after express.json (it fingerprints the parsed body) and before the
// feature routes. See lib/idempotency.js for why in-flight only.
// Identity for duplicate-request detection: the VERIFIED user id, never a
// claim read from an unverified token (that would let one person replay
// another's cached answer).
app.use(createIdempotencyMiddleware({
  log,
  identify: (req) => {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return null;
    try { const d = jwt.verify(h.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] }); return d?._id ? `u:${d.aud || 'staff'}:${d._id}` : null; }
    catch { return null; }
  },
}));

// ── STANDARDISED LEDGER REFERENCE GENERATOR ─────────────────────────────────────
//
//  Format:  PREFIX-YYYY-NNNNNN
//
//  • PREFIX   - document type code  (ORD, VOID, EXP, …)
//  • YYYY     - calendar year        (sequences reset annually - standard BIR practice)
//  • NNNNNN   - 6-digit zero-padded sequential number, atomic & collision-free
//
//  For order-linked entries (ORD, VOID, ARS) the caller passes the order number
//  as `suffix` and we use  PREFIX-{orderNumber}  instead (no counter needed -
//  the order number is already the unique id).
//
//  Examples:
//    ORD-KL-2025-0001          ← sale linked to order KL-2025-0001
//    VOID-KL-2025-0001         ← void of that same order
//    ARS-KL-2025-0001          ← A/R settlement of that order
//    EXP-2025-000042           ← 42nd expense entry of 2025
//    INV-SPOIL-2025-000007     ← 7th spoilage entry of 2025
//    JRN-2025-000001           ← 1st manual journal entry of 2025
//
//  Counter keys are stored in the Counter collection as  "{PREFIX}-{YYYY}".
//  They are shared with nothing else - safe to increment even inside transactions
//  because Counter documents are upserted outside the session.
//
// mkRef - SYNCHRONOUS. Use when the source document already provides a unique ID.
//   Completion JE  →  order.orderNumber as-is   e.g. "ORD-2025-A0001"
//   Void JE        →  "VOID-ORD-2025-A0001"
//   ARS JE         →  "ARS-ORD-2025-A0001"
// Pass prefix='' to use orderNumber directly (no extra prefix needed for sales JEs).
const mkRef = (prefix, suffix) => prefix ? `${prefix}-${suffix}` : suffix;

// Logistics 1:1 mapping: a product with no BOM/recipe represents a stocked good
// directly. Resolve the linked Inventory doc by matching itemCode === productCode
// first, then falling back to itemName === product name. Returns the Mongoose doc
// (or null). One sold unit consumes (unitMultiplier || 1) base units and books
// COGS at unitCost (always per base unit).
async function resolveLinkedInventory(product, productCode, session) {
  const or = [];
  if (productCode) or.push({ itemCode: productCode });
  if (product?.productCode) or.push({ itemCode: product.productCode });
  // Case-insensitive: the inventory route stores item names UPPERCASE, while
  // product names keep their case, so an exact match on name could never
  // succeed - the sale then "skipped cleanly" and recorded no stock movement.
  if (product?.name) or.push({ itemName: { $regex: new RegExp(`^${escapeRegex(String(product.name).trim())}$`, 'i') } });
  if (!or.length) return null;
  return Inventory.findOne({ $or: or }).session(session);
}

// UNIT_TO_BASE now lives in lib/units.js (single source of truth) and is imported above.
// Base units of stock consumed by ONE sold unit of a logistics 1:1 product.
// The pack size is encoded in the product/inventory name (e.g. "…250G", "…1KG",
// "…500ML") and converted into the inventory item's base unit (inv.unit). NOTE:
// unitCost is per base unit, so COGS = baseUnitsPerSale × unitCost. Falls back to
// one full display unit (unitMultiplier) only when no weight token is present.
// A product the stock import made for a packed item sold one DISPLAY unit
// per sale (1 kg = 1000 g) instead of one pack (a 377 g can): its one recipe
// line, linked to its own stock item, carried qty = the item's unitMultiplier.
// Each can sold took 2.65 cans off the shelf. Put those lines right - one pack
// per unit sold. Only that exact shape is touched: a recipe someone wrote by
// hand, one with more than one line, or one already carrying packBase is left
// alone. Safe to run again: a repaired line no longer matches.
async function repairPackRecipes() {
  const Inventory = mongoose.model('Inventory');
  const Product = mongoose.model('Product');
  const packed = await Inventory.find({ packSize: { $gt: 0 } }, { itemCode: 1, packSize: 1, unitMultiplier: 1 }).lean();
  let fixed = 0;
  for (const inv of packed) {
    const perPack = basePerPack(inv);
    const oldQty = Number(inv.unitMultiplier) > 0 ? Number(inv.unitMultiplier) : 1;
    if (Math.abs(perPack - oldQty) < 1e-9 || !inv.itemCode) continue;
    const res = await Product.updateMany(
      {
        productCode: inv.itemCode,
        baseRecipe: { $size: 1 },
        'baseRecipe.0.invId': { $in: [String(inv._id), inv._id] },
        'baseRecipe.0.qty': oldQty,
        'baseRecipe.0.packBase': { $exists: false },
      },
      { $set: { 'baseRecipe.0.qty': perPack, 'baseRecipe.0.packBase': perPack } },
    );
    fixed += res.modifiedCount || 0;
  }
  return fixed;
}

function baseUnitsPerSale(product, invItem) {
  // A pack size recorded on the item is the answer; the name is only read
  // for items from before packSize existed.
  if (Number(invItem?.packSize) > 0) return basePerPack(invItem);
  const src = `${product?.name || ''} ${product?.baseSize || ''} ${invItem?.itemName || ''}`;
  const mt = src.match(/(\d+(?:\.\d+)?)\s*(mg|kg|g|ml|cl|l|pcs|pc|pack|unit)\b/i);
  const invBaseFactor = UNIT_TO_BASE[(invItem?.unit || '').toLowerCase()] || 1;
  if (mt) {
    const val = parseFloat(mt[1]);
    const f = UNIT_TO_BASE[mt[2].toLowerCase()];
    if (f !== undefined && val > 0) return val * (f / invBaseFactor);
  }
  return invItem?.unitMultiplier || 1;
}

// Escape user input before interpolating into a RegExp - prevents regex injection
// and ReDoS (catastrophic backtracking) when matching names case-insensitively.
const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Multi-tenancy (Phase 2b) - DISABLED. This was meant to be a no-op for
// single-tenant deployments ("all current data + staff live on the default
// tenant"), but that assumption was false in practice: the boot migration
// backfills tenantId onto EXISTING Users, but nothing stamps tenantId onto
// NEWLY CREATED docs (Orders, Inventory, etc.) going forward - those default
// to null. Once a deployment has been running long enough for the backfill to
// have run, every staff token carries a tenantId while every fresh order/item
// does not, so filtering reads by tenantId silently hid all new data (this was
// the root cause of "orders/inventory not showing up"). Per this project's
// direction (one deployment per business, not shared multi-tenant), tenant
// scoping is paused rather than finished - always return {} so it's a true
// no-op everywhere it's used, until/unless multi-tenancy is revisited.
const tenantScope = (_req) => ({});

// bcrypt work factor - 12 rounds (OWASP-recommended minimum for 2025+).
const BCRYPT_ROUNDS = 12;

// Mongo filter for cash that has physically entered the drawer during a shift.
// Cash is tendered at the Preparing transition (amountTendered), so the drawer
// holds cash from: every Completed cash sale, PLUS any in-progress (Preparing/Ready)
// cash order that already has amountTendered recorded. Pending/Cancelled/Voided/
// Parked are excluded (no cash collected, or cash reversed).
// On a SHARED drawer the cashier name must not narrow this. Every cash sale
// rung on that drawer went into the same physical till whoever rang it, so
// filtering by name would leave each person's expected cash short by everyone
// else's takings - and the drawer would read as a large loss at every close.
// Pass cashierName as null for a drawer session; the time window is then the
// whole boundary, which is exactly what a single till means.
const shiftCashFilter = (cashierName, shiftStart, shiftEnd = null) => ({
  ...(cashierName ? { cashier: cashierName } : {}),
  paymentMethod: 'Cash',
  createdAt: shiftEnd ? { $gte: shiftStart, $lte: shiftEnd } : { $gte: shiftStart },
  $or: [
    { status: 'Completed' },
    { status: { $in: ['Preparing', 'Ready'] }, amountTendered: { $gt: 0 } },
  ],
});

// ── DUAL-TOKEN AUTH CONFIG ───────────────────────────────────────────────────
// Access token: short-lived (15m), sent as a Bearer header, held in client memory.
// Refresh token: opaque random secret, long-lived (30d), httpOnly+Secure+SameSite
// cookie, persisted (hashed) in the RefreshSession collection so it can be revoked
// instantly on logout / privilege change. Rotated on every use.
const ACCESS_TTL = '15m';
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const REFRESH_COOKIE = 'semivra_rt';

const signAccessToken = (user) => jwt.sign(
  // aud:'staff' lets staff routes reject client-audience tokens structurally
  // (see verifyToken / lib/authz.js), independent of the role string.
  // `perms` carries the resolved permission set so requirePermission needn't hit
  // the DB; legacy tokens without it fall back to role defaults in hasPermission.
  { _id: user._id, name: user.name, userCode: user.userCode, role: user.role, tenantId: user.tenantId || null, perms: resolvePermissions(user), tv: user.tokenVersion || 0, aud: 'staff' },
  process.env.JWT_SECRET,
  // jti: lets logout cancel THIS access token (see loggedOutTokens) without
  // signing the person out of their other devices.
  { expiresIn: ACCESS_TTL, algorithm: 'HS256', jwtid: crypto.randomBytes(12).toString('hex') }
);

// Access tokens ended by logout before their 15 minutes ran out: jti -> exp
// (ms). Single process per tenant; entries drop once the token would have
// expired anyway.
const loggedOutTokens = new Map();
const forgetLoggedOut = () => { const now = Date.now(); for (const [k, exp] of loggedOutTokens) if (exp <= now) loggedOutTokens.delete(k); };
const endAccessToken = (decoded) => {
  if (!decoded?.jti) return;
  forgetLoggedOut();
  loggedOutTokens.set(decoded.jti, (Number(decoded.exp) || 0) * 1000);
};
const accessTokenEnded = (decoded) => !!decoded?.jti && loggedOutTokens.has(decoded.jti);

const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

// In production the SPA (Vercel) and API (Railway) are different sites, so the
// refresh cookie MUST be SameSite=None; Secure to be sent cross-site. That removes
// SameSite's CSRF protection, so the /api/auth/* endpoints additionally enforce an
// Origin allowlist (see requireTrustedOrigin). In dev (same-ish origin) we use Lax.
const refreshCookieOptions = () => ({
  httpOnly: true,
  secure: IS_PROD,                         // None requires Secure; HTTPS-only in prod
  sameSite: IS_PROD ? 'none' : 'lax',
  maxAge: REFRESH_TTL_MS,
  path: '/',                       // cookie only ever sent to the refresh/logout endpoints
});

// CSRF defense for the cookie-bearing auth endpoints: reject requests whose Origin
// is not on the allowlist. The access-token API is header-based (CSRF-immune); only
// these cookie endpoints need this guard.
const requireTrustedOrigin = (req, res, next) => {
  const origin = req.headers.origin;
  if (!origin) return next(); // non-browser / same-origin server call
  const ok = allowedOrigins.includes(origin) ||
    (!IS_PROD && (origin.startsWith('http://192.168.') || origin.startsWith('http://172.') || origin.startsWith('http://10.')));
  if (!ok) return res.status(403).json({ success: false, error: 'Untrusted origin.' });
  next();
};

// Issue a fresh access token + a new rotated refresh session, set the cookie.
const issueSession = async (res, user, meta = {}) => {
  const rawRefresh = crypto.randomBytes(48).toString('hex');
  await RefreshSession.create({
    tokenHash: hashToken(rawRefresh),
    userId: user._id,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    familyStart: new Date(),
    userAgent: meta.userAgent?.slice(0, 200),
  });
  res.cookie(REFRESH_COOKIE, rawRefresh, refreshCookieOptions());
  return signAccessToken(user);
};

// Revoke every active refresh session for a user - call on password/role change
// or account deletion so existing logins can no longer silently refresh.
// A privilege change (password, role, permissions, deletion) must take effect
// NOW, not when the 15-minute access token happens to expire. Revoking the
// refresh sessions stops new tokens; bumping tokenVersion makes verifyToken
// refuse the ones already issued, so the client silently refreshes and comes
// back with the new permission set.
const tokenVersionCache = new Map();            // userId -> { tv, at }
const TOKEN_VERSION_TTL_MS = 60_000;
async function currentTokenVersion(userId) {
  const key = String(userId);
  const hit = tokenVersionCache.get(key);
  if (hit && Date.now() - hit.at < TOKEN_VERSION_TTL_MS) return hit.tv;
  // A lookup failure throws (the caller refuses with 503) and is NOT cached:
  // caching it as "deleted" locked every user out for a minute after one blip.
  const u = await User.findById(key, { tokenVersion: 1 }).lean();
  // A deleted user has no version to match: -1 would let old tokens through,
  // so treat the account as gone.
  const tv = u ? (u.tokenVersion || 0) : Number.POSITIVE_INFINITY;
  tokenVersionCache.set(key, { tv, at: Date.now() });
  return tv;
}
const revokeUserSessions = async (userId) => {
  await RefreshSession.updateMany({ userId, revoked: false }, { revoked: true });
  const u = await User.findByIdAndUpdate(userId, { $inc: { tokenVersion: 1 } }, { new: true, projection: { tokenVersion: 1 } }).lean().catch(() => null);
  tokenVersionCache.set(String(userId), { tv: u ? (u.tokenVersion || 0) : Number.POSITIVE_INFINITY, at: Date.now() });
  disconnectUserSockets(userId);
};

// Live connections end with the access they were opened under. Rooms are
// assigned once, at connect, so a fired, demoted or signed-out person kept
// receiving every order and ledger event for as long as their tab stayed open.
function disconnectUserSockets(userId) {
  try { io.in(`user:${String(userId)}`).disconnectSockets(true); } catch { /* io not up yet */ }
}

// ── BOUNDARY VALIDATION ──────────────────────────────────────────────────────
// validate(schema) parses req.body against a Zod schema. Zod strips unknown keys
// by default, so this doubles as mass-assignment (BOPLA) defense: req.body is
// REPLACED with only the allowlisted, type-checked fields before it reaches any
// handler or Model.create(). Returns 422 with field errors on failure.
const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    return res.status(422).json({
      success: false,
      error: 'Validation failed.',
      details: result.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  req.body = result.data;
  next();
};

// Reusable field primitives
// zName stays RAW (trim only) - it backs loginSchema and userCreateSchema, and
// canonicalizing a staff login name would break existing accounts whose stored
// name doesn't survive a round-trip (e.g. "JM" → "Jm"). Use zLabel for anything
// that is a display label rather than an identity.
const zName  = z.string().trim().min(1).max(120);
// zLabel canonicalizes user-facing names so "abc trading" / "ABC Trading" /
// "  ABC   Trading " collapse to one stored value.
const zLabel = zTitle(z, 120);
const zMoney = zMoneyStrict(z);   // selling prices: 0..₱999,999,999.99, rounded to the centavo
const zRole  = z.enum(['superadmin', 'Manager', 'Staff', 'Cashier']).or(z.string().trim().min(1).max(40));

// Reusable recipe-line shape
// `nonStock` marks an ingredient that is real in the recipe but is not stock -
// filtered water being the case that forced it. It is measured and written down
// so a drink can be made the same way twice, but there is nothing to deduct: you
// never bought units of it, so no quantity can run out. Its cost stays out of
// COGS too - a cost with no purchase behind it has no credit side, and the
// filter and water bill are already expenses in the P&L, so charging drinks for
// water as well would count the same money twice.
const zRecipe = z.array(z.object({
  invId: z.string().optional(), name: z.string().optional(),
  qty: z.number().optional(), cost: z.number().optional(), unit: z.string().optional(),
  nonStock: z.boolean().optional(),
  // How many BASE units make up one pack of this ingredient (377 for a 377g
  // can, 1000 for a 1L carton). `qty` is stored in base units, so without this
  // the editor cannot turn it back into the "1 carton" a person typed - it was
  // being dropped on save, and the edit form then reset every quantity to one
  // full pack to compensate, silently discarding what the user had entered.
  packBase: z.number().optional(),
  // Used only when the order leaves the shop (a disposable cup, a lid, a
  // straw): a dine-in order leaves it on the shelf.
  takeoutOnly: z.boolean().optional(),
})).optional();

// Schemas for the previously raw `Model.create(req.body)` routes (mass-assignment fixes)
// `code`: the six digits (or a backup code) of two-step sign-in, sent on the second step.
const loginSchema    = z.object({ name: zName, password: z.string().min(1).max(200), code: z.string().max(20).optional() });
// password min 4 to match the client's staff-PIN policy (SuperAdminPanel validateForm).
// permissions passes through so the create route can honour an explicit override.
const userCreateSchema = z.object({ name: zName, password: z.string().min(4).max(200), role: zRole.optional(), permissions: z.array(z.string()).optional(), commissionRate: z.coerce.number().min(0).max(100).optional() });
const addonSchema    = z.object({
  name: zLabel, price: zMoneyLoose(z), category: zTitle(z, 60).optional(),
  // The same shape every other recipe uses. Its own stricter copy required an
  // invId on every line, so an add-on measured in something that is not stock
  // - the water in an iced drink - was refused outright, and `packBase` was
  // dropped from the lines that did save, which is what lets the editor show
  // "1 carton" again instead of 1000 ml.
  recipe: zRecipe,
});


// Mass-assignment fixes: each schema OMITS server-controlled fields
// (codes, isArchived, timestamps) so a client can never set them via create().
const productSchema = z.object({
  name: zLabel, description: zText(z, 2000).optional(), category: zTitle(z, 80).optional(),
  basePrice: zMoneyLoose(z), discountPercent: z.number().min(0).max(100).optional(),
  clientDiscounts: z.array(z.object({ clientId: z.string(), percent: z.number().min(0).max(100) })).optional(),
  segmentDiscounts: z.array(z.object({ segment: z.string(), percent: z.number().min(0).max(100) })).optional(),
  bulkBreaks: z.array(z.object({ minQty: z.number().positive(), percent: z.number().min(0).max(100) })).optional(),
  clientBulkBreaks: z.array(z.object({ clientId: z.string(), minQty: z.number().positive(), price: z.number().min(0) })).optional(),
  baseSize: z.string().max(40).optional(), baseRecipe: zRecipe,
  sizes: z.array(z.object({ sizeCode: z.string().optional(), name: z.string().optional(), price: zMoney.optional(), recipe: zRecipe })).optional(),
  addOns: z.array(z.object({ name: z.string(), price: zMoney.optional(), recipe: zRecipe })).optional(),
  image: z.string().optional(), isAvailable: z.boolean().optional(), showOnQr: z.boolean().optional(),
  vatExempt: z.boolean().optional(),
  barcode: z.string().max(120).optional(),
  isBulk: z.boolean().optional(),
  modifierGroups: z.array(z.string()).optional(),
});
const comboSchema = z.object({
  name: zLabel, description: zText(z, 2000).optional(), price: zMoneyLoose(z), image: z.string().optional(),
  isActive: z.boolean().optional(),
  items: z.array(z.object({ productId: z.string().optional(), name: z.string().optional(), sizeName: z.string().optional(), quantity: z.number().int().positive().optional() })).optional(),
});
const discountSchema = z.object({
  name: zLabel, percentage: z.number().min(0).max(100).optional(), isSCPWD: z.boolean().optional(),
});
const roleSchema = z.object({ name: zName, permissions: z.array(z.string()).optional() });
// roleSchema keeps zName: role names are matched against stored user.role values
// and the built-in 'superadmin' literal, so canonicalizing them would break authz.
const modifierGroupSchema = z.object({
  name: zLabel, isRequired: z.boolean().optional(),
  minSelect: z.number().int().min(0).optional(), maxSelect: z.number().int().min(0).optional(),
  options: z.array(z.object({ name: z.string(), price: zMoney.optional(), recipe: zRecipe })).optional(),
});

// mkSeqRef - ASYNC. Use for entries that have no natural document ID.
//   Atomically increments a per-prefix-per-year counter, zero-collision.
//   e.g.  await mkSeqRef('EXP')       →  "EXP-2025-000042"
//          await mkSeqRef('INV-SPOIL') →  "INV-SPOIL-2025-000007"
const mkSeqRef = async (code) => {
  const year    = new Date().getFullYear();
  // The counter is keyed on the CANONICAL code, never on the printed prefix:
  // renaming a series in Settings must not restart its numbering, nor collide
  // with numbers already issued under the old name.
  const key     = `${code}-${year}`;
  const counter = await Counter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  const label = await seriesPrefix(Settings, code);
  return `${label}-${year}-${counter.seq.toString().padStart(6, '0')}`;
};

// currentBranchCode - which inventory this deployment IS ("AC-A001").
//
// mkSeqRef counts in a per-deployment Counter, so two branches of the same
// business each issue their own CV-2026-000001. That is fine as long as every
// document also records WHICH branch issued it: the pair (branch, number) is
// unique even though the number alone is not. Without it, an owner collating
// vouchers across two inventories at one address cannot tell two CV-2026-000001
// apart.
//
// Cached briefly because it is read on every document write but changes about
// once in the life of a deployment.
let _branchCodeCache = { value: '', at: 0 };
const currentBranchCode = async () => {
  if (Date.now() - _branchCodeCache.at < 60_000) return _branchCodeCache.value;
  try {
    const row = await Settings.findOne({ key: 'branchCode' }).lean();
    _branchCodeCache = { value: String(row?.value || '').trim().toUpperCase(), at: Date.now() };
  } catch { /* keep whatever we had; a missing code is not worth failing a sale over */ }
  return _branchCodeCache.value;
};
// Called when the setting is written, so a freshly-set code takes effect on the
// very next document rather than up to a minute later - documents issued in
// that window would otherwise carry the previous (often blank) branch.
const invalidateBranchCodeCache = () => { _branchCodeCache = { value: '', at: 0 }; };

// --- HEALTH CHECK (no auth, for load balancers / uptime monitors) ---
app.get('/health', (req, res) => {
  const dbState = mongoose.connection.readyState; // 0=disconnected, 1=connected, 2=connecting, 3=disconnecting
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  // Healthy only once the startup migrations have finished too (M45).
  const healthy = dbState === 1 && (startupState === 'ready' || NODE_ENV === 'test');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    db: states[dbState] || 'unknown',
    startup: startupState,
    // Exposed so the client can detect a build/server BUSINESS_TYPE mismatch
    // (the #1 mis-deployment: fb client pointed at a log server or vice-versa).
    businessType: BUSINESS_TYPE,
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// Brute-force protection. Skip-successful=true means only failures count against
// the bucket, so a legit user mistyping once then logging in normally is unaffected.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,                   // 5 FAILED attempts per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { success: false, error: 'Too many failed login attempts. Try again in 15 minutes.' }
});

const orderLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Order rate limit exceeded. Slow down.' }
});

// Baseline throttle for the whole API surface (scraping / brute / cheap-DoS guard).
// The stricter loginLimiter / orderLimiter stack on top of this for their routes.
//
// Keyed per logged-in user (decoded from the JWT), not per IP: a physical
// location typically runs several tablets - POS, Logistics, Warehouse, an
// office desktop - all going out through the SAME router/public IP. Keying by
// IP alone meant every device at that location shared ONE 300-req/min bucket,
// so ordinary multi-tablet traffic (notification polls, clock status, order
// syncs) could exhaust it and start 429-ing devices that individually did
// nothing wrong. Decoding is best-effort and unverified (jwt.verify already
// runs downstream in each route's own auth middleware) - this key only needs
// to be a stable per-device bucket, not a trust boundary.
// Per-user bucket for a SIGNED token, else per-IP. This used jwt.decode, which
// does not check the signature: anyone could mint a token with a random _id on
// every request and get a fresh 300/min bucket each time - no limit at all.
// ipKeyGenerator groups an IPv6 address by its /56 subnet; keying on the raw
// req.ip let one IPv6 host rotate through billions of addresses (and is what
// express-rate-limit's ERR_ERL_KEY_GEN_IPV6 boot warning was about).
const rateLimitKey = (req) => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const verified = jwt.verify(authHeader.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
      if (verified?._id) return `u:${verified._id}`;
    } catch { /* unsigned, expired or forged - fall through to IP */ }
  }
  // An IPv6 client is handed a whole /64 of its own, so keying on the exact
  // address lets one caller rotate through addresses and reset its own bucket
  // at will. ipKeyGenerator collapses the address to its subnet, which is the
  // unit an ISP actually assigns - and is what express-rate-limit warns about
  // when a custom keyGenerator returns req.ip raw.
  return `ip:${ipKeyGenerator(req.ip)}`;
};
// The anonymous endpoints - a diner's QR session, feedback, a client opening
// their onboarding link - each get a bucket of their own, per address, sized to
// a full cafe on one wifi address, far below a flood (2026-11 audit, M113). In the shared general bucket
// one anonymous caller could spend the allowance of everyone behind the same
// address - a whole cafe's wifi - and a feedback form could be posted 300 times
// a minute.
const PUBLIC_BUCKETS = [
  { re: /^\/api\/feedback$/, windowMs: 60_000, max: 30, what: 'feedback' },
  // Reading the link counts too: guessing onboarding tokens is a GET.
  { re: /^\/api\/client-onboard\//, windowMs: 15 * 60_000, max: 20, what: 'onboarding attempts', countReads: true },
  { re: /^\/api\/sessions\/[^/]+\/heartbeat$/, windowMs: 60_000, max: 600, what: 'session checks' },
  { re: /^\/api\/sessions\/[^/]+\/(claim|close)$/, windowMs: 60_000, max: 120, what: 'table sessions' },
  { re: /^\/api\/qr-devices\/session$/, windowMs: 60_000, max: 60, what: 'device sessions' },
  // Menu photos: one request per photo per device, then cached for a year. A
  // room of diners opening a photographed menu at once would empty the general
  // bucket in seconds (M112).
  { re: /^\/api\/products\/[0-9a-f]{24}\/image$/i, windowMs: 60_000, max: 3000, what: 'photo requests', countReads: true },
].map((b) => ({
  ...b,
  limiter: rateLimit({
    windowMs: b.windowMs, max: b.max, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip)}`,
    skip: (req) => req.method === 'GET' && !b.countReads,
    message: { success: false, error: `Too many ${b.what} from this address. Wait a moment and try again.` },
  }),
}));
const publicBucketFor = (req) => PUBLIC_BUCKETS.find((b) => b.re.test(req.originalUrl.split('?')[0]));
app.use((req, res, next) => {
  const bucket = publicBucketFor(req);
  return bucket ? bucket.limiter(req, res, next) : next();
});

const generalApiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  // Generous per user; no longer shared across a whole location. Overridable
  // (API_RATE_LIMIT_PER_MIN) for the e2e server, where one account drives
  // every test back to back.
  max: Number(process.env.API_RATE_LIMIT_PER_MIN) || 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  // Public endpoints are counted in their own buckets above, not here.
  skip: (req) => !!publicBucketFor(req),
  message: { success: false, error: 'Too many requests. Please slow down.' }
});
app.use('/api', generalApiLimiter);

// A PIN is short by design, so the route it is typed into has to be the thing
// that makes guessing impractical. More generous than the login limiter - a bar
// switches operators dozens of times a shift, and a real barista mistyping must
// not lock the terminal - but still far below what guessing four digits needs.
const pinLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,                  // 20 FAILED attempts per device per 10 minutes
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: rateLimitKey,
  message: { success: false, error: 'Too many wrong PINs from this device. Wait a few minutes, or sign in with a password.' },
});

// Money actions get their own, tighter per-user limit on top of the general
// one. A void, refund, settlement or manual journal entry is never something a
// person does dozens of times a minute; a script replaying one is. Keyed on
// the verified user (rateLimitKey), so one account cannot starve another.
const moneyActionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  // Only writes count - reading a void screen is not a void.
  skip: (req) => req.method === 'GET',
  message: { success: false, error: 'Too many money actions in a minute. Wait a moment and try again.' },
});
app.use([
  '/api/orders/:id/void', '/api/orders/:id/unvoid', '/api/orders/:id/refund', '/api/orders/:id/settle-ar',
  '/api/orders/:id/partial-refund', '/api/orders/:id/exchange', '/api/orders/:id/complimentary',
  '/api/bills/:id/pay', '/api/journal', '/api/expenses', '/api/bank-deposits',
  '/api/finance/ap-payment', '/api/reports/percentage-tax/accrue',
], moneyActionLimiter);


// --- STARTUP TASKS (run once after DB connect) ---
// Idempotent: seed superadmin, backfill businessType, seed payment-method sub-accounts,
// run the one-time COA 4→6-digit code migration, and sync atomic counters. Extracted into
// a named, exported function so integration tests can seed legacy data and invoke it.
// Hub transfers used to post to 540900, a code never declared in the chart of
// accounts. Every statement skips unknown codes, so after a transfer the
// sender's balance sheet stopped balancing and the consolidated books listed it
// as unmapped. Transfers now post to 160200 Hub Transfer Clearing; this moves
// the historical lines across so old and new agree.
//
// Only the account code and name on the line change - amounts, dates and the
// entry itself are untouched, and the lines were never on any statement to
// begin with, so no previously reported figure is restated. Idempotent: once
// no line carries 540900, it matches nothing.
async function migrateHubClearingAccount() {
  const res = await withLedgerMaintenance(() => JournalEntry.updateMany(
    { 'lines.accountCode': '540900' },
    { $set: {
      'lines.$[l].accountCode': '160200',
      'lines.$[l].accountName': 'Hub Transfer Clearing (Inter-branch)',
    } },
    { arrayFilters: [{ 'l.accountCode': '540900' }] },
  ));
  if (res.modifiedCount > 0) log.info(`✅ Moved ${res.modifiedCount} hub transfer entr(ies) from 540900 to 160200 Hub Transfer Clearing`);
  return res.modifiedCount || 0;
}

// Collections taken as "Cash on Hand" before that name had a route landed in
// 118000 Unassigned Receipts. Move each one to 111000 Cash on Hand with a
// correcting entry (the books are append-only), on the collection's own day,
// or today when that period is closed. Safe to run again: a collection already
// moved has its "-RCL" entry and is skipped.
// One run at a time: two overlapping runs (a boot's own run and another start
// -up pass) each saw "not moved yet" and both wrote the correcting entry.
let cashOnHandMoveRun = null;
function moveCashOnHandOutOfUnassigned() {
  const run = (cashOnHandMoveRun || Promise.resolve()).catch(() => {}).then(moveCashOnHandOutOfUnassignedOnce);
  cashOnHandMoveRun = run;
  return run;
}
async function moveCashOnHandOutOfUnassignedOnce() {
  const orders = await Order.find({ arPayments: { $elemMatch: { paymentMethod: 'Cash on Hand', journalRef: { $nin: [null, ''] } } } }, { orderNumber: 1, arPayments: 1 }).lean();
  let moved = 0, total = 0;
  for (const o of orders) {
    for (const p of o.arPayments || []) {
      if (p.paymentMethod !== 'Cash on Hand' || !p.journalRef) continue;
      const ref = `${p.journalRef}-RCL`;
      if (await JournalEntry.exists({ reference: ref })) continue;
      const je = await JournalEntry.findOne({ reference: p.journalRef }).lean();
      if (!je) continue;
      const amt = Math.round((je.lines || []).filter(l => l.accountCode === '118000').reduce((t, l) => t + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0) * 100) / 100;
      if (!(amt > 0)) continue;
      const date = (await periodLockFor(new Date(je.date))) ? new Date() : je.date;
      await JournalEntry.create({
        reference: ref, date,
        description: `Cash on Hand collection moved out of Unassigned Receipts (${p.journalRef}, ${o.orderNumber})`,
        lines: [
          { accountCode: '111000', accountName: acctMeta('111000')?.name || 'Cash on Hand', debit: amt, credit: 0 },
          { accountCode: '118000', accountName: acctMeta('118000')?.name || 'Unassigned Receipts', debit: 0, credit: amt },
        ],
        totalDebit: amt, totalCredit: amt,
      });
      moved++; total += amt;
    }
  }
  // Expenses paid "Cash on Hand": their entry does not say how they were paid,
  // but each one logged an "unmapped tender" warning naming the method, a
  // moment before the entry was made. Pair each warning with the expense
  // entry that put money against 118000 straight after it.
  const AuditLog = mongoose.model('AuditLog');
  const warns = await AuditLog.find({ action: 'unmappedTender', targetReference: 'Cash on Hand', 'details.after.context': 'expense' }, { timestamp: 1 }).sort({ timestamp: 1 }).lean();
  if (warns.length) {
    const exps = await JournalEntry.find({ reference: /^EXP/, 'lines.accountCode': '118000' }, { reference: 1, date: 1, createdAt: 1, lines: 1 }).sort({ createdAt: 1 }).lean();
    const used = new Set();
    for (const w of warns) {
      const at = new Date(w.timestamp).getTime();
      const je = exps.find(e => !used.has(e.reference) && e.createdAt && new Date(e.createdAt).getTime() >= at - 1000 && new Date(e.createdAt).getTime() - at <= 60000);
      if (!je) continue;
      used.add(je.reference);
      const ref = `${je.reference}-RCL`;
      if (await JournalEntry.exists({ reference: ref })) continue;
      const amt = Math.round((je.lines || []).filter(l => l.accountCode === '118000').reduce((t, l) => t + (Number(l.credit) || 0) - (Number(l.debit) || 0), 0) * 100) / 100;
      if (!(amt > 0)) continue;
      const date = (await periodLockFor(new Date(je.date))) ? new Date() : je.date;
      await JournalEntry.create({
        reference: ref, date,
        description: `Cash on Hand expense moved out of Unassigned Receipts (${je.reference})`,
        lines: [
          { accountCode: '118000', accountName: acctMeta('118000')?.name || 'Unassigned Receipts', debit: amt, credit: 0 },
          { accountCode: '111000', accountName: acctMeta('111000')?.name || 'Cash on Hand', debit: 0, credit: amt },
        ],
        totalDebit: amt, totalCredit: amt,
      });
      moved++; total -= amt;
    }
  }
  if (moved) log.info(`✅ Moved ${moved} Cash on Hand collection(s)/expense(s), net ₱${total.toFixed(2)}, from Unassigned Receipts to Cash on Hand`);
  return { moved, total: Math.round(total * 100) / 100 };
}

const runStartupTasks = async () => {
    log.info('Connected to MongoDB Atlas');
    // The business's own clock drives every day boundary - report ranges, the
    // EOD lock, the midnight close. A setting rather than an env var, so a shop
    // can move or open abroad without a redeploy; the server's own timezone no
    // longer decides when a day ends.
    try {
      const row = await Settings.findOne({ key: 'businessTimeZone' }).lean();
      const zone = setBusinessTimeZone(row?.value || DEFAULT_BUSINESS_TZ);
      log.info({ timeZone: zone }, 'Business day boundaries use this timezone (Settings > Time zone)');
    } catch { /* never let a clock check stop the server booting */ }

    // Build the indexes the reports depend on. Mongoose creates them lazily,
    // which means an existing deployment upgrading to this version would keep
    // scanning whole collections until something happened to touch each model.
    // createIndexes (not syncIndexes) is additive - it never drops an index
    // somebody added by hand. Failures are logged, not fatal: a slow report is
    // better than a server that will not start.
    (async () => {
      for (const name of ['JournalEntry', 'AuditLog', 'Order', 'StockCard', 'Inventory', 'Bill', 'Budget', 'ManualJournal', 'Attachment', 'LeaveRequest', 'OvertimeRequest']) {
        try { await mongoose.model(name).createIndexes(); }
        catch (e) { log.warn({ err: e, model: name }, 'Index build failed - reports on this collection may be slow'); }
      }
    })();
    try {
      const adminCount = await User.countDocuments();
      if (adminCount === 0) {
        const defaultPass = process.env.ADMIN_PASS || 'ChangeMe@2026!';
        const hashedPassword = await bcrypt.hash(defaultPass, BCRYPT_ROUNDS);
        const userCode = 'ADN-A0001';
        await User.create({ userCode, name: 'Super Admin', password: hashedPassword, role: 'superadmin' });
        log.info(`✅ Default Superadmin seeded: Code [${userCode}]`);
      }
      // Backfill: any legacy "Super Admin" user without a role gets `superadmin` set
      const backfill = await User.updateMany(
        { name: 'Super Admin', $or: [{ role: { $exists: false } }, { role: null }, { role: '' }] },
        { $set: { role: 'superadmin' } }
      );
      if (backfill.modifiedCount > 0) log.info(`✅ Backfilled role=superadmin on ${backfill.modifiedCount} legacy admin doc(s)`);

      // ── ONE-TIME businessType BACKFILL ──────────────────────────────────
      // Stamps every legacy Order/Product/Inventory/Category doc that lacks
      // a businessType with the current env BUSINESS_TYPE. After this runs
      // we can safely read-filter every list endpoint by businessType.
      const bfFilter = { $or: [{ businessType: { $exists: false } }, { businessType: null }, { businessType: '' }] };
      const [bO, bP, bI, bC] = await Promise.all([
        Order.updateMany(bfFilter, { $set: { businessType: BUSINESS_TYPE } }),
        Product.updateMany(bfFilter, { $set: { businessType: BUSINESS_TYPE } }),
        Inventory.updateMany(bfFilter, { $set: { businessType: BUSINESS_TYPE } }),
        Category.updateMany(bfFilter, { $set: { businessType: BUSINESS_TYPE } }),
      ]);
      const stampedTotal = (bO.modifiedCount || 0) + (bP.modifiedCount || 0) + (bI.modifiedCount || 0) + (bC.modifiedCount || 0);
      if (stampedTotal > 0) log.info(`✅ Stamped businessType=${BUSINESS_TYPE} on ${stampedTotal} legacy doc(s) - Orders:${bO.modifiedCount} Products:${bP.modifiedCount} Inventory:${bI.modifiedCount} Categories:${bC.modifiedCount}`);

      await migrateHubClearingAccount();
      try { await moveCashOnHandOutOfUnassigned(); } catch (e) { log.warn({ err: e }, 'Could not move Cash on Hand collections out of Unassigned Receipts'); }
    } catch (err) {
      log.error({ err }, 'Seeding error');
    }

    // ── DEFAULT TENANT SEED + tenantId BACKFILL (multi-tenancy Phase 1) ────
    // Idempotent: ensure a "default" tenant exists, then stamp every tenant-scoped
    // doc that lacks a tenantId with it. Additive only - no query behavior changes.
    try {
      let defaultTenant = await Tenant.findOne({ slug: 'default' });
      if (!defaultTenant) {
        defaultTenant = await Tenant.create({
          name: process.env.BUSINESS_NAME || 'Default Tenant',
          slug: 'default',
          businessType: BUSINESS_TYPE,
        });
        log.info(`✅ Default tenant seeded: ${defaultTenant._id}`);
      }
      const tFilter = { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] };
      const [tO, tP, tI, tC, tU] = await Promise.all([
        Order.updateMany(tFilter, { $set: { tenantId: defaultTenant._id } }),
        Product.updateMany(tFilter, { $set: { tenantId: defaultTenant._id } }),
        Inventory.updateMany(tFilter, { $set: { tenantId: defaultTenant._id } }),
        Category.updateMany(tFilter, { $set: { tenantId: defaultTenant._id } }),
        User.updateMany(tFilter, { $set: { tenantId: defaultTenant._id } }),
      ]);
      const tStamped = (tO.modifiedCount || 0) + (tP.modifiedCount || 0) + (tI.modifiedCount || 0) + (tC.modifiedCount || 0) + (tU.modifiedCount || 0);
      if (tStamped > 0) log.info(`✅ Backfilled tenantId on ${tStamped} doc(s) - Orders:${tO.modifiedCount} Products:${tP.modifiedCount} Inventory:${tI.modifiedCount} Categories:${tC.modifiedCount} Users:${tU.modifiedCount}`);
    } catch (err) {
      log.error({ err }, 'Tenant seed/backfill error');
    }

    // ── REFUNDED-AMOUNT BACKFILL (one-time) ───────────────────────────────
    // Orders refunded before `refundedAmount` existed carry the credit only in
    // refundHistory, so every A/R view still read their full face value as
    // owed. Reconstructed here, once: EXCHANGE entries are skipped because an
    // exchange already adjusted the order's own total, and counting both would
    // credit it twice. Idempotent - it only touches orders that have no figure.
    try {
      const needing = await Order.find(
        { refundedAmount: { $in: [null, 0] }, 'refundHistory.0': { $exists: true } },
        { refundHistory: 1, total: 1 },
      ).lean();
      let healed = 0;
      for (const o of needing) {
        const credited = (o.refundHistory || [])
          .filter(r => !String(r.reason || '').startsWith('EXCHANGE:'))
          .reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
        // Never more than the sale itself was worth.
        const amount = Math.min(Math.round(credited * 100) / 100, Number(o.total) || 0);
        if (amount > 0.005) {
          await Order.updateOne({ _id: o._id }, { $set: { refundedAmount: amount } });
          healed++;
        }
      }
      if (healed > 0) log.info(`✅ Backfilled refundedAmount on ${healed} refunded order(s)`);
    } catch (err) {
      log.error({ err }, 'Refunded-amount backfill error');
    }

    // ── INPUT-VAT-CLAIMED BACKFILL (one-time) ─────────────────────────────
    // Deliveries received before `inputVatClaimed` existed did not record
    // whether their VAT was taken as a creditable input. Returning goods from
    // one would then hand back the goods and the payable but NOT the input VAT,
    // leaving the business claiming a credit on stock it no longer holds.
    //
    // The ledger already knows: a receipt that claimed it posted a 170300 line,
    // and every receipt entry names the PO it belongs to. Reconstructed from
    // that here, once. Idempotent - it only sets the flag, never clears one.
    try {
      const vatReceipts = await JournalEntry.find(
        { 'lines.accountCode': '170300' },
        { description: 1 },
      ).lean();
      // The document number the entry names, e.g. "PO-2026-000031". Matched
      // loosely on shape rather than on a fixed prefix, because the prefix each
      // series prints under is configurable.
      const DOC_NO = /\b[A-Z][A-Z0-9/-]{0,11}-\d{4}-\d{6}\b/g;
      const claimed = new Set();
      for (const je of vatReceipts) {
        for (const m of String(je.description || '').matchAll(DOC_NO)) claimed.add(m[0]);
      }
      if (claimed.size > 0) {
        const res = await PurchaseOrder.updateMany(
          { poNumber: { $in: [...claimed] }, inputVatClaimed: { $ne: true } },
          { $set: { inputVatClaimed: true } },
        );
        if (res.modifiedCount > 0) log.info(`✅ Backfilled inputVatClaimed on ${res.modifiedCount} received PO(s)`);
      }
    } catch (err) {
      log.error({ err }, 'Input-VAT-claimed backfill error');
    }

    // ── PAYMENT-METHOD SUB-ACCOUNT SEEDING ────────────────────────────────
    // Own try block so an earlier failure can't silently skip this step.
    // For each method, take the preferred code; if it's taken (e.g. user
    // already added a custom account there), pick the next free child code
    // under the same parent so the method still gets its own GL bucket.
    try {
      const SEED_SUB_ACCOUNTS = [
        { name: 'GCash',           parent: '113000', preferred: '113001' },
        { name: 'Maya',            parent: '113000', preferred: '113002' },
        { name: 'Maribank',        parent: '113000', preferred: '113003' },
        { name: 'Other E-Wallet',  parent: '113000', preferred: '113004' },
        { name: 'QR',              parent: '113000', preferred: '113005' },
        { name: 'Bank Transfer',   parent: '112000', preferred: '112001' },
        { name: 'Foodpanda',       parent: '120000', preferred: '120001' },
        { name: 'Grab Delivery',   parent: '120000', preferred: '120002' },
        { name: 'Lalamove',        parent: '111000', preferred: '111001' },
        { name: 'Manual Delivery', parent: '111000', preferred: '111002' },
        { name: 'Pickup',          parent: '111000', preferred: '111003' },
      ];
      const nextFreeCodeUnder = async (parent) => {
        // parent is a 6-digit canonical code like '113000'. Children share the
        // first 3 digits + a 3-digit sequence. Scan 001..999 for an unused one.
        const base = String(parent).slice(0, 3);
        const taken = new Set([
          ...Object.keys(ACCOUNTS),
          ...(await Account.find({ code: { $regex: `^${base}` } }, { code: 1 }).lean()).map(a => a.code),
        ]);
        for (let i = 1; i <= 999; i++) {
          const cand = base + String(i).padStart(3, '0');
          if (!taken.has(cand)) return cand;
        }
        return null;
      };

      const PM_DEFAULTS = {};
      let seededAccts = 0;
      for (const s of SEED_SUB_ACCOUNTS) {
        const parentMeta = ACCOUNTS[s.parent];
        if (!parentMeta) continue;
        // If a sub-account with this NAME already exists under this parent
        // (regardless of code), reuse it for the routing default.
        const existsByName = await Account.findOne({ parent: s.parent, name: s.name }).lean();
        if (existsByName) { PM_DEFAULTS[s.name] = existsByName.code; continue; }
        // Otherwise take the preferred code if free, else next available.
        const existsByCode = await Account.findOne({ code: s.preferred }).lean();
        let codeToUse = existsByCode ? await nextFreeCodeUnder(s.parent) : s.preferred;
        if (!codeToUse) continue;
        // A setup import running at the same moment can take the code between
        // choosing it and creating it; choose again rather than fail.
        for (let attempt = 1; ; attempt++) {
          try {
            await Account.create({
              code: codeToUse, name: s.name, type: parentMeta.type, parent: s.parent,
              custom: true, normalBalance: /^[15679]/.test(codeToUse) ? 'Debit' : 'Credit',
            });
            break;
          } catch (err) {
            if (!(err?.code === 11000 && (err?.keyPattern?.code || /code_1/.test(String(err?.message)))) || attempt >= 5) throw err;
            codeToUse = await nextFreeCodeUnder(s.parent);
            if (!codeToUse) throw err;
          }
        }
        PM_DEFAULTS[s.name] = codeToUse;
        seededAccts++;
      }
      log.info(`✅ Payment-method sub-account seed complete - created ${seededAccts}, reused ${SEED_SUB_ACCOUNTS.length - seededAccts}.`);
      // Refresh COA cache so the new codes are immediately resolvable.
      await refreshCustomMeta();
      // Update the in-memory defaults so routing falls back to the granular
      // codes when no explicit override exists in the PaymentMethodMap.
      for (const [m, c] of Object.entries(PM_DEFAULTS)) {
        if (acctMeta(c)) DEFAULT_PAYMENT_ACCOUNT_MAP[m] = c;
      }
      await refreshPaymentMap();
    } catch (err) {
      log.error({ err }, 'Payment-method seed error');
    }

    // ── ONE-TIME COA MIGRATION (4-digit → 6-digit SAP codes) ──────────────────
    // Rewrites historical journal-entry line codes via CODE_MAP. Guarded by a
    // Settings flag so it runs exactly once.
    try {
      const done = await Settings.findOne({ key: 'coaV2Migrated' }).lean();
      if (!done) {
        let migrated = 0;
        for (const [oldC, newC] of Object.entries(CODE_MAP)) {
          const r = await withLedgerMaintenance(() => JournalEntry.updateMany(
            { 'lines.accountCode': oldC },
            { $set: { 'lines.$[el].accountCode': newC } },
            { arrayFilters: [{ 'el.accountCode': oldC }] }
          ));
          migrated += r.modifiedCount || 0;
        }
        await Settings.updateOne({ key: 'coaV2Migrated' }, { $set: { value: true } }, { upsert: true });
        log.info({ entriesTouched: migrated }, '✅ COA v2: migrated journal entry account codes 4-digit → 6-digit');
      }
    } catch (err) {
      log.error({ err }, 'COA migration error');
    }

    // Sync atomic Counters to the highest existing seq so new inserts never collide
    try {
      // Orders: ORD-YYYY-AXXXX
      const allOrders = await Order.find({}, { orderNumber: 1 }).lean();
      const orderPrefixMax = {};
      for (const o of allOrders) {
        const m = o.orderNumber?.match(/^(ORD-\d{4})-A(\d+)$/);
        if (m) orderPrefixMax[m[1]] = Math.max(orderPrefixMax[m[1]] || 0, parseInt(m[2], 10));
      }
      for (const [prefix, seq] of Object.entries(orderPrefixMax)) {
        await Counter.collection.updateOne({ _id: prefix }, { $max: { seq } }, { upsert: true });
      }

      // Users: ADN-AXXXX
      const allUsers = await User.find({}, { userCode: 1 }).lean();
      let maxUserSeq = 0;
      for (const u of allUsers) {
        const m = u.userCode?.match(/^ADN-A(\d+)$/);
        if (m) maxUserSeq = Math.max(maxUserSeq, parseInt(m[1], 10));
      }
      if (maxUserSeq > 0) await Counter.collection.updateOne({ _id: 'ADN' }, { $max: { seq: maxUserSeq } }, { upsert: true });

      // Products: XXX-AXXXX (variable category prefix)
      const allProducts = await Product.find({}, { productCode: 1 }).lean();
      const prodPrefixMax = {};
      for (const p of allProducts) {
        const m = p.productCode?.match(/^([A-Z]{3})-A(\d+)$/);
        if (m) prodPrefixMax[m[1]] = Math.max(prodPrefixMax[m[1]] || 0, parseInt(m[2], 10));
      }
      for (const [prefix, seq] of Object.entries(prodPrefixMax)) {
        await Counter.collection.updateOne({ _id: prefix }, { $max: { seq } }, { upsert: true });
      }

      // ── ONE-TIME MIGRATION: legacy CLT-AXXXX → CUS-1000-AXXXX ──────────────
      // Every ClientAccount is a real client (walk-ins never get one - see
      // WALK_IN_CUSTOMER_CODE). Renumber any surviving CLT- codes into the standard
      // sequence, oldest account first, continuing after whatever CUS-1000 codes
      // already exist. Idempotent: once no CLT- codes remain, this is a no-op.
      const legacyClients = await ClientAccount.find({ clientCode: /^CLT-A\d+$/ }, { clientCode: 1 }).sort({ createdAt: 1 }).lean();
      if (legacyClients.length) {
        const existingCus = await ClientAccount.find({ clientCode: /^CUS-1000-A\d+$/ }, { clientCode: 1 }).lean();
        let seq = 1; // A0001 stays reserved for walk-in - never reissue it
        for (const c of existingCus) {
          const m = c.clientCode.match(/^CUS-1000-A(\d+)$/);
          if (m) seq = Math.max(seq, parseInt(m[1], 10));
        }
        for (const c of legacyClients) {
          seq += 1;
          const newCode = `CUS-1000-A${String(seq).padStart(4, '0')}`;
          await ClientAccount.updateOne({ _id: c._id }, { $set: { clientCode: newCode } });
        }
        log.info(`✅ Migrated ${legacyClients.length} legacy CLT- client code(s) to CUS-1000- format`);
      }

      // Client accounts (customer ID): CUS-1000-AXXXX is the standard format.
      const allClients = await ClientAccount.find({}, { clientCode: 1 }).lean();
      let maxClientSeq = 0;
      for (const c of allClients) {
        const m = c.clientCode?.match(/^CUS-1000-A(\d+)$/);
        if (m) maxClientSeq = Math.max(maxClientSeq, parseInt(m[1], 10));
      }
      if (maxClientSeq > 0) await Counter.collection.updateOne({ _id: 'CUS-1000' }, { $max: { seq: maxClientSeq } }, { upsert: true });
      // A0001 is reserved for walk-in/guest sales (WALK_IN_CUSTOMER_CODE) - never
      // issued to a real signup. Floor the counter at 1 so the next real
      // generateNextSequence() call always lands on A0002 or higher.
      await Counter.collection.updateOne({ _id: 'CUS-1000' }, { $max: { seq: 1 } }, { upsert: true });

      log.info('Counters synced from existing data');
    } catch (err) {
      log.error({ err }, 'Counter sync error');
    }

    // Seed the business's actual job titles as custom roles (idempotent - only
    // creates whichever of these don't already exist by name, never touches one
    // that's already there, so re-running this on every boot is safe even after
    // someone's edited these in the Access Roles UI). Chosen for a logistics
    // operation that also runs a café counter: Logistics/Office split the
    // warehouse-vs-back-office work, Barista/Head Barista are the counter
    // staff, Admin is the full-ops role.
    try {
      const wantedRoles = [
        { name: 'Logistics',    permissions: ['inventory.view', 'inventory.manage', 'inventory.waste', 'inventory.count', 'procurement.view', 'orders.view', 'requisitions.view'] },
        { name: 'Office',       permissions: ['orders.view', 'orders.manage', 'procurement.view', 'procurement.manage', 'accounting.view', 'requisitions.view', 'reports.view', 'analytics.view'] },
        { name: 'Admin',        permissions: ['pos.use', 'orders.view', 'orders.manage', 'orders.delete', 'orders.comp', 'inventory.view', 'inventory.manage', 'inventory.delete', 'inventory.waste', 'inventory.count', 'products.view', 'products.manage', 'procurement.view', 'procurement.manage', 'procurement.delete', 'accounting.view', 'requisitions.view', 'requisitions.approve', 'reports.view', 'analytics.view', 'audit.view', 'scheduling.manage', 'settings.manage'] },
        { name: 'Barista',      permissions: ['pos.use', 'orders.view', 'orders.comp', 'inventory.view', 'inventory.waste', 'inventory.count', 'products.view'] },
        { name: 'Head Barista', permissions: ['pos.use', 'orders.view', 'orders.manage', 'orders.comp', 'inventory.view', 'inventory.manage', 'inventory.waste', 'inventory.count', 'products.view', 'requisitions.view'] },
      ];
      for (const r of wantedRoles) {
        const exists = await Role.findOne({ name: { $regex: `^${escapeRegex(r.name)}$`, $options: 'i' } }).lean();
        if (!exists) { await Role.create(r); log.info(`✅ Seeded role: ${r.name}`); }
      }
    } catch (err) {
      log.error({ err }, 'Role seed error');
    }

    // Once: give every stored role and per-person list the floor permissions
    // (waste, count, comp) its holders could already use - see authz.js.
    try {
      const done = await Settings.findOne({ key: 'permsFloorActionsV1' }).lean();
      if (!done) {
        for (const r of await Role.find().lean()) {
          const next = withFloorActions(r.permissions || []);
          if (next.length !== (r.permissions || []).length) await Role.updateOne({ _id: r._id }, { $set: { permissions: next } });
        }
        for (const u of await User.find({ 'permissions.0': { $exists: true } }, { permissions: 1 }).lean()) {
          const next = withFloorActions(u.permissions);
          if (next.length !== u.permissions.length) await User.updateOne({ _id: u._id }, { $set: { permissions: next } });
        }
        await Settings.findOneAndUpdate({ key: 'permsFloorActionsV1' }, { key: 'permsFloorActionsV1', value: true }, { upsert: true });
        log.info('✅ Floor-action permissions added to existing roles and users');
      }
    } catch (err) {
      log.error({ err }, 'Floor-action permission migration failed');
    }

    // Once: seal the sensitive fields written before they were encrypted
    // (lib/fieldCrypt.js). Straight through the driver, value by value, so
    // nothing else on the documents changes. Values already sealed are skipped.
    try {
      const done = await Settings.findOne({ key: 'sealSensitiveFieldsV1' }).lean();
      if (!done) {
        const sealAll = async (collection, fields) => {
          const coll = mongoose.connection.db.collection(collection);
          const or = fields.map((f) => ({ [f]: { $type: 'string', $not: /^v1\./, $ne: '' } }));
          let n = 0;
          for await (const d of coll.find({ $or: or }, { projection: Object.fromEntries(fields.map((f) => [f, 1])) })) {
            const set = {};
            for (const f of fields) if (typeof d[f] === 'string' && d[f] && !d[f].startsWith('v1.')) set[f] = encryptValue(d[f]);
            if (Object.keys(set).length) { await coll.updateOne({ _id: d._id }, { $set: set }); n++; }
          }
          return n;
        };
        const users = await sealAll(User.collection.collectionName, ['sssNumber', 'philhealthNumber', 'pagibigNumber', 'tin', 'totpSecret']);
        const orders = await sealAll(mongoose.model('Order').collection.collectionName, ['scPwdIdNumber']);
        await Settings.findOneAndUpdate({ key: 'sealSensitiveFieldsV1' }, { key: 'sealSensitiveFieldsV1', value: true }, { upsert: true });
        log.info({ users, orders }, '✅ Sensitive personal fields sealed at rest');
      }
    } catch (err) {
      log.error({ err }, 'Sealing sensitive fields failed - they stay readable as before; will retry next start');
    }

    // Once: sales paid by Stock Transfer before they were booked apart get
    // the same transfer booking now (lib/stockTransfer.js) - stock at cost to
    // Hub Transfer Clearing, their sales revenue and cost of sales undone.
    // Safe to run again: an order already booked is left as it is.
    // Once: Due from Affiliates first shared 170300 with Input VAT. Its lines
    // carry their own name, so they move to 170400 without touching the VAT.
    try {
      const done = await Settings.findOne({ key: 'dueFromCodeV1' }).lean();
      if (!done) {
        // The ledger is append-only: one entry moves what transfers booked to
        // 170300 (lines named Due from Affiliates) over to 170400.
        const JE = mongoose.model('JournalEntry');
        const [agg] = await JE.aggregate([{ $unwind: '$lines' }, { $match: { 'lines.accountCode': '170300', 'lines.accountName': 'Due from Affiliates / Branches' } },
          { $group: { _id: null, d: { $sum: { $ifNull: ['$lines.debit', 0] } }, c: { $sum: { $ifNull: ['$lines.credit', 0] } }, n: { $sum: 1 } } }]);
        const net = Math.round(((agg?.d || 0) - (agg?.c || 0)) * 100) / 100;
        if (Math.abs(net) > 0.004) {
          const due = { accountCode: '170400', accountName: 'Due from Affiliates / Branches' }, vat = { accountCode: '170300', accountName: 'Input VAT (Creditable)' };
          const amt = Math.abs(net);
          await JE.create({ date: new Date(), reference: 'DUEFROM-RECLASS-170400', totalDebit: amt, totalCredit: amt,
            description: 'Stock transfers owed by branches: moved from 170300 (shared with Input VAT) to Due from Affiliates / Branches 170400',
            lines: net > 0 ? [{ ...due, debit: amt, credit: 0 }, { ...vat, debit: 0, credit: amt }] : [{ ...vat, debit: amt, credit: 0 }, { ...due, debit: 0, credit: amt }] });
        }
        const r2 = await Order.updateMany({ arAccount: '170300' }, { $set: { arAccount: '170400' } });
        await Settings.findOneAndUpdate({ key: 'dueFromCodeV1' }, { key: 'dueFromCodeV1', value: { moved: net, lines: agg?.n || 0, orders: r2.modifiedCount, at: new Date() } }, { upsert: true });
        log.info({ moved: net, orders: r2.modifiedCount }, '✅ Due from Affiliates moved off Input VAT to 170400');
      }
    } catch (err) {
      log.error({ err }, 'Moving Due from Affiliates to 170400 failed - will retry next start');
    }

    try {
      const done = await Settings.findOne({ key: 'transferBookingV3' }).lean();
      if (!done) {
        const { syncTransferBooking, transferOrderFilter } = await import('./lib/stockTransfer.js');
        const past = await Order.find({ status: 'Completed', isComplimentary: { $ne: true }, ...transferOrderFilter() }, { orderNumber: 1, status: 1, paymentMethod: 1, payments: 1 }).lean();
        let booked = 0;
        for (const o of past) if (await syncTransferBooking(o)) booked += 1;
        await Settings.findOneAndUpdate({ key: 'transferBookingV3' }, { key: 'transferBookingV3', value: { booked, at: new Date() } }, { upsert: true });
        log.info({ booked, checked: past.length }, '✅ Past stock transfers booked apart from sales');
      }
    } catch (err) {
      log.error({ err }, 'Booking past stock transfers apart failed - they stay booked as sales; will retry next start');
    }

    // Once: names and typed text already stored, into capitals (lib/caps.js).
    // Straight through the driver with an update pipeline - no document is
    // loaded, nothing else on it changes. Journal entries are left as written.
    try {
      // Off until every name match is checked against capitals (CAPS_TEXT=on).
      const done = CAPS_TEXT_ON ? await Settings.findOne({ key: 'capsTextV1' }).lean() : true;
      if (!done) {
        const changed = await capsExisting(mongoose);
        await Settings.findOneAndUpdate({ key: 'capsTextV1' }, { key: 'capsTextV1', value: true }, { upsert: true });
        log.info({ changed }, '✅ Names and typed text converted to capitals');
      }
    } catch (err) {
      log.error({ err }, 'Converting names to capitals failed - they stay as they were; will retry next start');
    }

    // Once: the government numbers in payroll run snapshots, sealed like the
    // staff profile they were copied from (2026-11 audit, M76).
    try {
      const done = await Settings.findOne({ key: 'sealPayrollSnapshotsV1' }).lean();
      if (!done) {
        const GOV = ['sssNumber', 'philhealthNumber', 'pagibigNumber', 'tin'];
        const coll = mongoose.model('PayrollRun').collection;
        let runs = 0;
        for await (const run of coll.find({}, { projection: { lines: 1 } })) {
          let changed = false;
          const lines = (run.lines || []).map((l) => {
            const next = { ...l };
            for (const f of GOV) if (typeof l[f] === 'string' && l[f] && !l[f].startsWith('v1.')) { next[f] = encryptValue(l[f]); changed = true; }
            return next;
          });
          if (changed) { await coll.updateOne({ _id: run._id }, { $set: { lines } }); runs++; }
        }
        await Settings.findOneAndUpdate({ key: 'sealPayrollSnapshotsV1' }, { key: 'sealPayrollSnapshotsV1', value: true }, { upsert: true });
        log.info({ runs }, '✅ Payroll run snapshots sealed at rest');
      }
    } catch (err) {
      log.error({ err }, 'Sealing payroll snapshots failed - they stay readable as before; will retry next start');
    }

    // Once: orders.override (price changes, manual discounts and comps at the
    // till) goes to every stored role and person who could already void or
    // approve prices. Everyone else now needs an approver's PIN for those.
    try {
      const done = await Settings.findOne({ key: 'permsOrderOverrideV1' }).lean();
      if (!done) {
        for (const r of await Role.find().lean()) {
          const next = withOrderOverride(r.permissions || []);
          if (next.length !== (r.permissions || []).length) await Role.updateOne({ _id: r._id }, { $set: { permissions: next } });
        }
        for (const u of await User.find({ 'permissions.0': { $exists: true } }, { permissions: 1 }).lean()) {
          const next = withOrderOverride(u.permissions);
          if (next.length !== u.permissions.length) await User.updateOne({ _id: u._id }, { $set: { permissions: next } });
        }
        await Settings.findOneAndUpdate({ key: 'permsOrderOverrideV1' }, { key: 'permsOrderOverrideV1', value: true }, { upsert: true });
        log.info('✅ orders.override given to existing roles and users who can void or approve prices');
      }
    } catch (err) {
      log.error({ err }, 'orders.override permission migration failed');
    }

    // Once: backdated sales "On Account" were booked to Accounts Payable - post
    // the correcting entries that move them to Accounts Receivable.
    try {
      const done = await Settings.findOne({ key: 'backdateOnAccountFixV1' }).lean();
      if (!done) {
        const fixed = await repairBackdatedSalesOnPayables(mongoose);
        await Settings.findOneAndUpdate({ key: 'backdateOnAccountFixV1' }, { key: 'backdateOnAccountFixV1', value: true }, { upsert: true });
        if (fixed.length) log.info({ count: fixed.length, total: fixed.reduce((s, f) => s + f.amount, 0) }, '✅ Backdated On Account sales moved from Accounts Payable to Receivable');
      }
    } catch (err) {
      log.error({ err }, 'Backdated On Account repair failed');
    }
    // Backdated sales from before paidAtSale was kept (or restored from a backup):
    // the ones already paid leave Accounts Receivable. Marks only; posts nothing.
    try {
      const n = await markPaidAtSale(mongoose, { businessType: BUSINESS_TYPE });
      if (n) log.info({ count: n }, '✅ Backdated sales already paid taken off Accounts Receivable');
    } catch (err) {
      log.error({ err }, 'Marking backdated sales already paid failed');
    }

    // Once: client and supplier names saved before they were kept in capitals.
    try {
      const done = await Settings.findOne({ key: 'partyNamesUpperV1' }).lean();
      if (!done) {
        const changed = await uppercasePartyNames(mongoose);
        await Settings.findOneAndUpdate({ key: 'partyNamesUpperV1' }, { key: 'partyNamesUpperV1', value: true }, { upsert: true });
        log.info({ changed }, '✅ Client and supplier names converted to capitals');
      }
    } catch (err) {
      log.error({ err }, 'Party-name capitals migration failed');
    }

    // Once: Payroll, Fixed Assets and Bank Reconciliation got their own
    // permissions. Whoever could use them through accounting keeps them.
    try {
      const done = await Settings.findOne({ key: 'permsSplitScreensV1' }).lean();
      if (!done) {
        for (const r of await Role.find().lean()) {
          const next = withSplitScreens(r.permissions || []);
          if (next.length !== (r.permissions || []).length) await Role.updateOne({ _id: r._id }, { $set: { permissions: next } });
        }
        for (const u of await User.find({ 'permissions.0': { $exists: true } }, { permissions: 1 }).lean()) {
          const next = withSplitScreens(u.permissions);
          if (next.length !== u.permissions.length) await User.updateOne({ _id: u._id }, { $set: { permissions: next } });
        }
        await Settings.findOneAndUpdate({ key: 'permsSplitScreensV1' }, { key: 'permsSplitScreensV1', value: true }, { upsert: true });
        log.info('✅ Payroll / fixed-asset / bank-rec permissions given to existing accounting holders');
      }
    } catch (err) {
      log.error({ err }, 'Split-screen permission migration failed');
    }

    // Once: the Owner role, ready to give to an account. An ordinary role from
    // here on - the superadmin can change what it holds, or delete it.
    try {
      const done = await Settings.findOne({ key: 'ownerRoleSeedV1' }).lean();
      if (!done) {
        const { OWNER_ROLE_NAME, OWNER_ROLE_PERMISSIONS } = await import('./lib/authz.js');
        if (!(await Role.exists({ name: { $regex: `^${OWNER_ROLE_NAME}$`, $options: 'i' } }))) {
          await Role.create({ name: OWNER_ROLE_NAME, permissions: OWNER_ROLE_PERMISSIONS });
          log.info('✅ Owner role created');
        }
        await Settings.findOneAndUpdate({ key: 'ownerRoleSeedV1' }, { key: 'ownerRoleSeedV1', value: true }, { upsert: true });
      }
      // Once: the ready-made job roles (lib/authz.js ROLE_PRESETS). A name
      // already taken by a role made by hand is left alone.
      if (!(await Settings.findOne({ key: 'rolePresetsSeedV1' }).lean())) {
        const { ROLE_PRESETS } = await import('./lib/authz.js');
        for (const r of ROLE_PRESETS) {
          const esc = r.name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
          if (!(await Role.exists({ name: { $regex: `^${esc}$`, $options: 'i' } }))) await Role.create({ name: r.name, permissions: r.permissions });
        }
        await Settings.findOneAndUpdate({ key: 'rolePresetsSeedV1' }, { key: 'rolePresetsSeedV1', value: true }, { upsert: true });
        await refreshCustomRolePerms();
        log.info('✅ Job roles created');
      }
      // Once: an SRP tier (each item's SRP from stock), and every client not
      // in any tier yet put on it. Clients already in a tier keep theirs.
      if (!(await Settings.findOne({ key: 'srpTierSeedV1' }).lean())) {
        const PriceTier = mongoose.model('PriceTier');
        const ClientAccount = mongoose.model('ClientAccount');
        let srp = await PriceTier.findOne({ businessType: BUSINESS_TYPE, pricingMode: 'srp' }).lean();
        if (!srp && !(await PriceTier.exists({ businessType: BUSINESS_TYPE, name: { $regex: '^SRP Price$', $options: 'i' } }))) {
          srp = (await PriceTier.create({ businessType: BUSINESS_TYPE, name: 'SRP Price', pricingMode: 'srp', percent: 0 })).toObject();
        }
        if (srp) {
          const names = (await PriceTier.find({ businessType: BUSINESS_TYPE }, { name: 1 }).lean()).map((t) => t.name);
          const r = await ClientAccount.updateMany({ segments: { $nin: names } }, { $addToSet: { segments: srp.name } });
          log.info(`✅ SRP tier ready; ${r.modifiedCount} client(s) put on it`);
        }
        await Settings.findOneAndUpdate({ key: 'srpTierSeedV1' }, { key: 'srpTierSeedV1', value: true }, { upsert: true });
      }
    } catch (err) {
      log.error({ err }, 'Owner role seed failed');
    }

    // Once: spending from a revolving fund became a permission. Custom roles
    // and per-person lists that already see the books keep it; everyone else
    // files a slip from now on.
    try {
      const done = await Settings.findOne({ key: 'permsFundsSpendV1' }).lean();
      if (!done) {
        const add = (list) => [...new Set([...(list || []), 'funds.spend'])];
        const ownerName = (await import('./lib/authz.js')).OWNER_ROLE_NAME.toLowerCase();
        for (const r of await Role.find({ permissions: 'accounting.view' }).lean()) {
          if (String(r.name).toLowerCase() === ownerName) continue;
          await Role.updateOne({ _id: r._id }, { $set: { permissions: add(r.permissions) } });
        }
        for (const u of await User.find({ permissions: 'accounting.view' }, { permissions: 1 }).lean()) await User.updateOne({ _id: u._id }, { $set: { permissions: add(u.permissions) } });
        await Settings.findOneAndUpdate({ key: 'permsFundsSpendV1' }, { key: 'permsFundsSpendV1', value: true }, { upsert: true });
      }
    } catch (err) {
      log.error({ err }, 'Fund spend permission carry-over failed');
    }

    // Once: the Daily Sales Report page became two views of the Sales page.
    // Anyone who could open the old page and not the Sales page keeps their
    // access - they are given the Sales page in its place.
    try {
      const done = await Settings.findOne({ key: 'permsSalesPageMergeV1' }).lean();
      if (!done) {
        const OLD = 'screen.reports.salesline', NEW = 'screen.reports.salessummary';
        const merged = (list) => [...new Set(list.map(k => (k === OLD ? NEW : k)))];
        let changed = 0;
        for (const r of await Role.find({ permissions: OLD }).lean()) { await Role.updateOne({ _id: r._id }, { $set: { permissions: merged(r.permissions || []) } }); changed++; }
        for (const u of await User.find({ permissions: OLD }, { permissions: 1 }).lean()) { await User.updateOne({ _id: u._id }, { $set: { permissions: merged(u.permissions || []) } }); changed++; }
        await Settings.findOneAndUpdate({ key: 'permsSalesPageMergeV1' }, { key: 'permsSalesPageMergeV1', value: true }, { upsert: true });
        if (changed) log.info({ changed }, '✅ Daily Sales Report access carried over to the Sales page');
      }
    } catch (err) {
      log.error({ err }, 'Sales page permission merge failed');
    }

    // Once: products made for packed items sold a whole display unit per sale.
    try {
      const done = await Settings.findOne({ key: 'packRecipeFixV1' }).lean();
      if (!done) {
        const fixed = await repairPackRecipes();
        await Settings.findOneAndUpdate({ key: 'packRecipeFixV1' }, { key: 'packRecipeFixV1', value: true }, { upsert: true });
        if (fixed) log.info({ fixed }, '✅ Packed-item products now sell one pack per unit');
      }
    } catch (err) {
      log.error({ err }, 'Packed-item recipe repair failed');
    }

    // Once: every bill already here that did not come from a delivery counts
    // as carried in (the app could not tell them apart before), so the ones
    // imported so far keep their "+ Add PO no.".
    try {
      const done = await Settings.findOne({ key: 'billsImportedFlagV1' }).lean();
      if (!done) {
        const r = await Bill.updateMany({ source: { $ne: 'PO' }, imported: { $ne: true } }, { $set: { imported: true } });
        await Settings.findOneAndUpdate({ key: 'billsImportedFlagV1' }, { key: 'billsImportedFlagV1', value: true }, { upsert: true });
        if (r.modifiedCount) log.info({ bills: r.modifiedCount }, '✅ Existing bills marked as carried in');
      }
    } catch (err) {
      log.error({ err }, 'Marking carried-in bills failed');
    }

    // Once: orders closed by a link to a bill that was still pending reopen -
    // only a bill already in the books closes its order.
    try {
      const done = await Settings.findOne({ key: 'poLinkPendingReopenV1' }).lean();
      if (!done) {
        const { reopenOrdersClosedByPendingBills } = await import('./lib/billPoLink.js');
        const checked = await reopenOrdersClosedByPendingBills(mongoose);
        await Settings.findOneAndUpdate({ key: 'poLinkPendingReopenV1' }, { key: 'poLinkPendingReopenV1', value: true }, { upsert: true });
        if (checked) log.info({ checked }, '✅ Linked purchase orders re-checked against their bills');
      }
    } catch (err) {
      log.error({ err }, 'Linked purchase order re-check failed');
    }

    // Load custom-role → permissions into the authz resolver (function is hoisted).
    await refreshCustomRolePerms();
};

// Copies of the API take turns at the startup tasks (2026-11 audit, M46): the
// first runs the migrations; each later one waits, then runs the same tasks,
// whose migrations are already marked done - so it only loads its own caches
// (time zone, payment map, custom roles). Two copies never migrate at once.
const STARTUP_LOCK_MS = 15 * 60 * 1000;
const runStartupTasksInTurn = async () => {
  for (;;) {
    const r = await runExclusive('startup-tasks', STARTUP_LOCK_MS, runStartupTasks);
    if (r.ran) return r.value;
    log.info('Another copy is running the startup tasks - waiting for it');
    await waitForRelease('startup-tasks', { timeoutMs: STARTUP_LOCK_MS });
  }
};

// --- MONGODB CONNECTION (single connect) ---
// Lets lib/atomicRoute.js run a whole handler in one transaction: every query
// inside mongoose.connection.transaction() joins it without passing a session.
// Queries outside such a callback are unaffected.
mongoose.set('transactionAsyncLocalStorage', true);
mongoose.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 10000, // fail fast on an unreachable cluster instead of hanging
  socketTimeoutMS: 45000,
  maxPoolSize: 20,
})
  // The capped error collection has to be registered once the connection is up;
  // captureError() is a no-op until then, so early boot errors are simply not
  // recorded rather than crashing the process.
  .then(() => { initErrorLog(); return runStartupTasksInTurn(); })
  .then(() => { startupState = 'ready'; log.info('Startup tasks complete - accepting requests'); })
  .catch(err => {
    startupState = 'failed';
    console.error('❌ MongoDB Connection Error:', err);
    // Running on without a database only answers every request with an error
    // until someone notices. In production, exit and let Docker restart us.
    if (IS_PROD) process.exit(1);
  });

  // --- 🔒 NEW: JWT MIDDLEWARE 🔒 ---
  const verifyToken = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Unauthorized: No token provided' });
    }

    const token = authHeader.split(' ')[1];
    try {
      // Stage 1 - signature/expiry. A malformed/expired token throws here and never
      // reaches the audience/role logic below.
      const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      // Stage 2 - audience. A client-audience token must never satisfy the staff gate,
      // even before role checks. This makes every verifyToken route client-hostile by
      // default (defense-in-depth alongside requireStaff). aud beats role.
      if (decoded.aud === 'client') {
        return res.status(403).json({ success: false, message: 'Forbidden: client token not permitted here.' });
      }
      // Only a staff session token. Tokens minted before `aud` existed have long
      // expired (15 minutes), and anything else signed with this secret - an
      // approval token, say - skipped the revocation check below entirely.
      if (decoded.aud !== 'staff') {
        return res.status(401).json({ success: false, message: 'Unauthorized: Invalid or expired token' });
      }
      // Signed out on this device (see /api/auth/logout).
      if (accessTokenEnded(decoded)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: signed out' });
      }
      req.user = decoded; // Stage 3 (role allowlist) is enforced by requireStaff on staff routes.
      // Stage 4 - still current? A token minted before the user's last
      // privilege change is refused (401 -> the client refreshes). Staff
      // tokens only; client-portal tokens carry no version.
      if (decoded.aud === 'staff' && decoded._id) {
        return currentTokenVersion(decoded._id).then((tv) => {
          if ((decoded.tv || 0) < tv) {
            return res.status(401).json({ success: false, message: 'Unauthorized: permissions changed, please sign in again' });
          }
          next();
        }, (err) => {
          // Fail closed: if we cannot tell whether the token was revoked, it
          // does not get through.
          log.error({ err }, 'token version lookup failed');
          res.status(503).json({ success: false, message: 'Could not verify your session. Try again in a moment.' });
        });
      }
      next();
    } catch {
      // 401 (not 403) for an expired/invalid token so the client silently refreshes
      // and retries - otherwise an idle session shows "Forbidden" until manual reload.
      return res.status(401).json({ success: false, message: 'Unauthorized: Invalid or expired token' });
    }
  };

  // --- 🔒 CLIENT-PORTAL TOKEN GUARD 🔒 ---
  // Strict gate for the two client-scoped routes (/api/client/orders[...]). Requires a
  // valid signature AND aud:'client' AND role:'client' (see evaluateClientAccess). A
  // staff token, or a client token missing the aud claim, is rejected - clients
  // re-authenticate after deploy. Staff routes use verifyToken + requireStaff instead.
  // Is the account behind a client session still allowed in? A client token
  // lasts 8 hours and used to be believed for all of them: a client switched
  // off (a bad debt, say) went on placing orders on credit until it ran out,
  // and so did anyone holding a session from before a password reset. Staff
  // sessions are already checked this way (tokenVersion); this is the same
  // for clients.
  const clientSessionLive = async (decoded) => {
    const id = decoded?.clientId || decoded?._id;
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) return false;
    const c = await mongoose.model('ClientAccount').findById(id, { isActive: 1, sessionsValidFrom: 1 }).lean();
    if (!c || c.isActive === false) return false;
    // iat is whole seconds; a session from the same second as the reset is the new one.
    if (c.sessionsValidFrom && (Number(decoded.iat) || 0) * 1000 < new Date(c.sessionsValidFrom).getTime() - 1000) return false;
    return true;
  };

  const verifyClientToken = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'Unauthorized: No token provided' });
    }
    let decoded;
    try {
      decoded = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch {
      return res.status(401).json({ success: false, error: 'Unauthorized: Invalid or expired token' });
    }
    if (!evaluateClientAccess(decoded).ok) {
      return res.status(403).json({ success: false, error: 'Client session required.' });
    }
    try {
      if (!(await clientSessionLive(decoded))) return res.status(401).json({ success: false, error: 'This account can no longer sign in here. Please sign in again or contact the shop.' });
    } catch (err) {
      log.error({ err }, 'client session lookup failed');
      return res.status(503).json({ success: false, error: 'Could not verify your session. Try again in a moment.' });
    }
    req.user = decoded;
    return next();
  };

  // Hard-gate: role === 'superadmin' ONLY - never trust name strings.
  const requireSuperAdmin = (req, res, next) => {
    if (req.user?.role !== 'superadmin') {
      return res.status(403).json({ success: false, error: 'Forbidden: Superadmin role required.' });
    }
    next();
  };

  // Allows superadmin OR admin (e.g. for refund). Role match is case-insensitive.
  // NOTE: voids are governed by the orders.delete permission (see the void
  // route in features/orders.js), not by this role check.
  const requireSuperOrAdmin = (req, res, next) => {
    const role = String(req.user?.role || '').toLowerCase();
    if (role === 'superadmin' || role === 'admin') return next();
    return res.status(403).json({ success: false, error: 'Forbidden: Admin or Superadmin role required.' });
  };

  // Accepts valid JWT (staff/admin) OR active QR session (customer dine-in).
  const verifyOrderAuth = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      let decoded;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      } catch {
        // 401 so the client refreshes + retries instead of failing an expired session.
        return res.status(401).json({ success: false, error: 'Invalid or expired token.' });
      }
      // A signed token is not enough: it must be a real client-portal session
      // or a staff session, and a staff token revoked by a role/password
      // change (tokenVersion) is refused here exactly as verifyToken does -
      // otherwise a demoted or deleted person kept ringing sales for up to
      // 15 minutes.
      if (decoded.aud === 'client' || String(decoded.role || '').toLowerCase() === 'client') {
        if (!evaluateClientAccess(decoded).ok) return res.status(403).json({ success: false, error: 'Client session required.' });
        try {
          if (!(await clientSessionLive(decoded))) return res.status(401).json({ success: false, error: 'This account can no longer sign in here. Please sign in again or contact the shop.' });
        } catch (err) {
          log.error({ err }, 'client session lookup failed');
          return res.status(503).json({ success: false, error: 'Could not verify your session. Try again in a moment.' });
        }
        req.user = decoded;
        return next();
      }
      if (!evaluateStaffAccess(decoded).ok) return res.status(403).json({ success: false, error: 'Forbidden: staff access required.' });
      // The same staff-session rules as verifyToken: a staff audience, not
      // signed out, and current (tokenVersion).
      if (decoded.aud !== 'staff' || !decoded._id) return res.status(401).json({ success: false, error: 'Invalid or expired token.' });
      if (accessTokenEnded(decoded)) return res.status(401).json({ success: false, error: 'Signed out.' });
      if (decoded._id) {
        try {
          const tv = await currentTokenVersion(decoded._id);
          if ((decoded.tv || 0) < tv) return res.status(401).json({ success: false, error: 'Unauthorized: permissions changed, please sign in again' });
        } catch (err) {
          log.error({ err }, 'token version lookup failed');
          return res.status(503).json({ success: false, error: 'Could not verify your session. Try again in a moment.' });
        }
      }
      req.user = decoded;
      return next();
    }
    const { sessionId, table } = req.body;
    if (sessionId && table && !['Takeout', 'Grab Delivery', 'Foodpanda', 'Manual Delivery'].includes(table)) {
      const qrSession = await QRSession.findOne({ sessionId, table, isActive: true });
      if (qrSession && new Date() < qrSession.expiresAt) {
        req.qrSession = qrSession;
        return next();
      }
      return res.status(401).json({ success: false, error: 'QR session expired or invalid. Please scan again.' });
    }
    return res.status(401).json({ success: false, error: 'Unauthorized: provide a staff token or a valid QR session.' });
  };

const {
  Settings, Order, Product, Category, Tenant, QRSession,
  CategorySchema, ModifierGroupSchema, ModifierGroup, SettingsSchema, TenantSchema, tenantSchema,
  AddOnSchema, AddOn, ProductSchema, ComboSchema, Combo, SaleSchema,
  Sale, OrderSchema, QRSessionSchema,
} = defineCatalogModels({ BUSINESS_TYPE });

// --- NEW ERP SCHEMAS ---
const InventorySchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  // Multi-tenancy (Phase 1): every tenant-scoped doc carries a tenantId. Backfilled
  // to the default tenant on boot. Query-scoping/auth wiring lands in Phase 2.
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  itemCode: String,
  itemName: String,
  // Organisational tags (both optional, free-form strings matching a StorageLocation
  // / StockCategory `name`). stockLocation = where the physical stock sits (a branch,
  // warehouse, or store room); stockCategory = the grouping used for the auto item-code
  // prefix (#9) and inventory filtering. Empty = untagged.
  stockLocation: { type: String, default: '', index: true },
  stockCategory: { type: String, default: '', index: true },
  stockQty: { type: Number, default: 0 },           // ALWAYS stored in base unit (g/ml/pcs) for recipe precision
  // Held for a named client and not sellable to anyone else (see the Reservation
  // model below). Always in base units, like stockQty. Available to sell is
  // stockQty - reservedQty; the reserving client's own order releases its hold
  // before it deducts, so a reservation never blocks the sale it was made for.
  reservedQty: { type: Number, default: 0 },
  unit: String,                                       // base unit: 'g', 'ml', 'pcs'
  unitCost: { type: Number, default: 0 },             // ALWAYS per base unit (e.g. P0.07/ml when 1L costs P70)
  lowStockThreshold: { type: Number, default: 0 },
  // Take-out packaging: a cup, lid, straw or bag that only leaves the shelf
  // when the drink leaves the shop. A dine-in order served in the bar's own
  // cups (Order.useBarCups) skips these when it is completed - see the stock
  // engine in orders.js - and takes them later only if it is made take-out.
  takeoutPackaging: { type: Boolean, default: false },
  // Display layer - what operators see (kg / L / pcs). storage stays in base units for recipe precision.
  displayUnit:     { type: String, default: '' },     // 'L', 'kg', 'pcs', 'g', 'ml' - falls back to `unit` when empty
  unitMultiplier:  { type: Number, default: 1 },      // base units per displayUnit (1 for g/ml/pcs; 1000 for L/kg)
  // Per-qty (pack) size, in displayUnit - how much ONE purchased unit/pack holds,
  // e.g. 1 for "Milk 1L", 0.25 for "Filter 250G". Distinct from unitMultiplier
  // (the fixed kg/L↔g/ml conversion factor): this is the SKU's own package size,
  // parsed from the item name on import or entered manually. null = not tracked.
  packSize:        { type: Number, default: null },
  // How this item is MADE, when it is made here rather than bought: Spanish
  // milk from fresh milk and condensed milk, cold brew from beans and water.
  // Quantities are in base units and make `recipeYield` base units of this
  // item, so a batch of any size is the recipe scaled by batch / yield.
  // Having one is what marks an item as a finished good. Saved from the
  // Production tab the first time a batch is filed, so the next batch is a
  // matter of picking the item and saying how much.
  productionRecipe: [{
    invId: { type: mongoose.Schema.Types.ObjectId, ref: 'Inventory', default: null },
    itemName: { type: String, default: '' },
    qty: { type: Number, default: 0 },
    unit: { type: String, default: '' },
    nonStock: { type: Boolean, default: false },
  }],
  recipeYield: { type: Number, default: null },
  // Suggested Retail Price (per displayUnit) - optional reference for items intended for resale.
  srp:             { type: Number, default: 0 },
  // Expiry monitoring - multi-batch (FEFO)
  // expiryDate is the SOONEST expiry across all batches (main view shows this).
  expiryDate: { type: Date },
  expiryWarnDays: { type: Number, default: 7 },
  expiryBatches: [{
    qty:         { type: Number, default: 0 },      // qty in BASE units (ml/g/pcs)
    expiryDate:  { type: Date },
    // For goods with no real expiry (roasted beans, etc.) - dates freshness by
    // when it was made instead. Used as the FEFO fallback (see batchSortDate in
    // lib/expiry.js): rotation goes by expiryDate when known, else productionDate.
    productionDate: { type: Date },
    receivedAt:  { type: Date, default: Date.now },
    reference:   { type: String, default: '' },
    // The supplier's batch / lot number printed on the goods, when given.
    batchNo:     { type: String, default: '' },
    unitCost:    { type: Number, default: 0 }       // per-base-unit cost when this batch was received
  }]
}, { timestamps: true });
InventorySchema.index({ expiryDate: 1 });
InventorySchema.index({ itemName: 1 });
// Any stock write may have refilled an ingredient that took products off the
// menu - ask the auto-restorer (created once sockets exist) to check.
let autoRestorer = null;
const scheduleAutoRestore = () => { autoRestorer?.schedule(); };
InventorySchema.post('save', scheduleAutoRestore);
InventorySchema.post(['findOneAndUpdate', 'updateOne', 'updateMany', 'replaceOne'], scheduleAutoRestore);
InventorySchema.post('insertMany', scheduleAutoRestore);
InventorySchema.post('bulkWrite', scheduleAutoRestore);
const Inventory = mongoose.model('Inventory', InventorySchema);

// Storage places - the physical locations stock can sit in (branch, warehouse,
// cold room). Referenced by name from Inventory.stockLocation and by the
// stock-transfer workflow (#8). Kept as its own small collection so places can be
// managed (renamed, deactivated) without touching every inventory row.
const StorageLocationSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  name:      { type: String, required: true },
  note:      { type: String, default: '' },
  isActive:  { type: Boolean, default: true },
}, { timestamps: true });
StorageLocationSchema.index({ businessType: 1, name: 1 }, { unique: true });
const StorageLocation = mongoose.model('StorageLocation', StorageLocationSchema);

// Stock categories - the grouping for raw-material/inventory items (distinct from
// product menu Categories). Each carries a short manual `prefix` (2 chars) that
// drives the auto item-code sequence (#9), e.g. prefix "P" → P10001, P10002.
const StockCategorySchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  name:      { type: String, required: true },
  prefix:    { type: String, default: '' },   // uppercased, ≤4 chars; blank = fall back to global RML codes
  note:      { type: String, default: '' },
  isActive:  { type: Boolean, default: true },
}, { timestamps: true });
StockCategorySchema.index({ businessType: 1, name: 1 }, { unique: true });
const StockCategory = mongoose.model('StockCategory', StockCategorySchema);

// #8 Stock transfers - a request → approve → release workflow moving base-unit
// quantity from one inventory item (at a source location) to another (at a
// destination location). Because inventory is one-doc-per-item, "the same product
// at two locations" is modelled as two items; a transfer moves qty between them.
// This is an INTERNAL asset move (Inventory 130000 unchanged) so it posts NO
// journal entry - only StockCard audit rows on release.
const STOCK_TRANSFER_STATUSES = ['Requested', 'Approved', 'Released', 'Rejected', 'Cancelled'];
const StockTransferSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  reference:    { type: String, index: true },
  fromItemId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Inventory', required: true },
  toItemId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Inventory', required: true },
  itemName:     { type: String, default: '' },       // snapshot of the source item name for display
  fromLocation: { type: String, default: '' },
  toLocation:   { type: String, default: '' },
  qtyBase:      { type: Number, required: true },     // ALWAYS base units (g/ml/pcs)
  unit:         { type: String, default: '' },        // base unit label, for display
  // Which expiry lot to draw from on release. null = FEFO (oldest first, the
  // default); set = pinned to that one batch only, no FEFO spillover.
  expiryDate:   { type: Date, default: null },
  status:       { type: String, enum: STOCK_TRANSFER_STATUSES, default: 'Requested', index: true },
  note:         { type: String, default: '' },
  requestedBy:  { type: String, default: '' },
  approvedBy:   { type: String, default: '' },
  releasedBy:   { type: String, default: '' },
  approvedAt:   { type: Date },
  releasedAt:   { type: Date },
}, { timestamps: true });
StockTransferSchema.index({ businessType: 1, status: 1, createdAt: -1 });
const StockTransfer = mongoose.model('StockTransfer', StockTransferSchema);

// ── Backdate Sale Queue ────────────────────────────────────────────────────
// A billing-statement row that's missing something the sale needs to post
// (today: only "Terms of Payment" left blank, i.e. no payment method) lands
// here instead of being silently defaulted or dropped during bulk Excel
// import. An operator opens the queue, supplies the missing piece, and
// "Save" turns it into a real backdated sale through the same posting path
// as every other one.
const BackdateQueueItemSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  transNo: { type: String, default: '' },
  client: { type: String, default: '' },
  date: { type: String, default: '' }, // YYYY-MM-DD, as parsed from the sheet
  sheet: { type: String, default: '' }, // originating Excel tab, for traceability
  items: [{
    code: String, name: String, quantity: Number, price: Number,
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    productCode: String,
  }],
  // The sheet's own money beyond the item lines, so a queued sale is posted
  // with the same total as one imported straight through.
  deliveryFee: { type: Number, default: 0 },
  discountAmount: { type: Number, default: 0 },
  clientId: { type: String, default: '' }, // the client account it was linked to
  missingFields: [{ type: String }], // e.g. ['paymentMethod']
  status: { type: String, enum: ['pending', 'resolved', 'discarded'], default: 'pending', index: true },
  resolvedOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
}, { timestamps: true });
BackdateQueueItemSchema.index({ businessType: 1, status: 1, createdAt: -1 });
const BackdateQueueItem = mongoose.model('BackdateQueueItem', BackdateQueueItemSchema);

// ── Hub: inter-business connections & cross-tenant transfers ─────────────────
const LinkedBusinessSchema = new mongoose.Schema({
  businessType: { type: String, required: true, index: true },
  role:         { type: String, enum: ['hub', 'client'], required: true },
  partnerSlug:  { type: String, required: true },
  partnerName:  String,
  // Where this server CALLS the partner: an internal API address, typically a
  // container hostname that only resolves inside the network.
  partnerUrl:   String,
  // Where a PERSON goes to use that branch. Deliberately separate: the two are
  // different addresses for different audiences, and using the API one as a
  // link sent the operator's browser to a hostname it cannot resolve, at the
  // API root rather than the dashboard.
  partnerAppUrl: String,
  linkToken:    { type: String, required: true },
  status:       { type: String, enum: ['active', 'suspended'], default: 'active' },
  linkedAt:     Date,
}, { timestamps: true });
LinkedBusinessSchema.index({ businessType: 1, partnerSlug: 1 }, { unique: true });
const LinkedBusiness = mongoose.model('LinkedBusiness', LinkedBusinessSchema);

const HubInviteSchema = new mongoose.Schema({
  businessType: { type: String, required: true },
  code:         { type: String, required: true, unique: true },
  expiresAt:    { type: Date, required: true },
  usedAt:       Date,
}, { timestamps: true });
const HubInvite = mongoose.model('HubInvite', HubInviteSchema);

const CrossTransferSchema = new mongoose.Schema({
  businessType: { type: String, required: true, index: true },
  direction:    { type: String, enum: ['outbound', 'inbound'], required: true },
  partnerSlug:  String,
  partnerName:  String,
  itemId:       mongoose.Schema.Types.ObjectId,
  targetItemId: mongoose.Schema.Types.ObjectId,
  itemName:     String,
  unit:         String,
  qtyBase:      Number,
  note:         String,
  // --- ITEM DESCRIPTOR SNAPSHOT ---
  // Taken from the sending item when the slip is filed and carried across the
  // wire. Without these the receiving business auto-creates a nameless item at
  // zero cost, which values the whole shipment at nothing: the inbound journal
  // entry posts 0 and the stock arrives worthless. The snapshot is frozen on
  // purpose - it is what the goods were worth when they left, which is what
  // the receiving side must book them in at.
  unitCost:       { type: Number, default: 0 },   // per BASE unit, at send time
  displayUnit:    { type: String, default: '' },  // e.g. 'pcs', 'box'
  unitMultiplier: { type: Number, default: 1 },   // base units per display unit
  packSize:       { type: Number, default: null },
  itemCode:       { type: String, default: '' },
  stockCategory:  { type: String, default: '' },
  reference:    { type: String, index: true },
  // Inbound only: when the sending branch confirmed it took the goods off its
  // own stock. Until then the receiver keeps asking (hub.js releasePending) -
  // a failed call used to be dropped, leaving the goods counted at both ends.
  releaseConfirmedAt: { type: Date, default: null },
  // Something the partner still has to be told, because the call that would
  // have told them failed: 'notify' (an outbound shipment to announce) or
  // 'reject' (an inbound one we turned down). Retried until it gets through.
  partnerTodo:  { type: String, enum: ['', 'notify', 'reject'], default: '' },
  // Groups all line-items sent in the same "send" action.
  shipmentRef:  { type: String, index: true },
  // Which expiry batch was picked when sending (internal use only, not shown to customers).
  batchInfo:    { expiryDate: Date, batchIdx: Number },
  // 'Requested' is the pre-send approval gate: an outbound shipment is drafted
  // by staff and sits here until someone with authority approves it, exactly
  // like an internal StockTransfer or a requisition slip. Only on approval is
  // the partner notified, so nothing crosses a business boundary unapproved.
  // Inbound rows never enter 'Requested' - they arrive already approved by the
  // sending business and start at 'Pending' awaiting our accept/reject.
  status:       { type: String, enum: ['Requested', 'Pending', 'Accepted', 'Rejected', 'Cancelled', 'Released', 'Received', 'Voided'], default: 'Pending' },
  voidedBy:     { type: String, default: '' },
  voidedAt:     { type: Date },
  voidReason:   { type: String, default: '' },
  receivedAt:   Date,
  // Transfer-slip trail - who asked, who authorised, and why it was refused.
  requestedBy:  { type: String, default: '' },
  approvedBy:   { type: String, default: '' },
  approvedAt:   { type: Date },
  rejectedBy:   { type: String, default: '' },
  rejectionReason: { type: String, default: '' },
  // Who the shipment is billed to: the customer on the order it was made from.
  billedTo:     { type: String, default: '' },
}, { timestamps: true });
const CrossTransfer = mongoose.model('CrossTransfer', CrossTransferSchema);

// ── HUB TRANSFER REQUESTS - negotiated stock ASKS between businesses ────────
// Distinct from CrossTransfer (an already-agreed shipment being sent/received):
// this is the negotiation that happens BEFORE one exists. Either business can
// initiate - "send me your extra 50 units of X" - and the other side can
// decline outright, or counter with what they can actually give (fewer units,
// or drop a line entirely), before it ever commits to moving real stock.
//
// Each business's own server keeps its OWN copy of the SAME negotiation,
// linked by `requestRef` (shared across both databases, since Mongo _ids
// differ per tenant) and kept in sync via the existing partnerCall/
// requireLinkToken internal-route pattern CrossTransfer already uses.
// `side` says which copy this is: 'filed' on the initiator's server, 'received'
// on the other party's.
//
// Fixed-depth negotiation (by design, not an oversight - see the state
// machine in hub.js):
//   Pending        - awaiting the OTHER party's first response
//     -> Declined       (either party, any time before Approved)
//     -> Approved       (the other party accepts the ask exactly as asked -
//                        nothing negotiated, so it commits immediately)
//     -> CounterPending (the other party proposes different quantities/lines)
//   CounterPending -> Declined | AwaitingFinal (original requester accepts the
//                     counter - but the fulfilling side gets one more look
//                     before real stock commits, since accepting a counter
//                     isn't the same as promising to ship it NOW)
//   AwaitingFinal  -> Declined | Approved (fulfilling side's final sign-off -
//                     THIS is what actually creates the CrossTransfer shipment)
const TRANSFER_REQUEST_STATUSES = ['Pending', 'CounterPending', 'AwaitingFinal', 'Approved', 'Declined', 'Cancelled'];
const TransferRequestSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  requestRef:   { type: String, index: true, required: true },   // shared across both businesses' copies
  side:         { type: String, enum: ['filed', 'received'], required: true },
  fromSlug:     String, fromName: String,   // who would SHIP if this is approved
  toSlug:       String, toName:   String,   // who would RECEIVE
  filedBySlug:  String,                     // fromSlug or toSlug - whoever initiated the ask
  status:       { type: String, enum: TRANSFER_REQUEST_STATUSES, default: 'Pending', index: true },
  // `lines` is always "what's currently on the table" - overwritten wholesale
  // on a counter, so there is exactly one place to read the live proposal
  // from. `originalLines` is a frozen snapshot of the very first ask, kept so
  // the negotiation history can show what changed.
  lines:         [{ itemId: String, itemName: String, unit: String, qty: Number, note: String }],
  originalLines: [{ itemId: String, itemName: String, unit: String, qty: Number, note: String }],
  round:         { type: Number, default: 1 },   // 1 = original ask, 2 = countered
  history:       [{ by: String, slug: String, action: String, note: String, at: { type: Date, default: Date.now } }],
  requestedBy:   { type: String, default: '' },   // staff name who filed the ask
  respondedBy:   { type: String, default: '' },   // staff name who last acted on the other side
  // Set once Approved - the CrossTransfer shipmentRef the negotiation turned into.
  linkedShipmentRef: { type: String, default: '' },
  // The partner's copy is behind ours: 'notify' (they have never seen this
  // request) or 'sync' (they have not seen its latest state). Retried.
  partnerSync:   { type: String, enum: ['', 'notify', 'sync'], default: '' },
}, { timestamps: true });
TransferRequestSchema.index({ businessType: 1, requestRef: 1, side: 1 }, { unique: true });
const TransferRequest = mongoose.model('TransferRequest', TransferRequestSchema);


const JournalEntrySchema = new mongoose.Schema({
  date: { type: Date, default: Date.now, index: true },
  reference: { type: String, index: true },
  description: String,
  lines: [{
    accountCode: String,
    accountName: String,
    debit: { type: Number, default: 0 },
    credit: { type: Number, default: 0 }
  }],
  totalDebit: Number,
  totalCredit: Number,
  // Supplier attribution for A/P entries - set when goods are received on credit
  // and when the supplier is paid. Without this, "how much do we owe Best Beans?"
  // can only be answered by reading descriptions. Optional and additive: entries
  // that predate it simply group under "Unattributed".
  supplierId:   { type: String, default: null, index: true },
  supplierName: { type: String, default: '' },
  // Who posted it. Filled from the request (lib/requestContext.js) by the
  // validate hook below, so every one of the ~60 posting paths is attributed
  // without each having to remember. Empty means the SYSTEM posted it (the
  // midnight auto-close, a boot migration) - there was no person.
  postedBy:     { type: String, default: '' },
  postedById:   { type: String, default: '' },
  // The Ledger Editor (superadmin) never rewrites an entry: it posts a
  // reversal (reverses -> the original) and, unless voiding, the corrected
  // entry (correctionOf -> the original). Both carry the reason given.
  reverses:     { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
  correctionOf: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
  changeReason: { type: String, default: '' },
}, { timestamps: true });
// Per-account lookups (a control-account balance, a ledger drill-down) filter
// on lines.accountCode; without this each one scanned the whole ledger.
JournalEntrySchema.index({ 'lines.accountCode': 1, date: 1 });

// ── Data-layer double-entry guarantee ────────────────────────────────────────
// A journal entry can NEVER be persisted unbalanced. This is the floor beneath
// every app-level assertBalanced() call: no route, migration, script, or future
// code path can write books that don't balance, because Mongoose runs this on
// every create()/save()/insertMany() before the document is stored. Debits must
// equal credits to within one centavo; the denormalized totals are re-derived
// from the lines here so they can never drift out of sync with them.
// Append-only: see lib/ledgerGuard.js. Query-level writes and re-saving an
// existing entry are refused outside withLedgerMaintenance().
JournalEntrySchema.pre(LEDGER_WRITE_OPS, { query: true, document: false }, function () {
  if (!inLedgerMaintenance()) throw refuseLedgerRewrite(this.op || 'update');
});
JournalEntrySchema.pre('deleteOne', { document: true, query: false }, function () {
  if (!inLedgerMaintenance()) throw refuseLedgerRewrite('deleteOne');
});
JournalEntrySchema.pre('bulkWrite', function (ops) {
  const rewrites = (Array.isArray(ops) ? ops : []).some((op) => !op.insertOne);
  if (rewrites && !inLedgerMaintenance()) throw refuseLedgerRewrite('bulkWrite');
});
JournalEntrySchema.pre('save', function () {
  if (!this.isNew && !inLedgerMaintenance()) throw refuseLedgerRewrite('save');
});

JournalEntrySchema.pre('validate', async function () {
  // A closed month is closed to EVERY posting path, not only the routes that
  // remembered to call periodLockFor() (depreciation, check clearing, PO
  // prepayment and others did not). New entries only; a declared ledger
  // maintenance (a superadmin restore) is the one exception.
  if (this.isNew && !inLedgerMaintenance()) {
    const lock = await periodLockFor(this.date || new Date());
    if (lock) throw periodClosedError(lock, this.reference);
  }
  if (!this.postedBy) {
    const actor = currentActor();
    if (actor) { this.postedBy = actor.name; this.postedById = actor.id; }
  }
  const lines = this.lines || [];
  if (!lines.length) return;
  // Store every amount to the centavo under the one rounding rule
  // (lib/money.js), so what balances here is exactly what is summed later.
  for (const l of lines) {
    for (const side of ['debit', 'credit']) {
      const v = Number(l[side] || 0);
      if (!Number.isFinite(v) || Math.abs(v) > MONEY_MAX) {
        throw new Error(`Journal entry ref ${this.reference || '?'}: ${side} on ${l.accountCode || '?'} is not a valid amount (${l[side]}).`);
      }
    }
    l.debit = roundMoney(l.debit || 0);
    l.credit = roundMoney(l.credit || 0);
  }
  // Throws on imbalance - Mongoose 9 runs validate hooks promise-style, so a
  // throw here rejects the create()/save()/insertMany() before anything is
  // written. This is the single chokepoint every entry must pass through.
  assertBalanced(lines, `ref ${this.reference || '?'}`);
  this.totalDebit = lines.reduce((s, l) => s + toCentavos(l.debit), 0) / 100;
  this.totalCredit = lines.reduce((s, l) => s + toCentavos(l.credit), 0) / 100;
});

// The ledger is the one collection that only ever grows, and nearly every
// report reads it by DATE (P&L, balance sheet, VAT return, percentage tax) or
// by ACCOUNT (books health, trial balance). Without these, each of those scans
// every entry ever written - fine on day one, minutes long after a year of
// trading. The reference index backs the 'find this document's entry' lookups
// that voids, refunds and reversals do.
JournalEntrySchema.index({ date: -1 });
JournalEntrySchema.index({ businessType: 1, date: -1 });
JournalEntrySchema.index({ 'lines.accountCode': 1, date: -1 });
JournalEntrySchema.index({ reference: 1 });
JournalEntrySchema.index({ supplierId: 1, date: -1 });
const JournalEntry = mongoose.model('JournalEntry', JournalEntrySchema);

// --- CUMULATIVE DASHBOARD COUNTERS ---
// Replaces the two unbounded Order.aggregate() scans the dashboard used to run
// on every load (full order history, every time). Updated with atomic $inc
// inside the same transaction as whatever flips an order's status to/from
// 'Completed' (see applyStatsDelta in orders.js).
//
// SHARDED, not true singletons: a hot document written by EVERY concurrent
// order completion/void/refund inside a multi-document transaction collides
// on WriteConflict far more than any other document in this schema (proven
// under a 20-way concurrent-completion test during development, all sharing
// one product - see test/tenant-stats-concurrency.integration.test.js).
// STATS_SHARDS documents share one businessType (ProductStats: one businessType
// +productName); applyStatsDelta picks a random shard per write, and reads
// (reports.js) sum across all shards. Read cost stays ~O(shard count), not
// O(order history) - TenantStats always has businessType×STATS_SHARDS docs
// total; ProductStats has at most businessType×productCount×STATS_SHARDS.
const STATS_SHARDS = 8;
const TenantStatsSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  shard: { type: Number, default: 0 },
  cumulativeRevenue: { type: Number, default: 0 },
  cumulativeComp: { type: Number, default: 0 },
  cumulativeOrderCount: { type: Number, default: 0 },
  cumulativeNonCompCount: { type: Number, default: 0 },
}, { timestamps: true });
TenantStatsSchema.index({ businessType: 1, shard: 1 }, { unique: true });
const TenantStats = mongoose.model('TenantStats', TenantStatsSchema);

const ProductStatsSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  productName: { type: String, required: true },
  shard: { type: Number, default: 0 },
  cumulativeQty: { type: Number, default: 0 },
  cumulativeRevenue: { type: Number, default: 0 },
}, { timestamps: true });
ProductStatsSchema.index({ businessType: 1, productName: 1, shard: 1 }, { unique: true });
const ProductStats = mongoose.model('ProductStats', ProductStatsSchema);

const InventoryMovementSchema = new mongoose.Schema({
  date: { type: Date, required: true }, // Normalized to start of the day
  inventoryId: String,
  itemName: String,
  unit: String,
  beginningBalance: { type: Number, default: 0 },
  purchasesIn: { type: Number, default: 0 },
  salesOut: { type: Number, default: 0 },
  systemEndingBalance: { type: Number, default: 0 },
  actualPhysicalCount: { type: Number, default: null },
  variance: { type: Number, default: 0 },
  isClosed: { type: Boolean, default: false }
});
const InventoryMovement = mongoose.model('InventoryMovement', InventoryMovementSchema);

const StockCardSchema = new mongoose.Schema({
  inventoryId: String,
  itemName: String,
  date: { type: Date, default: Date.now },
  type: String, // 'Restock', 'Sale', 'Adjustment', 'Initial'
  reference: String, // Order Number, JE ref, etc.
  qtyChange: Number, // Positive for in, Negative for out
  balanceAfter: Number,
  unitCost: Number,
  remarks: String,
  // This movement left the item below zero (a sale in warn mode,
  // lib/negativeStock.js). Inventory -> Below zero lists them.
  belowZero: { type: Boolean, default: undefined },
});
StockCardSchema.index({ inventoryId: 1 });
StockCardSchema.index({ reference: 1 });
// Every stock movement writes a row here, so this collection only grows. Both
// history endpoints sort by date, and an unindexed sort is not merely slow -
// past ~32MB MongoDB refuses it outright and the route starts failing. The
// compound index also covers "one item, newest first", which is the per-item
// history view.
StockCardSchema.index({ date: -1 });
StockCardSchema.index({ inventoryId: 1, date: -1 });
// The stock card is the movement ledger behind every stock balance, so it is
// append-only like the journal (lib/ledgerGuard.js): a wrong movement is
// corrected by a new one, never by editing or deleting the old. Only declared
// maintenance - the superadmin's data purge, a backup restore, a test
// resetting its fixture - may rewrite it.
StockCardSchema.pre(LEDGER_WRITE_OPS, { query: true, document: false }, function () {
  if (!inLedgerMaintenance()) throw refuseLedgerRewrite(`stock card ${this.op || 'update'}`);
});
StockCardSchema.pre('deleteOne', { document: true, query: false }, function () {
  if (!inLedgerMaintenance()) throw refuseLedgerRewrite('stock card deleteOne');
});
StockCardSchema.pre('save', function () {
  if (!this.isNew && !inLedgerMaintenance()) throw refuseLedgerRewrite('stock card save');
});
const StockCard = mongoose.model('StockCard', StockCardSchema);

// --- SHIFT MANAGEMENT SCHEMA ---
// A Shift is a CASH DRAWER session, not a person's working day - who worked is
// ClockEntry's job, and who sold what is stamped on each order.
//
// `scope` decides who the session belongs to:
//   'cashier' - the original model: one float per person. Correct when each
//               cashier has their own till.
//   'drawer'  - one session for the shop's single drawer. Whoever opens it
//               declares the float, everyone rings on it under their own
//               login, one person counts at close. A bar where three baristas
//               share one drawer CANNOT use 'cashier': each would declare the
//               same physical float, so the books would believe three times the
//               money was in the till, and every variance computed against it
//               would be arithmetic about a drawer that never existed.
// Stamped on every record so old and new sessions stay tellable apart forever.
const ShiftSchema = new mongoose.Schema({
  scope:           { type: String, enum: ['cashier', 'drawer'], default: 'cashier', index: true },
  cashierId:       { type: String, required: true },
  cashierName:     { type: String, required: true },
  // Who opened and who closed. On a shared drawer these are often different
  // people, and "who counted this" is the first question asked about a
  // variance - cashierName alone cannot answer it.
  openedBy:        { type: String, default: '' },
  closedBy:        { type: String, default: '' },
  startingCash:    { type: Number, required: true, default: 0 },
  shiftStart:      { type: Date, default: Date.now },
  shiftEnd:        Date,
  salesTotal:      { type: Number, default: 0 },   // Cash sales only during this shift
  // Cash added to or taken from the drawer mid-session: breaking a note for
  // change, buying milk out of the till, dropping takings to the safe. Without
  // these the expected figure is wrong the first time anyone touches the
  // drawer for anything but a sale, and staff quickly learn to ignore a
  // variance that is never right.
  //
  // RECONCILIATION ONLY - these post NO journal entry, deliberately. The money
  // leaving for milk becomes an expense when the expense is filed, and a safe
  // drop becomes a deposit when the deposit is recorded; each of those already
  // writes its own entry. Posting here as well would credit the same cash
  // twice.
  movements:       [{
    type:   { type: String, enum: ['in', 'out'], required: true },
    amount: { type: Number, required: true },
    reason: { type: String, default: '' },
    by:     { type: String, default: '' },
    at:     { type: Date, default: Date.now },
    // Cash out of the till is either money SPENT (an expense, filed here and
    // then, so the ledger loses the cash at the same moment the drawer does)
    // or money MOVED (a safe drop, change fund) that some other document -
    // the bank deposit - accounts for. 'filed' says which, so an unexplained
    // pay-out cannot quietly leave book cash higher than the till.
    expenseAccount: { type: String, default: '' },
    journalRef:     { type: String, default: '' },
    filed:          { type: Boolean, default: false },
  }],
  payInsTotal:     { type: Number, default: 0 },
  payOutsTotal:    { type: Number, default: 0 },
  expectedCash:    Number,                          // startingCash + salesTotal + payIns - payOuts
  actualCash:      Number,                          // What was counted at close
  variance:        Number,                          // actualCash - expectedCash
  // Set when |variance| exceeds the configured threshold. Small differences are
  // normal and escalating all of them means none of them get looked at.
  needsReview:     { type: Boolean, default: false },
  // Closed by the system because the session outran its maximum length, not by
  // a person counting the till.
  //
  // A cash drawer is NEVER auto-closed with an invented count. Writing
  // actualCash = expectedCash would manufacture a perfect reconciliation for a
  // drawer nobody looked in, post a variance of zero that means nothing, and
  // destroy the one control the whole feature exists to provide. A
  // system-closed session therefore carries NO actualCash and NO variance -
  // it is bounded, flagged, and left for a human to reconcile.
  systemClosed:    { type: Boolean, default: false },
  depositedAmount: { type: Number, default: 0 },   // Total posted to bank this shift
  isReconciled:    { type: Boolean, default: false },
  status:          { type: String, default: 'Open' } // 'Open' | 'Closed' | 'Reconciled'
}, { timestamps: true });
ShiftSchema.index({ scope: 1, status: 1 });
// At most ONE open drawer session, enforced by the database rather than by a
// check in the route. Three baristas arriving together and logging in within
// the same instant each found no open session and each created one - three
// floats against one till, which is the exact double-count this whole model
// exists to prevent. A read-then-write cannot be made safe here; a partial
// unique index can. The start route catches the duplicate-key error and joins
// the session that won instead.
ShiftSchema.index(
  { scope: 1, status: 1 },
  { unique: true, partialFilterExpression: { scope: 'drawer', status: 'Open' }, name: 'one_open_drawer' },
);
const Shift = mongoose.model('Shift', ShiftSchema);

// ── STAFF CLOCK ENTRIES ──────────────────────────────────────────────────────
const ClockEntrySchema = new mongoose.Schema({
  staffId:         { type: String, required: true, index: true },
  staffName:       { type: String, required: true },
  clockIn:         { type: Date, default: Date.now },
  clockOut:        { type: Date },
  lastSeenAt:      { type: Date },          // last heartbeat from an open screen
  autoClockedOut:  { type: Boolean },
  durationMinutes: { type: Number },        // gross minutes (clockIn → clockOut)
  breakMinutes:    { type: Number, default: 0 },  // total break minutes used this shift
  workedMinutes:   { type: Number },        // gross minus breaks (for payroll)
  breaks:          [{ start: Date, end: Date, minutes: Number }],
  date:            { type: String, index: true }, // YYYY-MM-DD (Manila)
  notes:           { type: String, default: '' }
}, { timestamps: true });
const ClockEntry = mongoose.model('ClockEntry', ClockEntrySchema);

// ── SHIFT SCHEDULING (ROSTER) ────────────────────────────────────────────────
// A PLANNED future shift - distinct from `Shift` (a cash-drawer reconciliation
// record created when a cashier actually opens the register) and `ClockEntry`
// (attendance, created on clock-in). This is the roster: a manager assigns a
// staff member to a date + time window ahead of time, staff see their upcoming
// schedule. Deliberately does NOT auto-link to the real Shift/ClockEntry a
// staffer later opens - comparing planned vs. actual is a reporting concern
// that can layer on later; the roster stands alone.
//
// `date` is the local calendar day (YYYY-MM-DD, Manila) the shift is scheduled
// for; startTime/endTime are 'HH:MM' strings within that day. Storing wall-
// clock strings rather than absolute Datetimes keeps a roster stable across DST
// and matches how a manager thinks ("Ana, Tuesday, 9am-5pm"), the same
// YYYY-MM-DD convention ClockEntry.date already uses.
const SCHEDULED_SHIFT_STATUSES = ['Draft', 'Published', 'Cancelled'];
const ScheduledShiftSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  staffId:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  staffName:    { type: String, required: true },              // snapshot for display without a join
  date:         { type: String, required: true, index: true }, // YYYY-MM-DD (Manila)
  startTime:    { type: String, required: true },              // 'HH:MM'
  endTime:      { type: String, required: true },              // 'HH:MM'
  role:         { type: String, default: '' },                 // station/role for the shift, e.g. 'Cashier', 'Kitchen'
  notes:        { type: String, default: '' },
  // Draft rosters are the manager's working copy; staff only see Published ones
  // (enforced in scheduling.js's my-schedule route).
  status:       { type: String, default: 'Draft', enum: SCHEDULED_SHIFT_STATUSES, index: true },
  createdBy:    { type: String, default: '' },
}, { timestamps: true });
ScheduledShiftSchema.index({ businessType: 1, date: 1, staffId: 1 });
const ScheduledShift = mongoose.model('ScheduledShift', ScheduledShiftSchema);

// The owner (superadmin) is excluded from staff-facing reports - hours, shift
// history, cashier variance - since they're not a tracked employee/cashier.
// Returns their user _id strings for use in a $nin filter.
const ownerUserIds = async () => {
  const owners = await User.find({ role: 'superadmin' }, { _id: 1 }).lean();
  return owners.map(o => String(o._id));
};

// Owner identity for staff-report exclusion. Returns both _ids AND names so we
// also filter out shifts/clock rows left behind by a PREVIOUS superadmin account
// (orphaned cashierId that no longer matches the current owner _id).
const ownerIdentity = async () => {
  const owners = await User.find({ role: 'superadmin' }, { _id: 1, name: 1 }).lean();
  return {
    ids:   owners.map(o => String(o._id)),
    names: owners.map(o => o.name).filter(Boolean),
  };
};

// Helper: append a structured audit log entry. Uses the existing AuditLog
// schema (userId/action/targetReference/details) - see model defined further
// below. Wrapped in try/catch so accounting calls never fail because logging did,
// but failures are surfaced to the application logger so silent loss is visible.
async function logAudit(req, { action, entity, entityId, before, after, notes }) {
  // Cap payload size so a freak large object can't bloat the audit collection.
  const cap = (v) => {
    if (v == null) return null;
    try {
      const s = JSON.stringify(v);
      if (s.length <= 4000) return v;
      return { _truncated: true, preview: s.slice(0, 4000) };
    } catch (e) { return { _unserializable: String(e?.message || e) }; }
  };
  try {
    const actor = req?.user || {};
    await AuditLog.create({
      userId: actor.name || 'system',
      action: `${entity}_${(action || 'change').toUpperCase()}`,
      targetReference: entityId ? String(entityId) : (entity || 'n/a'),
      details: { entity, before: cap(before), after: cap(after), notes: notes || null, ip: req?.ip || null },
    });
  } catch (e) {
    // Logging is best-effort, but never let a failure stay invisible.
    try { (typeof log !== 'undefined' ? log.error : console.error)({ err: e, entity, action, entityId }, 'logAudit failed'); }
    catch { console.error('logAudit failed:', e?.message || e); }
  }
}

// --- PAYMENT METHOD → ACCOUNT MAP ──────────────────────────────────────────
// Lets a finance manager route each POS payment method to a specific account.
// Default mappings are seeded on first boot; superadmin can change them or
// point a method at a custom child sub-account (e.g. "GCash → BPI E-Wallet 113001").
const PaymentMethodMapSchema = new mongoose.Schema({
  method:      { type: String, unique: true, index: true },  // 'Cash', 'GCash', 'Bank Transfer', etc.
  accountCode: { type: String, required: true },             // any canonical or custom account code
  updatedBy:   String,
}, { timestamps: true });
const PaymentMethodMap = mongoose.model('PaymentMethodMap', PaymentMethodMapSchema);

// Default routing seeded on first boot. Overridable per-method via the UI.
const DEFAULT_PAYMENT_ACCOUNT_MAP = {
  'Cash':              '111000',
  // What the collection and expense forms call cash.
  'Cash on Hand':      '111000',
  'Pickup':            '111000',
  'Manual Delivery':   '111000',
  'Lalamove':          '111000',
  'Bank Transfer':     '112000',
  'Cash in Bank':      '112000',
  // Checks land in Checks on Hand, not the bank - see 115000 in chartOfAccounts.js.
  'Check':             '115000',
  // Scan-to-pay QR (GCash/Maya/InstaPay QR Ph). Lands in E-Wallet like the
  // named wallets it is funded from - the reference number on the order is
  // what identifies which wallet actually received it.
  'QR':                '113000',
  'GCash':             '113000',
  'Maya':              '113000',
  'Maribank':          '113000',
  'E-Wallet':          '113000',
  'Other E-Wallet':    '113000',
  'On Account':        '220000',
  'Grab Delivery':     '120000',
  'Foodpanda':         '120000',
};

// In-memory cache; refreshed on every mutation. Avoids a DB lookup on every order.
let PAYMENT_MAP_CACHE = { ...DEFAULT_PAYMENT_ACCOUNT_MAP };
async function refreshPaymentMap() {
  try {
    const rows = await PaymentMethodMap.find().lean();
    const next = { ...DEFAULT_PAYMENT_ACCOUNT_MAP };
    for (const r of rows) if (r.method && r.accountCode) next[r.method] = r.accountCode;
    PAYMENT_MAP_CACHE = next;
  } catch { /* keep prior cache */ }
}
refreshPaymentMap();

// Resolve a payment method to { code, name }.
//   1) Explicit override in PaymentMethodMap (user picked a specific account in
//      the Routing UI) - wins unconditionally.
//   2) Otherwise: look under the canonical parent (e.g. GCash → 113xxx parent)
//      for a CUSTOM CHILD whose name matches the payment method (case-insensitive).
//      So if the user adds "GCash" as 113001 under E-Wallet, the GCash payment
//      method routes to it automatically - no manual mapping needed.
//   3) Otherwise: the canonical parent code.
//   4) Otherwise: Cash on Hand.
function accountForPaymentMethod(method) {
  // (1) Explicit override
  const overrideCode = PAYMENT_MAP_CACHE[method];
  // We can't tell from PAYMENT_MAP_CACHE whether this is a default or an override;
  // the user-facing override always points at a specific code (canonical or custom).
  // If a custom override exists in the Account collection, prefer it.
  if (overrideCode) {
    const overrideMeta = acctMeta(overrideCode);
    if (overrideMeta?.parent) {
      return { code: overrideCode, name: overrideMeta.name || method };
    }
  }
  // (2a) Custom sub-account whose NAME equals the payment method, regardless
  //      of which parent - lets the cashier pick "Metrobank" or "Gotyme" at
  //      checkout even though those names aren't in the canonical default map.
  //      Only matches under payment-relevant parents (cash/bank/ewallet/AR/AP)
  //      so a random expense sub-account can't be accidentally targeted.
  const PAYMENT_PARENTS = new Set(['111000','112000','113000','115000','120000','220000']);
  const wanted = String(method || '').trim().toLowerCase();
  for (const [code, meta] of CUSTOM_META.entries()) {
    if (!PAYMENT_PARENTS.has(meta.parent)) continue;
    if (String(meta.name || '').trim().toLowerCase() === wanted) {
      return { code, name: meta.name };
    }
  }
  // (2b) Auto-bind: legacy path. Method has a canonical default parent and a
  //      custom child of that parent happens to share its name.
  const knownDefault = DEFAULT_PAYMENT_ACCOUNT_MAP[method];
  const defaultParent = knownDefault || '111000';
  for (const [code, meta] of CUSTOM_META.entries()) {
    if (meta.parent === defaultParent && String(meta.name || '').trim().toLowerCase() === wanted) {
      return { code, name: meta.name };
    }
  }
  // (3) Canonical parent
  if (overrideCode) {
    return { code: overrideCode, name: acctMeta(overrideCode)?.name || method };
  }
  // (4) Unassigned fallback. The tender has no explicit mapping, no matching
  //     custom sub-account, and isn't a seeded default - so we can't safely
  //     guess its account. Park it in a dedicated clearing account (118000)
  //     and flag `fallback` so callers can alert a manager to route it. Never
  //     silently absorb an unmapped tender into Cash on Hand.
  if (!knownDefault) {
    const meta = acctMeta('118000');
    return { code: '118000', name: meta?.name || 'Unassigned Receipts', fallback: true };
  }
  const meta = acctMeta(defaultParent);
  return { code: defaultParent, name: meta?.name || 'Cash on Hand' };
}

// --- CLOSED ACCOUNTING PERIODS ──────────────────────────────────────────────
// A period (year + month) once closed blocks all back-dated mutations to
// journal entries / orders / inventory in that month. Reopening is allowed
// for superadmin and is itself audited.
const ClosedPeriodSchema = new mongoose.Schema({
  year:      { type: Number, required: true, index: true },
  month:     { type: Number, required: true, index: true }, // 1-12
  closedBy:  String,
  closedAt:  { type: Date, default: Date.now },
  notes:     String,
  reopenedBy: String,
  reopenedAt: Date,
  isOpen:    { type: Boolean, default: false, index: true },
}, { timestamps: true });
ClosedPeriodSchema.index({ year: 1, month: 1 }, { unique: true });
const ClosedPeriod = mongoose.model('ClosedPeriod', ClosedPeriodSchema);

// Check if a given date falls in a closed period. Returns the period doc if
// closed, else null. Use this to gate any back-dated write.
// The month is read in the BUSINESS time zone (Settings > Time zone), the same
// clock every report and day boundary uses. getFullYear()/getMonth() read the
// server's own zone, so an entry made at 00:30 Manila on the 1st landed in the
// previous month's lock check on a UTC host.
async function periodLockFor(date) {
  if (!date) return null;
  const d = new Date(date);
  if (isNaN(d.getTime())) return null;
  const [year, month] = businessDateStr(d).split('-').map(Number);
  const lock = await ClosedPeriod.findOne({ year, month, isOpen: false }).lean();
  return lock || null;
}

// Thrown by the JournalEntry hook when an entry is dated inside a closed month.
// Routes that catch errors generically still answer 423 through errorStatus().
function periodClosedError(lock, reference) {
  return Object.assign(
    new Error(`${lock.year}-${String(lock.month).padStart(2, '0')} is closed - nothing can be posted into it${reference ? ` (${reference})` : ''}. Reopen the period first.`),
    { status: 423, httpStatus: 423, code: 'PERIOD_CLOSED' },
  );
}

// --- CHART OF ACCOUNTS ---
const AccountSchema = new mongoose.Schema({
  code:          { type: String, unique: true },
  name:          String,
  type:          String, // 'asset' | 'liability' | 'equity' | 'revenue' | 'expense' …
  normalBalance: String, // 'Debit' | 'Credit'
  parent:        String,            // parent account code (for custom child accounts)
  custom:        { type: Boolean, default: false }, // user-created child account
  // The code this account had in the books the business kept before (e.g.
  // "B-101501"), when it was carried in through the setup workbook. Their own
  // sheets keep using it; the system code stays the one everything posts to.
  externalCode:  { type: String, default: null, index: true },
  // Lets a custom sub-account be pulled out of the payment-method list (POS,
  // client portal, QR menu) WITHOUT deleting it - deleting is blocked once a
  // journal entry has posted to the code, so this is the only way to retire a
  // discontinued tender ("we stopped accepting GoTyme") while keeping its
  // history intact. Canonical accounts ignore this - they are never deleted.
  isActive:      { type: Boolean, default: true },
}, { timestamps: true });
const Account = mongoose.model('Account', AccountSchema);

// --- BANK DEPOSITS ---
const BankDepositSchema = new mongoose.Schema({
  shiftId:            { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', required: true },
  amount:             { type: Number, required: true },
  depositedBy:        String,
  reference:          String,  // slip number or note
  journalEntryId:     { type: mongoose.Schema.Types.ObjectId, ref: 'JournalEntry' },
  drawerBalanceAfter: Number,
  isDrawerReconciled: { type: Boolean, default: false },
}, { timestamps: true });
const BankDeposit = mongoose.model('BankDeposit', BankDepositSchema);

// Seed cash management accounts (codes match existing JournalEntry account codes)
const DEFAULT_ACCOUNTS = [
  { code: '111000', name: 'Cash on Hand',             type: 'Asset',   normalBalance: 'Debit'  },
  { code: '112000', name: 'Cash in Bank',              type: 'Asset',   normalBalance: 'Debit'  },
  { code: '118000', name: 'Unassigned Receipts',       type: 'Asset',   normalBalance: 'Debit'  },
  { code: '410000', name: 'Sales Revenue',             type: 'Income',  normalBalance: 'Credit' },
  { code: '930000', name: 'Cash Short & Over Expense', type: 'Expense', normalBalance: 'Debit'  },
  { code: '830000', name: 'Cash Short & Over Income',  type: 'Income',  normalBalance: 'Credit' },
];
(async () => {
  for (const acct of DEFAULT_ACCOUNTS) {
    await Account.findOneAndUpdate({ code: acct.code }, acct, { upsert: true, setDefaultsOnInsert: true });
  }
})();

// In-memory meta for custom child accounts so reports (P&L / Balance Sheet) can
// classify them. Each custom child inherits its canonical parent's behaviour
// (type + cogs flag). Refreshed at boot and after every COA mutation.
const CUSTOM_META = new Map();
async function refreshCustomMeta() {
  try {
    const rows = await Account.find({ custom: true }).lean();
    CUSTOM_META.clear();
    for (const a of rows) {
      const p = ACCOUNTS[a.parent] || {};
      CUSTOM_META.set(a.code, { name: a.name, type: a.type || p.type, parent: a.parent, cogs: !!p.cogs, isActive: a.isActive !== false });
    }
  } catch { /* non-fatal */ }
}
// Resolve account meta from the canonical chart, falling back to custom children.
const acctMeta = (code) => ACCOUNTS[code] || CUSTOM_META.get(code) || null;
refreshCustomMeta();

const UserSchema = new mongoose.Schema({
  // Bumped on every privilege change; access tokens carry it and are refused
  // once it moves on (see revokeUserSessions / verifyToken).
  tokenVersion: { type: Number, default: 0 },
  userCode: { type: String, index: true },
  name: { type: String, required: true, index: true },
  password: { type: String, required: true },
  role: { type: String, default: 'Staff' },
  // Seller commission: percent (0-100) applied to this user's own Completed,
  // non-complimentary sales (matched by Order.cashier === User.name - see
  // GET /api/reports/commissions in reports.js). 0 = no commission, the
  // default for every existing account until explicitly set.
  commissionRate: { type: Number, default: 0, min: 0, max: 100 },
  // The numbers every Philippine employer has to quote when it remits what it
  // withheld. Payroll could compute the deductions but had nowhere to record
  // WHOSE account each one belongs to, so the monthly remittance had to be
  // assembled by hand from someone's spreadsheet. Blank until entered; a
  // payslip simply omits whichever is missing.
  // A short code that says WHO IS AT THE SCREEN, on a terminal several people
  // share. Deliberately not a second password: a password is an account
  // credential, and making someone type one to ring a drink means they will not
  // do it - they will ring it on whoever happens to be signed in, and the sale
  // carries the wrong name. The PIN identifies; what a person may DO still comes
  // from their role. Stored hashed, like any other secret.
  pinHash:         { type: String, default: '' },
  // Where a forgotten password's reset link goes (not for the superadmin).
  // The link's token is stored only as a hash and lasts 30 minutes.
  email:           { type: String, default: '', trim: true, lowercase: true },
  resetTokenHash:  { type: String, default: '', select: false },
  resetTokenExpires: { type: Date, default: null, select: false },
  // Two-step sign-in (lib/totp.js). Off until the person turns it on for
  // themselves. The secret and the backup-code hashes are never selected
  // unless a query asks for them by name, so no list of users can carry them.
  totpEnabled:     { type: Boolean, default: false },
  totpSecret:      { type: String, default: '', select: false },
  totpLastStep:    { type: Number, default: 0, select: false },   // last code step accepted; older ones refused
  totpPending:     { type: String, default: '', select: false },     // set up but not yet confirmed with a code
  totpBackupCodes: { type: [String], default: [], select: false },   // sha256 of each unused code
  // Devices that passed the second step and need not again for a while. Only
  // the sha256 of each device's token is kept; the token itself lives in an
  // httpOnly cookie on that device (see features/users.js, TRUSTED DEVICES).
  trustedDevices: {
    type: [{ _id: false, hash: String, label: String, createdAt: Date, lastUsedAt: Date, expiresAt: Date }],
    default: [], select: false,
  },
  // Failed attempts on this PIN, so a short code cannot simply be guessed.
  pinFailedCount:  { type: Number, default: 0 },
  pinLockedUntil:  { type: Date, default: null },
  // Wrong passwords against THIS account, from anywhere. The login limiter is
  // per address, which a botnet or a rotated X-Forwarded-For walks around.
  loginFailedCount: { type: Number, default: 0 },
  loginLockedUntil: { type: Date, default: null },
  // On the payroll: Payroll offers this account by name when lines are added,
  // so the name - and the numbers below - match the account exactly.
  isEmployee:      { type: Boolean, default: false },
  sssNumber:       { type: String, default: '' },
  philhealthNumber:{ type: String, default: '' },
  pagibigNumber:   { type: String, default: '' },
  tin:             { type: String, default: '' },
  // What HR calls this person, as distinct from userCode (a login sequence).
  employeeNumber:  { type: String, default: '' },
  // Pay per working day, for the payroll timesheet's suggested gross.
  dailyRate:       { type: Number, default: 0, min: 0 },
  // Granular RBAC: explicit permission override. Empty ⇒ fall back to the role's
  // defaults (see lib/authz.js resolvePermissions). Ignored for superadmin (full).
  permissions: { type: [String], default: [] },
  // Multi-tenancy (Phase 2a): which tenant this staff user belongs to. Carried into
  // the access token so Phase 2b can scope every query by the caller's tenant.
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null }
}, { timestamps: true });
// Government ID numbers and the two-step secret are sealed at rest (lib/fieldCrypt.js).
UserSchema.plugin(fieldCryptPlugin, { fields: ['sssNumber', 'philhealthNumber', 'pagibigNumber', 'tin', 'totpSecret'] });
const User = mongoose.model('User', UserSchema);

const {
  RefreshSession, Counter, ClientAccount, Role, refreshCustomRolePerms, AuditLog,
  EODRecord, PriceTierSchema, PriceTier, ChangeRequestSchema, ChangeRequest, CHANGE_REQUEST_STATUSES,
  ClientAccountSchema, CollectionReminderSchema, CollectionReminder, RefreshSessionSchema, RoleSchema, AuditLogSchema,
  DiscountSchema, Discount, DiscountRuleSchema, DiscountRule, EODRecordSchema, CounterSchema,
} = defineClientModels({ BUSINESS_TYPE, log });

const {
  PurchaseOrder, Bill, Budget, LeaveRequest, OvertimeRequest, ManualJournal,
  MANUAL_JOURNAL_STATUSES, Attachment, ATTACHMENT_ENTITIES, issueCheckVoucher, SupplierSchema, Supplier,
  PurchaseOrderSchema, PO_STATUSES, BillSchema, BILL_STATUSES, CheckVoucherSchema, CheckVoucher,
  ADVANCE_TYPES, FIXED_ASSET_STATUSES, FIXED_ASSET_CLASSES, BankReconciliation, PayrollRun, PAYROLL_RUN_STATUSES,
  Quotation, QUOTATION_STATUSES, FixedAssetSchema, FixedAsset, ADVANCE_STATUSES, ADVANCE_ACCOUNTS,
  AdvanceSchema, Advance, Reservation, RESERVATION_STATUSES,
} = defineWorkflowModels({ BUSINESS_TYPE, currentBranchCode, mkSeqRef, acctMeta, log });

// --- API ROUTES ---




// --- INVENTORY PHYSICAL COUNT & DAILY CLOSE ---


























// --- ERP ROUTES ---


























// --- SOCKET.IO ---
// ── SOCKET ROOMS ─────────────────────────────────────────────────────────────
// Clients call  socket.emit('joinRoom', role)  after login.
// Rooms: 'cashier' (staff + all roles), 'manager' (superadmin only), 'kitchen' (kitchen display)
// Helpers so server code stays clean:
const emitToOps  = (evt, data) => {   // operational events
  io.to('cashier').to('kitchen').emit(evt, data);
  // The client whose order it is hears that it changed (only that it did:
  // the portal then fetches its own copy through the client API).
  const cid = evt === 'orderUpdated' && data?.clientId ? String(data.clientId) : '';
  if (cid) io.to(`client:${cid}`).emit('myOrderUpdated', { orderId: String(data._id || ''), orderNumber: data.orderNumber || '', status: data.status || '' });
};
const emitToAll  = (evt, data) => io.emit(evt, data);                               // menu / archive - everyone
autoRestorer = createAutoRestorer({
  Product, Inventory, resolveLinkedInventory, log,
  onRestored: () => emitToAll('menuUpdated'),
  intervalMs: process.env.NODE_ENV === 'test' ? 0 : 60_000,
});
const emitToMgr  = (evt, data) => io.to('manager').emit(evt, data);                 // ledger/ERP - superadmin only

// Verify JWT on the socket handshake. The client passes the access token via
// auth.token (preferred) or the Authorization header. Unauthenticated
// connections are still allowed for public surfaces (customer menu, QR session)
// but they don't get room membership for sensitive broadcasts.
io.use(async (socket, next) => {
  socket.data.user = null;
  try {
    const raw =
      socket.handshake.auth?.token ||
      (socket.handshake.headers?.authorization || '').replace(/^Bearer /, '') ||
      '';
    if (!raw) return next();
    const decoded = jwt.verify(raw, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    // Only a current STAFF session joins staff rooms: an approval token, a
    // client token or a token from before the user's last privilege change
    // (tokenVersion) is treated as anonymous, exactly as verifyToken refuses it.
    // A client-portal session joins only its own room, for its own orders.
    if (decoded?.aud === 'client' && decoded.clientId) { socket.data.clientId = String(decoded.clientId); return next(); }
    if (decoded?.aud !== 'staff' || !evaluateStaffAccess(decoded).ok || !decoded._id) return next();
    const tv = await currentTokenVersion(decoded._id);
    if ((decoded.tv || 0) < tv) return next();
    socket.data.user = decoded;        // { _id, name, role, ... }
    return next();
  } catch {
    // Invalid / expired token - treat as anonymous rather than refusing the
    // connection, so public surfaces keep working without auth.
    return next();
  }
});

io.on('connection', (socket) => {
  const user = socket.data.user || null;
  const role = String(user?.role || '').toLowerCase();
  log.info({ sid: socket.id, role: role || 'anonymous' }, 'Device connected');

  // Auto-room placement based on the verified JWT. The client no longer
  // controls which rooms it joins - the server decides from the token's role.
  // STAFF tokens only. A client-portal token is also a valid JWT, and it used
  // to land in 'cashier' too - every other customer's orders, live. Rooms
  // follow permissions, not role names: 'manager' carries ledger/ERP events,
  // so it is whoever may view the books - which now includes the finance
  // role, previously left out because it is not literally "admin".
  if (user && user.aud !== 'client' && role !== 'client') {
    socket.join('cashier'); // order flow for every staff member
    if (hasPermission(user, 'accounting.view')) socket.join('manager');
    if (role === 'kitchen') socket.join('kitchen');
    // Addressable per user, so revoking their sessions can drop this socket.
    socket.join(`user:${String(user._id)}`);
    // And it ends when the access token it was opened with does: the client
    // reconnects with its refreshed token, which is checked afresh.
    const msLeft = (Number(user.exp) || 0) * 1000 - Date.now();
    if (msLeft > 0) {
      const t = setTimeout(() => socket.disconnect(true), Math.min(msLeft, 2 ** 31 - 1));
      t.unref?.();
      socket.on('disconnect', () => clearTimeout(t));
    }
  }

  // Back-compat shim: ignore client-declared roles for room placement so an
  // attacker can't elevate by spoofing the joinRoom payload. The verified
  // handshake already placed them correctly above.
  if (socket.data.clientId) socket.join(`client:${socket.data.clientId}`);
  socket.on('joinRoom', () => { /* intentionally no-op; rooms are server-decided */ });

  // Customer-facing display on a second device. The till picks a random
  // pairing code; the display joins that code's room with no sign-in (it shows
  // only the cart being rung up). Only a signed-in staff connection may
  // publish, so a stranger who guesses a code can watch but never write.
  const displayRoom = (code) => {
    const c = String(code || '').trim();
    return /^[A-Za-z0-9]{6,32}$/.test(c) ? `display:${c}` : null;
  };
  socket.on('display:join', (code) => {
    const room = displayRoom(code);
    if (room) socket.join(room);
  });
  socket.on('display:cart', (msg) => {
    if (!user || user.aud === 'client' || role === 'client') return;
    const room = displayRoom(msg?.code);
    if (!room || JSON.stringify(msg?.state || null).length > 50_000) return;
    socket.to(room).emit('display:cart', msg.state);
  });

  socket.on('updateOrderStatus', async () => { /* stub - HTTP PUT handles all mutations */ });

  socket.on('disconnect', () => {
    log.info({ sid: socket.id }, 'Device disconnected');
  });
});



// --- AUTO-CODE GENERATORS (Make sure these are defined BEFORE the routes) ---
const getCategoryPrefix = (categoryName) => {
  const clean = categoryName.toUpperCase().replace(/[^A-Z]/g, '');
  if (clean.length < 3) return (clean + 'XXX').substring(0, 3);
  return clean[0] + clean[1] + clean[clean.length - 1]; 
};

const generateNextSequence = async (_Model, prefix, _fieldName, code = null) => {
  const counter = await Counter.findOneAndUpdate(
    { _id: prefix },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  // `prefix` is the counter's key and stays fixed; `code` (when given) names a
  // configurable series, so what gets PRINTED can be renamed without moving
  // the counter the sequence is kept in.
  const label = code
    ? `${await seriesPrefix(Settings, code)}${prefix.slice(prefix.indexOf('-'))}`
    : prefix;
  return `${label}-A${counter.seq.toString().padStart(4, '0')}`;
};

// --- MIDNIGHT AUTO-ARCHIVE SYSTEM ---
function scheduleMidnightArchive() {
  const now = new Date();
  
  // 1. Time until midnight on the BUSINESS's clock (Settings -> Time zone),
  //    not the server's - the day this closes has to be the same day the
  //    reports and the EOD count cover.
  const tomorrow = businessDateStr(new Date(now.getTime() + 26 * 3600000));
  const msToMidnight = Math.max(1000, businessDayStart(tomorrow).getTime() - now.getTime());

  // 2. Set the countdown timer
  setTimeout(async () => {
    // Superadmin-controlled toggle: when autoCloseEnabled is explicitly false,
    // skip the automatic cancel/archive/lock and leave the day open for a manual
    // close. The timer still reschedules for the next midnight.
    // Read on its own: a database hiccup at midnight must not be an unhandled
    // error, which this server answers by restarting. Unreadable = carry on
    // and close the day, as it would with the setting never touched.
    let acSetting = null;
    try { acSetting = await Settings.findOne({ key: 'autoCloseEnabled' }).lean(); }
    catch (err) { log.error({ err }, 'Could not read the auto-close setting at midnight'); }
    if (acSetting && acSetting.value === false) {
      log.info('  Midnight reached (PH Time): auto-close is DISABLED - leaving the day open for manual close.');
      scheduleMidnightArchive();
      return;
    }
    // One copy closes the day (M46): the first to claim this business day.
    // The claim is never released, so the others skip it and wait for tomorrow.
    // If the claim itself cannot be read, close anyway - a single copy must not
    // skip a day because of it.
    {
      const day = businessClosingDateStr();
      const mine = await claimJob(`midnight-close:${day}`, 12 * 3600 * 1000).catch(() => true);
      if (!mine) { log.info({ day }, '  Midnight reached: another copy is closing the day.'); scheduleMidnightArchive(); return; }
    }
    log.info('  Midnight reached (PH Time): Auto-closing the day...');

    try {
      // Steps A and B: cancel what was never paid or sent, archive what is done;
      // a sent order carries over (lib/dayClose.js).
      await closeDayOrders(Order, { by: AUTO_CLOSE_NAME, keepPending: BUSINESS_TYPE === 'log', onError: (err) => log.error({ err }, 'Order-number release failed') });
      try { await ctx.syncAllOrderHolds?.(); } catch (err) { log.error({ err }, 'Stock hold sync during midnight close failed'); }
      emitToAll('ordersArchived'); // Tell all iPads/phones to clear their screens

      // Step B2: Let expired stock reservations go.
      // The sweep is otherwise lazy - it runs when someone opens the
      // Reservations screen - so on a deployment where nobody does, stock stays
      // held past its expiry and quietly fails to be sellable. The close is the
      // natural daily cadence for it.
      try { await ctx.sweepExpiredReservations?.(); }
      catch (err) { log.error({ err }, 'Reservation sweep during midnight close failed'); }

      // Step C: Take the Midnight Inventory Snapshot
      const allItems = await Inventory.find();
      const todayDate = new Date();
      todayDate.setHours(0, 0, 0, 0); 
      for (const item of allItems) {
        await InventoryMovement.create({
          date: todayDate,
          inventoryId: item._id,
          itemName: item.itemName,
          systemEndingBalance: item.stockQty,
        });
      }

      // Step D: 🚨 LOCK THE REGISTER IN THE EOD RECORD 🚨
      // The day being closed is the one that just ENDED - this runs a moment
      // after the business's own midnight, so "today" on the business clock is
      // already the new day. Locking under that date would lock a day that has
      // not been traded yet and leave the day just closed unlocked.
      const closedDateStr = businessClosingDateStr();
      await EODRecord.findOneAndUpdate(
        { dateString: closedDateStr },
        { status: 'LOCKED', lockedAt: new Date(), lockedBy: 'SYSTEM AUTO-CLOSE' },
        { upsert: true, returnDocument: 'after' }
      );

      log.info(`  Register locked automatically for ${closedDateStr}`);
      emitToMgr('erpUpdated'); // Refreshes the Admin UI to show "EOD Locked"

      // Step E: Telegram daily summary webhook (set TELEGRAM_WEBHOOK_URL in .env)
      if (process.env.TELEGRAM_WEBHOOK_URL) {
        try {
          const todayStart = new Date(closedDateStr + 'T00:00:00.000');
          const todayOrds  = await Order.find({ isArchived: true, createdAt: { $gte: todayStart } }).lean();
          const completed  = todayOrds.filter(o => o.status === 'Completed' && !o.isComplimentary);
          const revenue    = completed.reduce((s, o) => s + (o.total || 0), 0);
          const cashSales  = completed.filter(o => o.paymentMethod === 'Cash').reduce((s, o) => s + (o.total || 0), 0);
          const voids      = todayOrds.filter(o => o.status === 'Voided').length;
          const prodCount  = {};
          completed.forEach(o => (o.items || []).forEach(i => { const n = (i.name || '').replace(/\s*\(.*?\)\s*/g, '').trim(); prodCount[n] = (prodCount[n] || 0) + i.quantity; }));
          const topProd    = Object.entries(prodCount).sort(([, a], [, b]) => b - a)[0];
          const msg = [
            `📊 *${closedDateStr} Daily Summary*`,
            `💰 Revenue: ₱${revenue.toFixed(2)}`,
            `📦 Orders: ${completed.length} completed${voids > 0 ? `, ${voids} voided` : ''}`,
            `💵 Cash: ₱${cashSales.toFixed(2)} | Non-Cash: ₱${(revenue - cashSales).toFixed(2)}`,
            topProd ? `🏆 Top item: ${topProd[0]} (${topProd[1]}x)` : '',
          ].filter(Boolean).join('\n');
          await fetch(process.env.TELEGRAM_WEBHOOK_URL, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: msg, parse_mode: 'Markdown' })
          });
          log.info('Telegram daily summary sent');
        } catch (tErr) { log.warn({ err: tErr }, 'Telegram webhook failed (non-fatal)'); }
      }

    } catch (error) {
      log.error({ err: error }, 'Auto-Archive Error');
    }

    // 3. Schedule it again for tomorrow!
    scheduleMidnightArchive();
  }, msToMidnight);
}

// --- 🛡️ STRICT ORDER VALIDATION ENGINE (VAT-INCLUSIVE) 🛡️ ---
// ---   STRICT ORDER VALIDATION ENGINE (VAT-EXCLUSIVE)   ---
const validateOrderMath = (order) => {
  const TOLERANCE = 0.05;

  if (order.subtotal === undefined || order.total === undefined || order.vatAmount === undefined) {
    return { valid: false, error: "Missing critical financial fields (Subtotal, Total, or VAT)." };
  }

  let expectedGross = 0;
  let baseAfterLineDisc = 0;
  let discountableBase = 0;
  let exemptBase = 0;

  for (const item of order.items) {
    if (item.price === undefined || item.quantity === undefined) return { valid: false, error: "Line item missing price or quantity." };

    const addOnTotal = (item.selectedAddOns || []).reduce((sum, a) => sum + Number(a.price || 0), 0);
    const itemBase = (item.price + addOnTotal) * item.quantity;
    expectedGross += itemBase;

    // Same MAX rule as the totals recalc - server-resolved per-product/per-client
    // discount and the cashier per-item override coexist; take the higher.
    const prodPct = Number(item.productDiscountPercent || 0);
    const cashierPct = Number(item.discountPercent || 0);
    const linePct = Math.max(prodPct, cashierPct);
    const lineDisc = +(itemBase * linePct / 100).toFixed(2);
    baseAfterLineDisc += itemBase - lineDisc;
    if (linePct === 0 && item.hasDiscount !== false) discountableBase += itemBase;
    if (item.vatExempt === true) exemptBase += itemBase - lineDisc;
  }

  // Re-derive through the SAME function the create path used, rather than
  // restating the rules here. The previous duplicate drifted out of step with
  // the real calculation, which is exactly how a validator starts rejecting
  // correct orders. The order carries its own rate and basis, so a historical
  // receipt still validates after the settings change.
  const expected = order.isComplimentary
    ? { total: 0, vatAmount: 0, discount: +baseAfterLineDisc.toFixed(2) }
    : computeOrderVat({
        grossInclusive: baseAfterLineDisc,
        discountableGross: discountableBase,
        exemptGross: exemptBase,
        discountPercent: Number(order.discountPercent || 0),
        flatDiscount: 0,
        vatEnabled: Number(order.vatRate || 0) > 0,
        vatRate: Number(order.vatRate || 0),
        isVatExempt: !!order.isVatExempt,
        scPwdOrder: order.scPwdOrder === 'discount-first' ? 'discount-first' : 'vat-first',
        vatInclusive: order.isVatInclusive !== false,
      });

  // A VATable delivery charge carries VAT of its own; zero for everyone else.
  const feeVat = deliveryFeeVat(order);

  if (Math.abs(expectedGross - order.subtotal) > TOLERANCE) return { valid: false, error: `Gross mismatch. Expected P${expectedGross.toFixed(2)}, got P${order.subtotal}` };
  const expectedVat = expected.vatAmount + feeVat;
  if (Math.abs(expectedVat - order.vatAmount) > TOLERANCE) return { valid: false, error: `VAT invalid. Expected P${expectedVat.toFixed(2)}, got P${order.vatAmount}` };
  // The delivery fee is added after VAT and discounts. When the business bills
  // it as VATable, exclusive pricing puts that VAT on top of the fee as well.
  const expectedTotal = expected.total + (Number(order.deliveryFee) || 0)
    + (order.isVatInclusive === false ? feeVat : 0);
  if (Math.abs(expectedTotal - order.total) > TOLERANCE) return { valid: false, error: `Total invalid. Expected P${expectedTotal.toFixed(2)}, got P${order.total}` };

  return { valid: true };
};
// Start the timer when the server boots up
scheduleMidnightArchive();
// And catch up on a midnight the server missed: on start, then every hour.
async function catchUpDayClose() {
  try {
    const ac = await Settings.findOne({ key: 'autoCloseEnabled' }).lean();
    if (ac && ac.value === false) return;
    const put = await putAwayFinished(Order, { before: businessDayStart(businessDateStr(new Date())) });
    if (put) { log.info({ put }, 'Finished orders from earlier days put away (missed midnight close)'); emitToAll('ordersArchived'); }
  } catch (err) { log.error({ err }, 'Day-close catch-up failed'); }
}
setTimeout(catchUpDayClose, 30 * 1000).unref?.();
setInterval(catchUpDayClose, 60 * 60 * 1000).unref?.();

// --- SHIFT MANAGEMENT ROUTES ---






// ── CHART OF ACCOUNTS (canonical + custom child accounts) ─────────────────────
// Debit-normal classes: assets (1), cost-of-sales / expenses (5,6,7,9). The rest
// (liabilities 2, equity 3, revenue 4, other income 8) are credit-normal.
const normalBalanceForCode = (code) => (/^[15679]/.test(String(code)) ? 'Debit' : 'Credit');



















// --- USER / ADMIN ROUTES ---
















// Expand an order line into per-product report lines.
//  • Non-combo: one line for the matched product (size-aware recipe + add-on revenue).
//  • Combo: one line per component - the bundle price is allocated across components
//    by their standalone selling price, and COGS comes from each component's recipe.
// Keeps combo sales visible in product/category analytics.
function reportLinesForItem(item, prods, prodMap, invMap, addOnMap) {
  const recipeCost = (recipe) => (recipe || []).reduce((s, ing) => {
    const iv = invMap[ing.invId]; return s + (iv ? (ing.qty || 0) * (iv.unitCost || 0) : 0);
  }, 0);
  // COGS for one unit: recipe cost if the product has a BOM, else the LOG 1:1
  // fallback - the product IS a stocked good (matched by code/name), so one unit
  // costs unitCost × unitMultiplier. invMap is keyed by _id AND itemCode/itemName.
  const lineCost = (recipe, product) => {
    if ((recipe || []).some(r => r.invId)) return recipeCost(recipe);
    const inv = product && (invMap[product.productCode] || invMap[product.name]);
    return inv ? (inv.unitCost || 0) * baseUnitsPerSale(product, inv) : 0;
  };
  const qty = item.quantity || 0;

  if (item.isCombo && (item.comboItems || []).length) {
    const comps = item.comboItems.map(c => {
      const p = prodMap[c.productId] || prods.find(pr => sameName(pr.name, c.name));
      let stand = p?.basePrice || 0;
      let recipe = p?.baseRecipe || [];
      if (c.sizeName && p?.sizes) { const sz = p.sizes.find(s => sameName(s.name, c.sizeName)); if (sz) { stand = sz.price || stand; if (sz.recipe?.length) recipe = sz.recipe; } }
      return { product: p, name: c.name, cqty: (c.quantity || 1), stand, recipe };
    });
    const weightTotal = comps.reduce((s, c) => s + c.stand * c.cqty, 0);
    const comboRevenue = (item.price || 0) * qty;
    return comps.map(c => {
      const share = weightTotal > 0 ? (c.stand * c.cqty) / weightTotal : 1 / comps.length;
      return {
        name: c.name || 'Unknown', category: c.product?.category || 'Uncategorized',
        qty: c.cqty * qty, revenue: comboRevenue * share, cogs: lineCost(c.recipe, c.product) * c.cqty * qty,
      };
    });
  }

  const base = (item.name || '').replace(/\s*\(.*?\)\s*/g, '').trim();
  const prod = prodMap[item.productId] || prods.find(p => sameName(p.name, base));
  const aoT = (item.selectedAddOns || []).reduce((s, a) => s + Number(a.price || 0), 0);
  // An add-on's recipe is resolved exactly the way the stock deduction resolves
  // it (see features/orders.js): a product add-on first, else a modifier-group
  // option, which is stored as "Group name: Option name".
  // Three tiers, the same three and in the same order: the product's own copy,
  // a modifier option, then the add-on's own recipe from Menu Setup. That last
  // one is where an Extra Shot's coffee is actually written down - the copy a
  // product keeps is created empty - so without it the till deducted beans the
  // report never charged for, and margin read high on the very items these
  // reports exist to judge. `addOnMap` is name -> recipe, or absent, in which
  // case this behaves as it did before.
  const addOnRecipe = (product, addOnName) => {
    const direct = product?.addOns?.find(a => sameName(a.name, addOnName))?.recipe;
    if (direct?.length) return direct;
    if (typeof addOnName === 'string' && addOnName.includes(': ')) {
      const [grpName, optName] = addOnName.split(': ');
      const grp = (product?.modifierGroups || []).find(g => g && sameName(g.name, grpName));
      return grp?.options?.find(o => sameName(o.name, optName))?.recipe || [];
    }
    return addOnMap?.[nameKeyOf(addOnName)] || addOnMap?.[addOnName] || [];
  };
  // Per unit, matching how add-on revenue is counted above.
  const addOnCost = (item.selectedAddOns || [])
    .reduce((s, a) => s + recipeCost(addOnRecipe(prod, a.name)), 0);
  let recipe = prod?.baseRecipe || [];
  const sm = (item.name || '').match(/\(([^)]+)\)$/);
  if (sm && prod?.sizes) { const sz = prod.sizes.find(s => sameName(s.name, sm[1])); if (sz?.recipe?.length) recipe = sz.recipe; }
  return [{
    name: base || 'Unknown', category: prod?.category || 'Uncategorized',
    qty, revenue: ((item.price || 0) + aoT) * qty, cogs: (lineCost(recipe, prod) + addOnCost) * qty,
  }];
}







// ── REPORT: SALES SUMMARY BY CHANNEL (Cash / E-Wallet / Bank / Delivery) ──────
// Per-order rows (client can roll up to per-day). Splits each order's payment(s)
// into the four channels, keeping the per-method detail (GCash/Maya/Grab/...).
const paymentChannel = (method) => {
  // A check, once collected, is physically handled the same way cash is -
  // it goes in the drawer/bag with the cash, not into a wallet balance. It
  // books to its own COA account (115000 Checks on Hand, see chartOfAccounts.js)
  // so the ledger keeps it distinct from real cash, but this report is about
  // how the money moved through the till, so it groups with Cash, not E-Wallet.
  if (!method || method === 'Cash' || method === 'Check') return 'cash';
  if (method === 'Bank Transfer') return 'bank';
  if (['Grab Delivery', 'Foodpanda', 'Manual Delivery'].includes(method)) return 'delivery';
  return 'ewallet'; // GCash, Maya, Maribank, E-Wallet, Other E-Wallet, etc.
};



// ── STAFF CLOCK-IN / CLOCK-OUT ────────────────────────────────────────────────
// Parse an optional client-supplied timestamp for offline clock events. Only
// accepts a valid date within the last 24h and not in the future; otherwise null
// (caller falls back to server "now"). Prevents backdating abuse.
const parseClockAt = (raw) => {
  if (!raw) return null;
  const t = new Date(raw);
  if (isNaN(t.getTime())) return null;
  const now = Date.now();
  if (t.getTime() > now + 60000) return null;            // not in the future
  if (t.getTime() < now - 24 * 60 * 60 * 1000) return null; // not older than 24h
  return t;
};

// Total break minutes already completed in this shift (excludes an in-progress break).
const completedBreakMinutes = (entry) =>
  (entry.breaks || []).reduce((s, b) => s + (b.end ? (b.minutes || 0) : 0), 0);
const openBreak = (entry) => (entry.breaks || []).find(b => b.start && !b.end);
const BREAK_CAP_MIN = 60; // staff get up to 1 hour of break per shift





// ── REVOLVING FUND SCHEMAS ────────────────────────────────────────────────────
const RevolvingFundSchema = new mongoose.Schema({
  name:           { type: String, required: true },   // e.g. "Kasa Lokal Petty Cash"
  initialAmount:  { type: Number, required: true },   // the fixed float amount
  currentBalance: { type: Number, required: true },   // live running balance
  description:    { type: String, default: '' },      // purpose / notes
  isActive:       { type: Boolean, default: true },
  createdBy:      { type: String },
}, { timestamps: true });

const RevolvingFund = mongoose.model('RevolvingFund', RevolvingFundSchema);

const RevolvingFundTxSchema = new mongoose.Schema({
  fundId:      { type: mongoose.Schema.Types.ObjectId, ref: 'RevolvingFund', required: true, index: true },
  type:        { type: String, enum: ['disbursement', 'replenishment', 'adjustment'], required: true },
  amount:      { type: Number, required: true },       // always positive
  description: { type: String, required: true },
  categoryCode:{ type: String, default: '760000' },      // expense account for disbursements
  performedBy: { type: String },
  date:        { type: Date, default: Date.now },
  balanceAfter:{ type: Number },                       // snapshot of fund balance after this tx
  journalRef:  { type: mongoose.Schema.Types.ObjectId, ref: 'JournalEntry' },
  // For the liquidation report: who was paid and their OR / invoice number.
  payee:       { type: String, default: '' },
  refNo:       { type: String, default: '' },
  // Every spend is checked against its receipt before the fund may be topped
  // up. Deliberately NO schema default: mongoose would stamp 'Unvalidated'
  // onto every historic row as it loads, and those were settled long ago. A
  // row without a status is treated as validated.
  validation: {
    status:      { type: String, enum: ['Unvalidated', 'Validated', 'Rejected'] },
    by:          { type: String, default: '' },
    at:          { type: Date },
    reason:      { type: String, default: '' },
    reversalRef: { type: String, default: '' },         // the JE that moved a rejected spend off the books
    returnedRef: { type: String, default: '' },         // the JE that put it back into the fund
  },
}, { timestamps: true });
// Set on creation rather than by default (see above), so every path that
// spends from a fund - the Revolving Funds screen, an approved petty-cash
// slip, stock paid for out of a fund - lands in the validation queue.
RevolvingFundTxSchema.pre('validate', function () {
  if (this.isNew && this.type === 'disbursement' && !this.validation?.status) {
    this.set('validation.status', 'Unvalidated');
  }
});

const RevolvingFundTx =mongoose.model('RevolvingFundTx', RevolvingFundTxSchema);

// ── REQUISITION SLIPS ─────────────────────────────────────────────────────────
// A gate in front of two kinds of money/stock movement that used to happen
// immediately: a petty-cash disbursement and a new purchase order. Staff files
// a slip (Pending); only once someone with accounting.manage approves it does
// the actual movement happen (fund balance drops / a real PurchaseOrder is
// created) - mirrors the existing Bill approve/reject shape (BillSchema above)
// so the pattern stays consistent across the app. `preparedBy` is the
// requester's name for the printed slip's "Prepared By" line; `approvedBy` -
// once set - is the "Approved By" line beneath it.
const REQ_SLIP_STATUSES = ['Pending', 'Approved', 'Rejected'];
const RequisitionSlipSchema = new mongoose.Schema({
  // Procurement slips: paid on delivery, carried onto the PO it becomes.
  payOnDelivery: { type: Boolean, default: false },
  payOnDeliveryAccount: { type: String, default: '' },
  orderDiscount: { type: Number, default: 0 },
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  slipNumber: { type: String, index: true },              // REQ-2026-000001
  // 'new-fund' establishes a brand-new RevolvingFund - staff-initiated fund
  // creation used to be immediate (no approval), same gap this whole slip
  // system closed for disbursements. Reuses the same petty-cash-shaped
  // fields below: fundName/amount/description as the fund's name/opening
  // amount/note, categoryCode as the funding source account (mirrors how
  // POST /api/revolving-funds itself takes a sourceAccount).
  // 'fund-replenish' tops up an EXISTING fund. Deliberately the mirror image
  // of 'petty-cash': money going OUT of a fund (disbursement) never needs
  // approval here - it's capped by currentBalance and posts immediately via
  // POST /api/revolving-funds/:id/disburse - but money coming IN (replenish)
  // always does, because it's the side that actually draws down a real cash/
  // bank account. Same fields as petty-cash: fundId/fundName/amount/
  // description/categoryCode (source account this time, not an expense).
  type: { type: String, enum: ['petty-cash', 'procurement', 'new-fund', 'fund-replenish'], required: true, index: true },
  status: { type: String, default: 'Pending', enum: REQ_SLIP_STATUSES, index: true },

  // petty-cash / new-fund fields
  fundId: { type: mongoose.Schema.Types.ObjectId, ref: 'RevolvingFund', default: null },
  fundName: { type: String, default: '' },
  amount: { type: Number, default: 0 },
  description: { type: String, default: '' },
  categoryCode: { type: String, default: '' },
  // petty-cash only: carried onto the fund spend for the liquidation report.
  payee: { type: String, default: '' },
  refNo: { type: String, default: '' },

  // procurement fields
  supplier: { type: String, default: '' },
  supplierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
  expectedDate: { type: Date, default: null },
  lines: [{
    // What the line buys, carried all the way from the requisition to the PO it
    // becomes. Dropped here, every approved slip produced a stock line - so
    // equipment requisitioned as equipment arrived as inventory.
    purchaseType: { type: String, enum: ['inventory', 'fixedAsset', 'expense'], default: 'inventory' },
    assetAccountCode: { type: String, default: '' },
    expenseAccountCode: { type: String, default: '' },
    usefulLifeMonths: { type: Number, default: null },
    salvageValue: { type: Number, default: 0 },
    invId: { type: mongoose.Schema.Types.ObjectId, ref: 'Inventory', default: null },
    itemName: { type: String, default: '' },
    itemCode: { type: String, default: '' },
    unit: { type: String, default: '' },
    packSize: { type: Number, default: null },
    orderedQty: { type: Number, default: 0 },
    unitCost: { type: Number, default: 0 },   // net of discounts
    listUnitCost: { type: Number, default: null },
    saveCost: { type: Boolean, default: false },   // keep this price on the supplier (lib/supplierCosts.js)
    discountPercent: { type: Number, default: 0 },
    expiryDate: { type: Date, default: null },
    productionDate: { type: Date, default: null },
    // Carried through unchanged to the PurchaseOrder line on approval - only
    // meaningful for a brand-new item (no invId), where receiving needs to
    // know how to create the Inventory doc it becomes.
    expiryWarnDays: { type: Number, default: null },
    lowStockThreshold: { type: Number, default: null },
    stockLocation: { type: String, default: null },
    stockCategory: { type: String, default: null },
    creditAccount: { type: String, default: null },
  }],
  estTotal: { type: Number, default: 0 },
  // The budget check made when the slip was filed (features/budgets.js): what
  // each account it charges had budgeted, spent and already asked for that
  // month. An over-budget slip is approved only with an explicit reason.
  budgetCheck: [{
    accountCode: String, accountName: String, hasBudget: Boolean,
    budget: Number, spent: Number, committed: Number, requested: Number, available: Number, over: Boolean,
  }],
  overBudgetAcceptedBy: { type: String, default: '' },
  overBudgetReason:     { type: String, default: '' },

  notes: { type: String, default: '' },
  preparedBy: { type: String, default: '' },               // requester's name - the slip's "Prepared By" line
  preparedById: { type: String, default: '' },             // requester's user id - they may not approve their own slip
  approvedBy: { type: String, default: '' },                // the slip's "Approved By" line, once set
  approvedAt: { type: Date, default: null },
  rejectedBy: { type: String, default: '' },
  rejectedAt: { type: Date, default: null },
  rejectionReason: { type: String, default: '' },
  // What approval actually created - a RevolvingFundTx id or a PurchaseOrder
  // id/number, so the slip links straight through to the real record.
  resultRefId: { type: String, default: '' },
  resultRefLabel: { type: String, default: '' },
}, { timestamps: true });
RequisitionSlipSchema.index({ businessType: 1, status: 1, createdAt: -1 });
const RequisitionSlip = mongoose.model('RequisitionSlip', RequisitionSlipSchema);

// Production Orders (logistics deployments) - "take these raw materials from
// inventory, turn them into this finished item, in this batch". Filed by any
// staff member (Pending), but - same gate as RequisitionSlip above - nothing
// actually moves until someone holding production.approve signs off.
//
// Two SEPARATE status tracks, mirroring the Purchase Order pattern
// (Ordered → Processing → Complete/Incomplete, reconciled by hand against
// what actually arrived):
//   `status` - the approval decision: Pending → Approved/Rejected. Approving
//     is what actually consumes the materials (the planned recipe is what's
//     spent, known up front - re-validated against current stock).
//   `fulfillmentStatus` - only meaningful once Approved: Processing (materials
//     spent, output not yet confirmed) → Complete/Partial once someone types
//     in the ACTUAL quantity produced (can differ from the planned outputQty -
//     yield is never guaranteed) and it's credited to inventory at that real
//     figure, not the estimate.
const PRODUCTION_ORDER_STATUSES = ['Pending', 'Approved', 'Rejected'];
const PRODUCTION_FULFILLMENT_STATUSES = ['Processing', 'Partial', 'Complete'];
const ProductionOrderSchema = new mongoose.Schema({
  businessType: { type: String, default: () => BUSINESS_TYPE, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true, default: null },
  orderNumber: { type: String, index: true },              // PROD-2026-000001
  status: { type: String, default: 'Pending', enum: PRODUCTION_ORDER_STATUSES, index: true },
  // Stamped equal to orderNumber once created - the batch every material
  // consumption AND the output's own new stock batch are tagged with, so
  // "what went into batch PROD-2026-000014" is answerable from Stock Card
  // alone, both directions.
  batchNumber: { type: String, default: '' },

  materials: [{
    // Null for a line that is not stock - the water in a cold brew. It is part
    // of how the batch is made, so it is recorded with it, but there is
    // nothing to take it from and nothing it costs.
    invId: { type: mongoose.Schema.Types.ObjectId, ref: 'Inventory', default: null },
    itemName: { type: String, default: '' },
    qty: { type: Number, default: 0 },                     // base units (g/ml/pcs); as written for a non-stock line
    unit: { type: String, default: '' },
    nonStock: { type: Boolean, default: false },
  }],
  // For an order that creates a new item: save these materials as that
  // item's recipe once it exists, which is not until the yield is confirmed.
  saveRecipe: { type: Boolean, default: false },

  // 'existing' adds outputQty onto an already-tracked item (outputInvId set
  // at filing time); 'new' creates a brand-new Inventory item on approval -
  // outputInvId is null until then, filled in once it exists.
  outputType: { type: String, enum: ['new', 'existing'], required: true },
  outputInvId: { type: mongoose.Schema.Types.ObjectId, ref: 'Inventory', default: null },
  outputName: { type: String, default: '' },
  // The EXPECTED output, base units - optional. The real figure is only known
  // after the batch is made (roasting and drying lose moisture), so it is
  // entered at reconcile as actualOutputQty. null = no expectation given.
  outputQty: { type: Number, default: null },
  outputUnit: { type: String, default: '' },
  // The unit the person actually TYPED the quantity in - "ml", "L", "pcs".
  // outputQty is always base units, but reconciling asks for the same figure
  // again, and it has to be asked for in the same unit it was planned in.
  // Without this the reconcile step picked its own unit (pieces, from the pack
  // size in the item's name): a batch planned as 1700 ml came back as "1.7
  // pcs", the operator retyped the 1700 they had in mind, and it was multiplied
  // by the pack size into 1700 L of stock.
  outputEnteredUnit: { type: String, default: '' },
  // 'new' only - base units per ONE piece (e.g. 377 for "...377G"), carried
  // onto the created Inventory item's own packSize so later production runs
  // against it can be counted in pieces too, same as every packed item.
  outputPackSize: { type: Number, default: null },
  outputStockCategory: { type: String, default: '' },
  outputStockLocation: { type: String, default: '' },
  outputExpiryDate: { type: Date, default: null },
  productionDate: { type: Date, default: () => new Date() },

  notes: { type: String, default: '' },
  requestedBy: { type: String, default: '' },
  approvedBy: { type: String, default: '' },
  approvedAt: { type: Date, default: null },
  rejectedBy: { type: String, default: '' },
  rejectedAt: { type: Date, default: null },
  rejectionReason: { type: String, default: '' },

  // ── Fulfillment (post-approval reconciliation) ──────────────────────────
  fulfillmentStatus: { type: String, enum: PRODUCTION_FULFILLMENT_STATUSES, default: null },
  // Total cost of the materials actually consumed at approval - captured
  // then (not re-derived later, unitCost can drift) so reconciliation can
  // compute the output's real unit cost from whatever quantity actually
  // came out, however far that turns out to be from the plan.
  totalMaterialsCost: { type: Number, default: 0 },
  actualOutputQty: { type: Number, default: null },        // base units - null until reconciled
  reconciledBy: { type: String, default: '' },
  reconciledAt: { type: Date, default: null },

  // Moisture/variance - the gap between what was planned and what actually
  // came out, named for the common real-world cause in this kind of
  // production (roasting, drying, etc. loses weight to moisture as it
  // processes). Positive = came in under plan (loss); negative = came in
  // over (a gain - still worth surfacing, e.g. a generous fill or a
  // measurement error upstream). null until reconciled, alongside
  // actualOutputQty above.
  moistureLoss: { type: Number, default: null },            // base units: outputQty - actualOutputQty
  moistureLossPercent: { type: Number, default: null },     // moistureLoss / outputQty * 100
  // What the loss was measured against: 'expected' (the expected output) or
  // 'input' (the materials in the output's own unit, when no expectation was
  // given). null when neither was available.
  moistureBasis: { type: String, default: null },
}, { timestamps: true });
ProductionOrderSchema.index({ businessType: 1, status: 1, createdAt: -1 });
const ProductionOrder = mongoose.model('ProductionOrder', ProductionOrderSchema);

// ── REVOLVING FUND ROUTES ─────────────────────────────────────────────────────








// --- 404 FALLBACK (unmatched routes) ---

// --- FEATURE ROUTE MODULES ---------------------------------------------------
// Routes were moved verbatim into ./features/*. They close over nothing: every
// model/helper/middleware they use is passed via this ctx object. Registration
// order preserves the original in-file route order per feature.
// Step-up for destructive actions (purge, restore): the signed-in person types
// their password again. A session alone - hijacked, or left open - is not enough.
const confirmPassword = async (req, password) => {
  if (!password || !req.user?._id) return false;
  const u = await User.findById(req.user._id).select('password').lean();
  return !!u?.password && bcrypt.compare(String(password), u.password);
};

const ctx = {
  currentTokenVersion,
  confirmPassword,
  endAccessToken,
  Budget,
  LeaveRequest,
  OvertimeRequest,
  ManualJournal,
  MANUAL_JOURNAL_STATUSES,
  Attachment,
  ATTACHMENT_ENTITIES,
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
  consumeSpecificBatch,
  soonestExpiry,
  sortBatchesFEFO,
  batchesTotal,
  requireStaff,
  evaluateClientAccess,
  computePercentageTax,
  PERCENTAGE_TAX_RATE,
  computeOrderVat,
  extractVat,
  normaliseVatRate,
  DEFAULT_VAT_RATE,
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
  unitTypeOf,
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
  invalidateBranchCodeCache,
  loginLimiter,
  pinLimiter,
  orderLimiter,
  generalApiLimiter,
  runStartupTasks,
  migrateHubClearingAccount,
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
  SaleSchema,
  Sale,
  OrderSchema,
  Order,
  QRSessionSchema,
  QRSession,
  InventorySchema,
  Inventory,
  StorageLocationSchema,
  StorageLocation,
  StockCategorySchema,
  StockCategory,
  PriceTierSchema,
  PriceTier,
  StockTransferSchema,
  StockTransfer,
  STOCK_TRANSFER_STATUSES,
  BackdateQueueItemSchema,
  BackdateQueueItem,
  LinkedBusinessSchema, LinkedBusiness,
  HubInviteSchema, HubInvite,
  CrossTransferSchema, CrossTransfer,
  moveCashOnHandOutOfUnassigned,
  TRANSFER_REQUEST_STATUSES,
  TransferRequestSchema,
  TransferRequest,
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
  ScheduledShiftSchema,
  ScheduledShift,
  SCHEDULED_SHIFT_STATUSES,
  ownerUserIds,
  ownerIdentity,
  ChangeRequestSchema,
  ChangeRequest,
  CHANGE_REQUEST_STATUSES,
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
  CollectionReminderSchema,
  CollectionReminder,
  RefreshSessionSchema,
  RefreshSession,
  RoleSchema,
  Role,
  AuditLogSchema,
  AuditLog,
  DiscountSchema,
  Discount,
  DiscountRuleSchema,
  DiscountRule,
  EODRecordSchema,
  EODRecord,
  CounterSchema,
  Counter,
  SupplierSchema,
  Supplier,
  PurchaseOrderSchema,
  PurchaseOrder,
  PO_STATUSES,
  BillSchema,
  Bill,
  BILL_STATUSES,
  CheckVoucherSchema,
  CheckVoucher,
  ADVANCE_TYPES,
  FIXED_ASSET_STATUSES,
  FIXED_ASSET_CLASSES,
  BankReconciliation,
  PayrollRun,
  PAYROLL_RUN_STATUSES,
  Quotation,
  QUOTATION_STATUSES,
  FixedAssetSchema,
  FixedAsset,
  ADVANCE_STATUSES,
  ADVANCE_ACCOUNTS,
  AdvanceSchema,
  Advance,
  Reservation,
  RESERVATION_STATUSES,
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
  RequisitionSlipSchema,
  RequisitionSlip,
  REQ_SLIP_STATUSES,
  ProductionOrderSchema,
  ProductionOrder,
  PRODUCTION_ORDER_STATUSES,
  PRODUCTION_FULFILLMENT_STATUSES,
  verifyToken,
  verifyClientToken,
  requireSuperAdmin,
  requireSuperOrAdmin,
  verifyOrderAuth,
  requirePermission,
  requireAnyPermission,
  requireUserAdmin,
  guardStaffEscalation,
  resolvePermissions,
  hasPermission,
  PERMISSIONS,
  PERMISSION_KEYS,
  ROLE_DEFAULT_PERMISSIONS,
  refreshCustomRolePerms,
  // live getter: refreshPaymentMap() reassigns this module-level variable
  get PAYMENT_MAP_CACHE() { return PAYMENT_MAP_CACHE; },
};
// ── Page permissions, enforced on the server ────────────────────────────────
// Report endpoints guarded only by their tab's permission (reports.view) let a
// role narrowed to one page - the Driver preset: "the delivery sheet, no other
// report" - call the API directly and read the P&L, balance sheet and books
// health. Each endpoint here also needs the page (or permission) that shows
// it; holding any one of the listed keys is enough. Checked before the route's
// own guards; a token that does not verify is left to the route (401).
const ROUTE_PERMISSIONS = {
  '/api/reports/pnl': ['screen.reports.pnlmonthly'],
  '/api/reports/balance-sheet': ['screen.reports.bsmonthly'],
  '/api/reports/books-health': ['screen.ledger.bookshealth'],
  '/api/reports/inventory-turnover': ['analytics.view'],
  '/api/reports/sales-trend': ['analytics.view'],
  '/api/reports/purchase-order': ['procurement.view'],
  '/api/insights/what-changed': ['owner.view'],
  '/api/insights/product-profitability': ['owner.view'],
};
// Back-office reads that used to check only 'is staff' (2026-11 audit, M20):
// a till or a driver could read linked branches' revenue, stock counts,
// production, petty-cash funds and the setup checklist. Each needs one of the
// permissions of the screen that shows it (navRegistry.js). Reads the till does
// use - products, discounts, settings, the chart of accounts behind every
// 'paid from' list, client accounts for on-account sales - stay open to staff,
// and the change-request and requisition lists already narrow to the caller's own.
const READ_PERMISSIONS = [
  [/^\/api\/hub\/network-summary$/, ['owner.view', 'accounting.view', 'screen.hub.compare', 'screen.hub.books']],
  [/^\/api\/hub\/(info|transfers|transfer-requests|catalog|catalog\/links)$/, ['inventory.view', 'products.manage', 'owner.view']],
  [/^\/api\/inventory\/eod-(data|history)(\/.*)?$/, ['inventory.view', 'inventory.count']],
  [/^\/api\/stock-transfers$/, ['inventory.view']],
  [/^\/api\/production-orders(\/[^/]+)?$/, ['production.view', 'inventory.view']],
  [/^\/api\/revolving-funds$/, ['funds.spend', 'accounting.view', 'requisitions.view', 'requisitions.approve']],
  [/^\/api\/sales$/, ['products.view', 'analytics.view', 'reports.view']],
  [/^\/api\/settings\/(readiness|document-series)$/, ['settings.manage']],
  [/^\/api\/roles$/, ['users.manage', 'settings.manage']],
];
const readPermissionsFor = (req) => {
  if (req.method !== 'GET') return null;
  for (const [re, perms] of READ_PERMISSIONS) if (re.test(req.path)) return perms;
  return null;
};

app.use((req, res, next) => {
  const needed = ROUTE_PERMISSIONS[req.path] || readPermissionsFor(req);
  if (!needed) return next();
  const h = String(req.headers.authorization || '');
  if (!h.startsWith('Bearer ')) return next();
  let decoded;
  try { decoded = jwt.verify(h.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] }); } catch { return next(); }
  if (needed.some((p) => hasPermission(decoded, p))) return next();
  return res.status(403).json({ success: false, error: `Forbidden: needs one of ${needed.map((p) => `"${p}"`).join(', ')}.` });
});

// The duplicate checker (lib/dupes.js) runs ahead of each create route: a
// name that reads the same as one on file, or a transaction matching one
// already recorded that day, is answered 409 and the app asks "save anyway?".
{
  const g = [verifyToken, requireStaff];
  app.post('/api/products', ...g, nameGuard({ model: 'Product', field: 'name', label: 'Product' }));
  app.post('/api/categories', ...g, nameGuard({ model: 'Category', field: 'name', label: 'Category', ownCheck: true }));
  app.post('/api/inventory', ...g, nameGuard({ model: 'Inventory', field: 'itemName', label: 'Stock item', ownCheck: true }));
  app.post('/api/suppliers', ...g, nameGuard({ model: 'Supplier', field: 'name', label: 'Supplier', ownCheck: true }));
  app.post('/api/client-accounts', ...g, nameGuard({ model: 'ClientAccount', field: 'name', label: 'Client', ownCheck: true }));
  app.post('/api/admin/backdate-sale', ...g, transactionGuard(findDuplicateBackdatedSale));
  app.post('/api/bills', ...g, transactionGuard(findDuplicateBill));
  app.post('/api/expenses', ...g, transactionGuard(findDuplicateExpense));
  app.post('/api/inventory/restock/:id', ...g, transactionGuard(findDuplicateRestock));
}

registerTenants(ctx);
registerAddons(ctx);
registerUsers(ctx);
// After anything is done to an order, what is held for it is brought in line
// (features/reservations.js): one place, so no route can forget to.
app.use((req, res, next) => {
  const m = req.method !== 'GET' && /^\/api\/(?:client\/)?orders\/([a-f0-9]{24})(?:\/|$)/i.exec(req.path);
  if (m) res.on('finish', () => { if (res.statusCode < 400) Promise.resolve(ctx.syncOrderHold?.(m[1])).catch((err) => log.error({ err, orderId: m[1] }, 'Stock hold sync failed')); });
  next();
});
registerClientPortal(ctx);
registerPricing(ctx);
registerInventory(ctx);
registerProducts(ctx);
registerQrSessions(ctx);
registerOrders(ctx);
registerFinance(ctx);
registerAttachments(ctx);
registerBudgets(ctx);
registerExceptions(ctx);
registerRangeReport(ctx);
registerDuplicateSales(ctx);
registerSaleAccounts(ctx);
registerChangePayment(ctx);
registerChangePrices(ctx);
registerHelpRequests(ctx);
registerScanner(ctx);
registerPromisedStock(ctx);
registerBatchReceivables(ctx);
registerClosing(ctx);
registerInsights(ctx);
registerOwnerInsights(ctx);
registerCafeExtras(ctx);
registerOpsExtras(ctx);
registerNotify(ctx);
registerStockMovement(ctx);
registerCosting(ctx);
registerPurchases(ctx);
registerPrivacy(ctx);
// Every model is defined by now: names and typed text are stored in capitals
// from here on (lib/caps.js) - once switched on. It is off for now: names are
// matched to each other in places (add-ons to their products, for one) that
// must all agree on capitals first.
if (CAPS_TEXT_ON) applyCaps(mongoose);
registerStockControl(ctx);
registerTimeOff(ctx);
registerReports(ctx);
registerShifts(ctx);
registerScheduling(ctx);
registerDiscountRules(ctx);
registerPriceTiers(ctx);
registerAdminTools(ctx);
registerAudit(ctx);
registerSettings(ctx);
registerPurchaseOrders(ctx);
registerBills(ctx);
registerSetupImport(ctx);
registerCheckVouchers(ctx);
registerAdvances(ctx);
registerReservations(ctx);
registerBackup(ctx);
registerDataExport(ctx);
registerFixedAssets(ctx);
registerBankReconciliation(ctx);
registerPayroll(ctx);
registerQuotations(ctx);
registerRequisitions(ctx);
registerProduction(ctx);
registerCollections(ctx);
registerChangeRequests(ctx);
registerNotifications(ctx);
registerActionItems(ctx);
registerClients(ctx);
registerHub(ctx);
registerBranchNetwork(ctx);
registerInventorySheet(ctx);

app.use((req, res) => {
  res.status(404).json({ success: false, error: 'Not found.' });
});

// --- CENTRALIZED ERROR HANDLER ---
// Catches synchronous throws, CORS rejections, and anything passed to next(err).
// In production it never leaks stack traces, query strings, or internal messages.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // The answer has already gone out (the error came after it): there is
  // nothing left to send, and trying to would throw a second error.
  if (res.headersSent) { log.error({ err, url: req.url, method: req.method }, 'Error after the response was sent'); return; }
  // An id in the address that is not an id (a mistyped or cut-off link) is
  // "not found", not a server fault - and should not page anyone as one.
  if (err?.name === 'CastError') return res.status(404).json({ success: false, error: 'Not found.' });
  const status = err.status || (/^CORS blocked/.test(err.message || '') ? 403 : 500);
  log.error({ err, url: req.url, method: req.method }, 'Unhandled request error');
  if (SENTRY_ON && status >= 500) Sentry.captureException(err);
  res.status(status).json({
    success: false,
    // A 4xx is the caller's to fix and its message says how; only faults are hidden.
    error: IS_PROD && status >= 500 ? 'An unexpected error occurred.' : (err.message || 'Internal error'),
  });
});

// --- SERVER START ---
// Under test (supertest) the app is imported and driven in-process - we must NOT bind
// a port or register process-killing signal handlers that would interfere with vitest.
const IS_TEST = process.env.NODE_ENV === 'test';
const PORT = process.env.PORT || 5002;
if (!IS_TEST) {
  server.listen(PORT, () => {
    log.info({ port: PORT }, 'API server running');
  });
}
// Exported for in-process integration tests (supertest + socket.io-client). Importing
// the module still connects to MONGO_URI; tests point that at an in-memory MongoDB.
// `server` (the http.Server) is exported so socket tests can listen on an ephemeral port.
export { app, server, runStartupTasks, scheduleMidnightArchive, migrateHubClearingAccount, repairPackRecipes };

const shutdown = async (signal, exitCode = 0) => {
  log.info({ signal }, 'Shutting down gracefully');
  server.close(async () => {
    await mongoose.connection.close();
    log.info('MongoDB connection closed. Server stopped.');
    process.exit(exitCode);
  });
  setTimeout(() => { log.error('Forced shutdown after timeout'); process.exit(1); }, 10000);
};
if (!IS_TEST) {
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
// A process that has hit an uncaught exception is in an undefined state - log,
// drain in-flight traffic via the normal shutdown path, then let the supervisor
// (Railway / pm2 / Docker restart policy) start a fresh, clean process.
const fatalExit = (kind) => (err) => {
  log.fatal({ err }, kind);
  if (SENTRY_ON) { try { Sentry.captureException(err); } catch { /* never block exit */ } }
  // Best-effort graceful drain; force-exit guard inside shutdown() caps the wait.
  try { shutdown(kind, 1); } catch { process.exit(1); }
};
if (!IS_TEST) {
  process.on('uncaughtException', fatalExit('uncaughtException'));
  // A rejected promise nobody awaited - in a socket handler, a timer, a router
  // that forwardAsyncErrors does not wrap - used to restart the whole API in the
  // middle of a shift (2026-11 audit, M47). Unlike a thrown exception it leaves
  // no half-run synchronous code behind, so it is logged and reported, and the
  // process carries on. A genuine uncaught exception still restarts.
  let rejectionCount = 0;
  process.on('unhandledRejection', (reason) => {
    rejectionCount += 1;
    log.error({ err: reason, rejectionCount }, 'unhandledRejection (kept running)');
    if (SENTRY_ON) { try { Sentry.captureException(reason); } catch { /* never throw from here */ } }
  });
}

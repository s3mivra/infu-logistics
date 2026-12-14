// users routes - moved verbatim from server.js (feature-driven restructure).
// All models/helpers/middleware still live in server.js and arrive via ctx.
/* eslint-disable no-unused-vars */
import { newSecret, verifyCode, verifyCodeStep, otpauthUrl, newBackupCodes, hashBackupCode } from '../lib/totp.js';
import { randomBytes, createHash } from 'node:crypto';
import { sendMail, isEmail, mailConfigured, maskEmail } from '../lib/mailer.js';
import { OWNER_ROLE_NAME, STAFF_ROLES } from '../lib/authz.js';
import { captureError } from '../lib/errorLog.js';
import { signApproval } from '../lib/approval.js';
import { hasPermission } from '../lib/authz.js';

// Pay and government numbers on a staff record. Every till lists staff by
// name, but only someone who manages staff sees what they earn or their SSS /
// TIN.
const PRIVATE_STAFF_FIELDS = ['dailyRate', 'commissionRate', 'sssNumber', 'philhealthNumber', 'pagibigNumber', 'tin'];

export default function registerUsers(ctx) {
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
    pinLimiter,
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
    resolvePermissions,
    requireUserAdmin,
    guardStaffEscalation,
    PERMISSIONS,
    PERMISSION_KEYS,
    refreshCustomRolePerms,
  } = ctx;

// Catalogue of assignable permissions + role defaults - drives the UI editor.
app.get('/api/permissions', verifyToken, requireStaff, async (req, res) => {
  res.json({ success: true, permissions: PERMISSIONS });
});

// Effective permissions for the caller - the client gates its UI on this.
app.get('/api/users/me', verifyToken, requireStaff, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('-password -pinHash -pinFailedCount -pinLockedUntil').lean();
    if (!user) return res.status(404).json({ success: false, error: 'User not found.' });
    res.json({ success: true, user: { _id: user._id, name: user.name, userCode: user.userCode, role: user.role, permissions: resolvePermissions(user) } });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.get('/api/roles', verifyToken, requireStaff, async (req, res) => {
  try {
    const roles = await Role.find();
    res.json({ success: true, roles });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// A custom role shares one namespace with the built-in roles and the client
// audience, matched case-insensitively. A custom "Admin" silently replaced
// every built-in Admin's permissions (they became orders.view), and a role
// named "client" or "kitchen" changed how tokens and socket rooms are read.
const RESERVED_ROLE_NAMES = new Set([...STAFF_ROLES, 'client', 'kitchen']);
const roleNameProblem = async (name, exceptId = null) => {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return 'A role needs a name.';
  if (RESERVED_ROLE_NAMES.has(key)) return `"${String(name).trim()}" is a built-in role name - choose another.`;
  const clash = await Role.findOne({ name: { $regex: `^${escapeRegex(String(name).trim())}$`, $options: 'i' }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();
  return clash ? `A role named "${clash.name}" already exists.` : null;
};

app.post('/api/roles', verifyToken, requireSuperAdmin, validate(roleSchema), async (req, res) => {
  try {
    const nameProblem = await roleNameProblem(req.body.name);
    if (nameProblem) return res.status(400).json({ success: false, error: nameProblem });
    const permissions = Array.isArray(req.body.permissions)
      ? req.body.permissions.filter((k) => PERMISSION_KEYS.has(k)) : [];
    const newRole = await Role.create({ name: req.body.name, permissions });
    await refreshCustomRolePerms?.();
    emitToAll('permissionsChanged', { role: newRole.name });
    res.json({ success: true, role: newRole });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Edit a custom role's name and/or its permission set.
app.patch('/api/roles/:id', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const updates = {};
    if (req.body.name !== undefined) {
      const nameProblem = await roleNameProblem(req.body.name, req.params.id);
      if (nameProblem) return res.status(400).json({ success: false, error: nameProblem });
      updates.name = String(req.body.name).trim();
    }
    if (Array.isArray(req.body.permissions)) updates.permissions = req.body.permissions.filter((k) => PERMISSION_KEYS.has(k));
    const before = await Role.findById(req.params.id).lean();
    const role = await Role.findByIdAndUpdate(req.params.id, updates, { returnDocument: 'after' });
    if (!role) return res.status(404).json({ success: false, error: 'Role not found.' });
    await refreshCustomRolePerms?.();
    // Everyone signed in re-reads their permissions at once - an owner who
    // grants a head barista voids expects it to work now, not at the next
    // session refresh up to 15 minutes later. (Changing one PERSON's role or
    // permissions already ends their sessions - see PATCH /api/users/:id.)
    emitToAll('permissionsChanged', { role: role.name });
    // Everyone holding this role now has different permissions than their
    // token says - end those tokens so they pick the change up at once.
    if (updates.permissions || updates.name) {
      const names = [before?.name, role.name].filter(Boolean).map(n => new RegExp(`^${escapeRegex(n)}$`, 'i'));
      const holders = await User.find({ role: { $in: names } }, { _id: 1 }).lean();
      for (const h of holders) await revokeUserSessions(h._id);
    }
    res.json({ success: true, role });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.delete('/api/roles/:id', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    await Role.findByIdAndDelete(req.params.id);
    await refreshCustomRolePerms?.();
    emitToAll('permissionsChanged', {});
    res.json({ success: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});


// ── WHO IS AT THE SCREEN ─────────────────────────────────────────────────────
// One tablet behind a bar, several people using it. Signing out and back in
// with a password between drinks is friction nobody absorbs, so in practice
// everything gets rung on whoever is still signed in - and Cashier Variance,
// Commissions and the sale's own `cashier` all quietly follow the wrong person.
// Nothing warns you, which is what makes it worse than an obvious bug.
//
// So identity works in two tiers, the way a shared POS terminal normally does:
// the DEVICE is signed in once with a real password, and a short PIN says who
// is ringing right now. The PIN only ever identifies; what that person may DO
// still comes from their role, exactly as before. Switching issues a genuine
// session for them, so every route downstream sees the right `req.user` with no
// special handling anywhere.
// Per-account password lockout (see the login route).
const LOGIN_MAX_FAILS = 10;
const LOGIN_LOCK_MINUTES = 15;
const LOGIN_DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

const PIN_RE = /^\d{4,6}$/;
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 5;

// Shop-wide brake on PIN guessing. The route limiter counts per caller, so
// every staff account an attacker could use added another 20 guesses every
// ten minutes, and a bare PIN is tried against every PIN holder at once - the
// superadmin fell in 18 tries in the audit. Every wrong PIN, from anyone,
// counts here; past the limit PIN entry pauses for the whole shop (people can
// still sign in with a password).
const PIN_SHOP_MAX_FAILS = 25;
const PIN_SHOP_WINDOW_MS = 15 * 60 * 1000;
const pinShop = { fails: [], lockedUntil: 0 };
const pinShopLocked = () => Date.now() < pinShop.lockedUntil;
const notePinFailure = () => {
  const now = Date.now();
  pinShop.fails = pinShop.fails.filter(t => now - t < PIN_SHOP_WINDOW_MS);
  pinShop.fails.push(now);
  if (pinShop.fails.length >= PIN_SHOP_MAX_FAILS) { pinShop.lockedUntil = now + PIN_SHOP_WINDOW_MS; pinShop.fails = []; }
};
const pinShopLockedResponse = (res) => res.status(429).json({ success: false, error: 'Too many wrong PINs on this shop\'s tills. PIN entry is paused for 15 minutes - sign in with a password meanwhile.' });

// Accounts a PIN never opens: the owner, and anyone who can manage staff or
// post to the books. A four-digit code typed at a shared counter is not a
// credential for the whole business; those accounts sign in with a password.
const pinSwitchRefused = (u) => String(u?.role || '').toLowerCase() === 'superadmin'
  || ['users.manage', 'accounting.manage'].some(p => resolvePermissions(u).includes(p));

// Who can be switched to: staff with a PIN set. Names only - enough to show a
// row to tap, and nothing that would help someone guess a code.
app.get('/api/users/operators', verifyToken, requireStaff, async (req, res) => {
  try {
    const users = await User.find({ pinHash: { $ne: '' } }, { name: 1, role: 1, userCode: 1 })
      .sort({ name: 1 }).lean();
    res.json({ success: true, operators: users.map(u => ({ _id: u._id, name: u.name, role: u.role, userCode: u.userCode })) });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Hand the terminal to someone else.
//
// Requires an existing session: the device has to have been signed in properly
// first. A PIN alone can never open a terminal from cold - it is the second
// tier, not a replacement for the password.
app.post('/api/users/switch', pinLimiter, verifyToken, requireStaff, async (req, res) => {
  try {
    const pin = String(req.body?.pin || '').trim();
    const name = String(req.body?.name || '').trim();
    if (!PIN_RE.test(pin)) return res.status(400).json({ success: false, error: 'Enter your 4 to 6 digit PIN.' });
    if (pinShopLocked()) return pinShopLockedResponse(res);

    // Named or not, the PIN is checked against a single account: PINs are
    // unique (enforced when one is set), so a bare PIN identifies exactly one
    // person, and tapping a name first simply narrows it sooner.
    const candidates = name
      ? await User.find({ name })
      : await User.find({ pinHash: { $ne: '' } });

    let matched = null;
    for (const u of candidates) {
      if (!u.pinHash) continue;
      if (u.pinLockedUntil && u.pinLockedUntil > new Date()) continue;
      if (await bcrypt.compare(pin, u.pinHash)) { matched = u; break; }
    }

    if (!matched) {
      notePinFailure();
      // A wrong PIN counts against the named account when one was given. With
      // no name there is nobody to count it against, so the only defence is the
      // rate limiter on the route itself.
      if (name && candidates[0]?.pinHash) {
        const u = candidates[0];
        u.pinFailedCount = (u.pinFailedCount || 0) + 1;
        if (u.pinFailedCount >= PIN_MAX_ATTEMPTS) {
          u.pinLockedUntil = new Date(Date.now() + PIN_LOCK_MINUTES * 60000);
          u.pinFailedCount = 0;
        }
        await u.save();
        if (u.pinLockedUntil && u.pinLockedUntil > new Date()) {
          return res.status(429).json({ success: false, error: `Too many wrong PINs. Try again in ${PIN_LOCK_MINUTES} minutes, or sign in with a password.` });
        }
      }
      // 403, not 401: the person at the till is still signed in - only the PIN
      // was wrong. The app treats any 401 as an expired session and signs the
      // terminal out, so a single mistyped PIN used to lock out whoever was
      // already working.
      return res.status(403).json({ success: false, error: 'That PIN was not recognised.' });
    }

    // A PIN is a few digits typed at a shared till. An account that asked for
    // two-step sign-in is not opened by one - or the second step would be worth
    // nothing to anyone who has seen the PIN typed.
    if (matched.totpEnabled) {
      return res.status(403).json({ success: false, error: `${matched.name} uses two-step sign-in. Sign in with the password instead.` });
    }
    if (pinSwitchRefused(matched)) {
      return res.status(403).json({ success: false, error: `${matched.name}'s account is not opened with a PIN. Sign in with the password instead.` });
    }
    matched.pinFailedCount = 0;
    matched.pinLockedUntil = null;
    await matched.save();

    const token = await issueSession(res, matched, { userAgent: req.headers['user-agent'] });
    await logAudit(req, { action: 'switch-operator', entity: 'User', entityId: matched._id, after: { to: matched.name, from: req.user?.name || '' } });
    res.json({
      success: true, token,
      user: { _id: matched._id, name: matched.name, userCode: matched.userCode, role: matched.role, permissions: resolvePermissions(matched) },
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// A manager approving something the person at the screen may not do: a void, a
// refund, a large discount. Without this the only way through is for the
// manager to sign in fully at the counter, which is how a manager password ends
// up known to everyone on the floor. Approving does NOT switch the terminal -
// the barista stays signed in, and the approval is recorded against the manager.
app.post('/api/users/authorize', pinLimiter, verifyToken, requireStaff, async (req, res) => {
  try {
    const pin = String(req.body?.pin || '').trim();
    const permission = String(req.body?.permission || '').trim();
    if (!PIN_RE.test(pin)) return res.status(400).json({ success: false, error: 'Enter the manager PIN.' });
    if (pinShopLocked()) return pinShopLockedResponse(res);

    const users = await User.find({ pinHash: { $ne: '' } });
    let approver = null;
    for (const u of users) {
      if (u.pinLockedUntil && u.pinLockedUntil > new Date()) continue;
      if (await bcrypt.compare(pin, u.pinHash)) { approver = u; break; }
    }
    // 403 for the same reason as the switch above: a wrong manager PIN must not
    // sign out the cashier who asked for approval.
    if (!approver) { notePinFailure(); return res.status(403).json({ success: false, error: 'That PIN was not recognised.' }); }

    // The PIN proves who they are; the role decides whether they may approve.
    const allowed = approver.role === 'superadmin'
      || !permission
      || resolvePermissions(approver).includes(permission);
    if (!allowed) {
      return res.status(403).json({ success: false, error: `${approver.name} is not allowed to approve that.` });
    }

    // The record being approved, when there is one (an order id). The signed
    // approval is bound to it, so it cannot be spent on a different record.
    const target = String(req.body?.target || '').trim().slice(0, 64);
    await logAudit(req, { action: 'authorize', entity: 'User', entityId: approver._id, after: { approver: approver.name, permission, target, requestedBy: req.user?.name || '' } });
    res.json({
      success: true,
      approver: { _id: approver._id, name: approver.name, role: approver.role },
      // What the action checks - see lib/approval.js. Only issued for a named
      // permission: a blanket "a manager said yes" approves nothing.
      ...(permission ? { approval: signApproval({ approver, permission, requestedBy: req.user?._id, target }) } : {}),
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/users/login', loginLimiter, validate(loginSchema), async (req, res) => {
  try {
    const { name, password } = req.body;
    if (!name || !password) return res.status(400).json({ success: false, message: 'Name and password are required.' });
    // Every sign-in, and every failed one, goes to the audit trail: who, when,
    // from where. It is how an owner sees an account being tried at 3 a.m., or
    // a sign-in from a device nobody recognises. Never the password, typed or
    // real. A failure to write it never blocks the sign-in itself.
    const noteSignIn = (ok, who) => AuditLog.create({
      userId: String(who || name || '').slice(0, 80) || '(blank)',
      action: ok ? 'SIGN_IN' : 'SIGN_IN_FAILED',
      targetReference: String(req.ip || '').slice(0, 60) || 'unknown',
      details: { device: String(req.headers['user-agent'] || '').slice(0, 200) },
    }).catch(() => {});
    const user = await User.findOne({ name }).select('+totpSecret +totpBackupCodes +trustedDevices +totpLastStep');
    // An unknown name pays the same bcrypt time as a wrong password: returning
    // early told anyone timing the answer which staff names exist.
    if (!user) { await bcrypt.compare(String(password), LOGIN_DUMMY_HASH); await noteSignIn(false); return res.status(401).json({ success: false, message: 'Invalid name or password' }); }
    if (user.loginLockedUntil && user.loginLockedUntil > new Date()) {
      await noteSignIn(false, user.name);
      return res.status(429).json({ success: false, message: `Too many failed sign-ins for this account. Try again in ${LOGIN_LOCK_MINUTES} minutes.` });
    }
    // Wrong passwords (and wrong two-step codes) count against the ACCOUNT,
    // wherever they come from; the address-based limiter alone was walked
    // around by rotating X-Forwarded-For.
    const noteFailure = async () => {
      const fails = (user.loginFailedCount || 0) + 1;
      const lock = fails >= LOGIN_MAX_FAILS;
      await User.updateOne({ _id: user._id }, { $set: lock
        ? { loginFailedCount: 0, loginLockedUntil: new Date(Date.now() + LOGIN_LOCK_MINUTES * 60_000) }
        : { loginFailedCount: fails } });
    };
    const isMatch = await bcrypt.compare(password, user.password);
    if (isMatch && user.totpEnabled && user.totpSecret) {
      // Two-step sign-in: the password was right, and that is only half of it.
      // No session exists until the code is right too. `needsCode` is only
      // ever said AFTER a correct password, so it gives nothing away to
      // someone guessing names.
      const code = String(req.body.code || '').trim();
      // A device that passed the second step in the last 30 days is let
      // through on the password alone. A new device - or a cleared cookie, or
      // one past its 30 days - is asked again.
      const known = !code && trustedDeviceOf(req, user);
      if (known) {
        await User.updateOne({ _id: user._id, 'trustedDevices.hash': known.hash }, { $set: { 'trustedDevices.$.lastUsedAt': new Date() } });
        const token = await issueSession(res, user, { userAgent: req.headers['user-agent'] });
        await noteSignIn(true, user.name);
        return res.json({ success: true, token, user: { _id: user._id, name: user.name, userCode: user.userCode, role: user.role, permissions: resolvePermissions(user) } });
      }
      // Answered 200, not 401: asking for the second step is not a failed
      // attempt, and the sign-in limiter counts every 4xx against the whole
      // shop's shared address. A WRONG code below is still a 401, and counted.
      if (!code) return res.json({ success: false, needsCode: true, message: 'Enter the 6-digit code from your authenticator app.' });
      // Each code is good once: its step must be newer than the last one used.
      const step = verifyCodeStep(user.totpSecret, code);
      let ok = false;
      if (step !== null && step > (user.totpLastStep || 0)) {
        const claimed = await User.updateOne({ _id: user._id, $or: [{ totpLastStep: { $lt: step } }, { totpLastStep: { $exists: false } }] }, { $set: { totpLastStep: step } });
        ok = claimed.modifiedCount === 1;
      }
      if (!ok) {
        // A backup code, for a lost phone: good once, then gone.
        const hash = hashBackupCode(code);
        if ((user.totpBackupCodes || []).includes(hash)) {
          const used = await User.updateOne({ _id: user._id, totpBackupCodes: hash }, { $pull: { totpBackupCodes: hash } });
          ok = used.modifiedCount === 1;
          if (ok) await logAudit(req, { action: 'two-step-backup-code-used', entity: 'User', entityId: user._id, after: { left: user.totpBackupCodes.length - 1 } }).catch(() => {});
        }
      }
      if (!ok) { await noteFailure(); await noteSignIn(false, user.name); return res.status(401).json({ success: false, needsCode: true, message: 'That code is not right. Check the app and try the newest code.' }); }
      // The code was right: this device need not be asked again for 30 days.
      await trustThisDevice(req, res, user);
    }
    if (isMatch) {
      if (user.loginFailedCount) await User.updateOne({ _id: user._id }, { $set: { loginFailedCount: 0 } });
      const token = await issueSession(res, user, { userAgent: req.headers['user-agent'] });
      await noteSignIn(true, user.name);
      res.json({ success: true, token, user: { _id: user._id, name: user.name, userCode: user.userCode, role: user.role, permissions: resolvePermissions(user) } });
    } else {
      await noteFailure();
      await noteSignIn(false, user.name);
      res.status(401).json({ success: false, message: 'Invalid name or password' });
    }
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Silent refresh - exchange a valid refresh cookie for a new access token.
// Rotates the refresh token (single-use): the old session is revoked and a new
// cookie is issued. A revoked/expired/unknown token clears the cookie and 401s.
app.post('/api/auth/refresh', requireTrustedOrigin, async (req, res) => {
  try {
    const raw = req.cookies?.[REFRESH_COOKIE];
    if (!raw) return res.status(401).json({ success: false, error: 'No refresh session.' });

    // ROTATING refresh with reuse detection. Each use swaps the refresh token
    // for a new one. The old one stays good for a few seconds only - rapid
    // reloads fire concurrent refreshes from the same browser, and the winner's
    // Set-Cookie replaces the cookie for all of them. A rotated token presented
    // after that is a copy someone else holds: every session of the user ends.
    // The chain lives at most REFRESH_TTL_MS from the first sign-in; it no
    // longer slides forward forever.
    const ROTATION_GRACE_MS = 30_000;
    const expired = () => {
      res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
      return res.status(401).json({ success: false, error: 'Session expired. Please log in again.' });
    };
    const now = new Date();
    const oldHash = hashToken(raw);
    const nextRaw = randomBytes(48).toString('hex');
    const nextHash = hashToken(nextRaw);
    const claimed = await RefreshSession.findOneAndUpdate(
      { tokenHash: oldHash, revoked: false, expiresAt: { $gt: now } },
      { $set: { revoked: true, replacedBy: nextHash, rotatedAt: now } },
      { returnDocument: 'before' },
    );
    let session = claimed;
    let rotated = !!claimed;
    if (!claimed) {
      const prior = await RefreshSession.findOne({ tokenHash: oldHash }).lean();
      if (!prior) return expired();
      const inGrace = prior.replacedBy && prior.rotatedAt && now - new Date(prior.rotatedAt) <= ROTATION_GRACE_MS;
      if (!inGrace) {
        if (prior.replacedBy) {
          // Reuse of a token that was already swapped: treat it as stolen.
          await revokeUserSessions(prior.userId);
          logAudit(req, { action: 'refresh-token-reuse', entity: 'User', entityId: prior.userId, after: { userAgent: String(req.headers['user-agent'] || '').slice(0, 200) } }).catch(() => {});
        }
        return expired();
      }
      session = prior;          // a concurrent refresh: answer it, no new cookie
    }

    const familyStart = session.familyStart || session.createdAt || now;
    if (now - new Date(familyStart) > REFRESH_TTL_MS) return expired();

    const user = await User.findById(session.userId).select('-password');
    if (!user) {
      res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
      return res.status(401).json({ success: false, error: 'User no longer exists.' });
    }

    if (rotated) {
      const expiresAt = new Date(new Date(familyStart).getTime() + REFRESH_TTL_MS);
      await RefreshSession.create({ tokenHash: nextHash, userId: user._id, expiresAt, familyStart, userAgent: session.userAgent });
      res.cookie(REFRESH_COOKIE, nextRaw, { ...refreshCookieOptions(), maxAge: Math.max(1000, expiresAt - now) });
    }

    const newToken = signAccessToken(user);
    res.json({ success: true, token: newToken, user: { _id: user._id, name: user.name, userCode: user.userCode, role: user.role, permissions: resolvePermissions(user) } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Logout - revoke the current refresh session and clear the cookie.
// This is the real teardown the old localStorage-only logout never provided.
app.post('/api/auth/logout', requireTrustedOrigin, async (req, res) => {
  try {
    const raw = req.cookies?.[REFRESH_COOKIE];
    if (raw) await RefreshSession.updateOne({ tokenHash: hashToken(raw) }, { revoked: true });
    // And the access token in hand: it stayed usable for up to 15 minutes after
    // signing out. A token that does not verify has nothing left to end.
    const bearer = String(req.headers.authorization || '');
    if (bearer.startsWith('Bearer ') && typeof ctx.endAccessToken === 'function') {
      try { ctx.endAccessToken(jwt.verify(bearer.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] })); } catch { /* expired or foreign */ }
    }
    res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
    res.json({ success: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.get('/api/users', verifyToken, requireStaff, async (req, res) => {
  try {
    // The PIN hash never leaves the server. A four digit code behind a hash is
    // a few seconds of offline guessing, so shipping it to every till would
    // hand over every operator identity in the shop. The screen only needs to
    // know whether one is set.
    const users = await User.find().select('-password -pinHash -pinFailedCount -pinLockedUntil').sort({ userCode: 1 }).lean();
    const withPin = new Set(
      (await User.find({ pinHash: { $ne: '' } }, { _id: 1 }).lean()).map(u => String(u._id)),
    );
    const seesPrivate = hasPermission(req.user, 'users.manage');
    res.json({
      success: true,
      users: users.map((u) => {
        const row = { ...u, hasPin: withPin.has(String(u._id)) };
        if (!seesPrivate) for (const k of PRIVATE_STAFF_FIELDS) delete row[k];
        return row;
      }),
    });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.post('/api/users', verifyToken, requireUserAdmin, validate(userCreateSchema), async (req, res) => {
  try {
    const denied = guardStaffEscalation(req.user, { role: req.body.role, permissions: req.body.permissions });
    if (denied) return res.status(403).json({ success: false, error: denied });
    const existing = await User.findOne({ name: { $regex: new RegExp(`^${escapeRegex(req.body.name.trim())}$`, 'i') } });
    if (existing) return res.status(400).json({ success: false, error: 'User already exists' });
    
    // Hash the password
    const hashedPassword = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
    const userCode = await generateNextSequence(User, 'ADN', 'userCode');
    
    // THE FIX: Add the role from the request body!
    const role = req.body.role || 'Staff'; // Default to cashier if none provided
    // Optional explicit permission override (empty ⇒ role defaults). Sanitized.
    const permissions = Array.isArray(req.body.permissions)
      ? req.body.permissions.filter((k) => PERMISSION_KEYS.has(k)) : [];

    const newUser = await User.create({ name: req.body.name, password: hashedPassword, userCode, role, permissions, tenantId: req.user?.tenantId || null,
      ...(req.body.commissionRate !== undefined ? { commissionRate: req.body.commissionRate } : {}) });
    res.json({ success: true, user: { _id: newUser._id, name: newUser.name, userCode: newUser.userCode, role: newUser.role, permissions: resolvePermissions(newUser) } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.put('/api/users/:id', verifyToken, requireUserAdmin, async (req, res) => {
  try {
    const target = await User.findById(req.params.id).select('role permissions').lean();
    if (!target) return res.status(404).json({ success: false, error: 'User not found.' });
    const denied = guardStaffEscalation(req.user, { targetUser: target });
    if (denied) return res.status(403).json({ success: false, error: denied });
    const updateData = { name: req.body.name };

    // Only hash and update the password if they actually typed a new one
    if (req.body.password && req.body.password.trim() !== '') {
      updateData.password = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
    }

    const updated = await User.findByIdAndUpdate(req.params.id, updateData, { returnDocument: 'after' }).select('-password -pinHash -pinFailedCount -pinLockedUntil');
    if (updateData.password) { await revokeUserSessions(req.params.id); await forgetDevices(req.params.id); } // force re-login, and the code on every device, after a password change
    res.json({ success: true, user: updated });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.patch('/api/users/:id', verifyToken, requireUserAdmin, async (req, res) => {
  try {
    const { name, password, role, permissions, commissionRate } = req.body;
    const target = await User.findById(req.params.id).select('role permissions').lean();
    if (!target) return res.status(404).json({ success: false, error: 'User not found.' });
    const denied = guardStaffEscalation(req.user, { targetUser: target, role, permissions, fields: Object.keys(req.body || {}) });
    if (denied) return res.status(403).json({ success: false, error: denied });
    const updates = {};
    // The statutory account numbers. Stored as typed - the agencies' formats
    // differ and change, and a validator that guesses wrong would block a
    // legitimate number rather than catch a wrong one.
    for (const key of ['sssNumber', 'philhealthNumber', 'pagibigNumber', 'tin', 'employeeNumber']) {
      if (req.body[key] !== undefined) updates[key] = String(req.body[key] || '').trim().slice(0, 40);
    }
    if (typeof req.body.isEmployee === 'boolean') updates.isEmployee = req.body.isEmployee;
    if (req.body.dailyRate !== undefined) {
      const rate = Number(req.body.dailyRate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 1_000_000) return res.status(400).json({ success: false, error: 'Daily rate must be a positive amount.' });
      updates.dailyRate = Math.round(rate * 100) / 100;
    }

    // The terminal PIN. Empty clears it, which takes that person out of the
    // switch list entirely.
    if (req.body.pin !== undefined) {
      const pin = String(req.body.pin || '').trim();
      if (pin === '') {
        updates.pinHash = '';
        updates.pinFailedCount = 0;
        updates.pinLockedUntil = null;
      } else {
        if (!/^\d{4,6}$/.test(pin)) {
          return res.status(400).json({ success: false, error: 'A PIN is 4 to 6 digits.' });
        }
        // Unique, because a bare PIN has to identify exactly one person. Two
        // people sharing 1234 would mean sales landing on whichever record was
        // read first, which is the very problem this exists to solve.
        const others = await User.find({ _id: { $ne: req.params.id }, pinHash: { $ne: '' } }, { pinHash: 1, name: 1 });
        for (const o of others) {
          if (await bcrypt.compare(pin, o.pinHash)) {
            return res.status(409).json({ success: false, error: 'That PIN is already taken. Pick another.' });
          }
        }
        updates.pinHash = await bcrypt.hash(pin, BCRYPT_ROUNDS);
        updates.pinFailedCount = 0;
        updates.pinLockedUntil = null;
      }
    }
    if (name) updates.name = name.trim();
    if (role) updates.role = role;
    if (Array.isArray(permissions)) updates.permissions = permissions.filter((k) => PERMISSION_KEYS.has(k));
    if (password && password.trim()) updates.password = await bcrypt.hash(password, BCRYPT_ROUNDS);
    if (commissionRate !== undefined) {
      const rate = Number(commissionRate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        return res.status(400).json({ success: false, error: 'commissionRate must be a number between 0 and 100.' });
      }
      updates.commissionRate = rate;
    }
    const user = await User.findByIdAndUpdate(req.params.id, updates, { returnDocument: 'after' }).select('-password');
    if (!user) return res.status(404).json({ success: false, error: 'User not found.' });
    // Any privilege change (password/role/permissions) revokes sessions → re-login
    // so the new permission set is minted into a fresh token.
    if (updates.password || updates.role || updates.permissions) await revokeUserSessions(req.params.id);
    res.json({ success: true, user: { _id: user._id, name: user.name, userCode: user.userCode, role: user.role, permissions: resolvePermissions(user), commissionRate: user.commissionRate, dailyRate: user.dailyRate || 0, sssNumber: user.sssNumber, philhealthNumber: user.philhealthNumber, pagibigNumber: user.pagibigNumber, tin: user.tin, employeeNumber: user.employeeNumber, hasPin: !!user.pinHash } });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

app.delete('/api/users/:id', verifyToken, requireUserAdmin, async (req, res) => {
  try {
    // Delete stays idempotent (a missing id is not an error, as before); the
    // escalation guard only has something to check when the account exists.
    const target = await User.findById(req.params.id).select('role permissions name userCode').lean();
    const denied = target ? guardStaffEscalation(req.user, { targetUser: target }) : null;
    if (denied) return res.status(403).json({ success: false, error: denied });
    await User.findByIdAndDelete(req.params.id);
    await revokeUserSessions(req.params.id); // kill any active sessions for the deleted account
    // Who removed whom, and when - a staff delete left no trace at all (2026-11
    // audit, M76). Only what identifies the account; none of its personal data.
    if (target) await logAudit(req, { action: 'delete', entity: 'User', entityId: target._id, before: { name: target.name, userCode: target.userCode, role: target.role } });
    res.json({ success: true });
  } catch (err) {
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});

// Staff self-service password change (any authenticated user, no superadmin required)
// Requires current password for verification - prevents session hijacking.
// ── TWO-STEP SIGN-IN ─────────────────────────────────────────────────────────
// A person turns it on for their own account: scan a QR code into an
// authenticator app, type the code it shows to prove it worked, and keep the
// backup codes. From then on signing in takes the password AND the app's code.
//
// Getting back in without the phone: a backup code (each works once), or the
// owner switching it off for them (reset, below). The owner's own way back is
// their backup codes - which is why turning it on shows them and says to keep
// them somewhere other than the phone.
const twoStepIssuer = () => process.env.BUSINESS_NAME || process.env.VITE_BUSINESS_NAME || 'Semivra';

// Who may turn it on: accounts with the Owner role. Someone else who already
// had it on keeps it (and can still turn it off) - it is never silently
// dropped from an account that asked for it.
const isOwnerAccount = (u) => String(u?.role || '').toLowerCase() === OWNER_ROLE_NAME.toLowerCase();

// ── TRUSTED DEVICES ──────────────────────────────────────────────────────────
// After the code is entered once, that device gets a random token in an
// httpOnly cookie (one per account, so two owners can share a laptop) and the
// account keeps its sha256. For 30 days that device signs in with the password
// alone. Turning two-step off, an owner reset, a password change or "Forget
// all devices" empties the list, so every device is asked again.
const TRUST_DAYS = 30;
const MAX_TRUSTED = 10;
const trustCookie = (u) => `semivra_td_${u._id}`;
const trustCookieOptions = () => ({ ...refreshCookieOptions(), maxAge: TRUST_DAYS * 86400000 });
const deviceLabel = (req) => {
  const ua = String(req.headers['user-agent'] || '');
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${browser} on ${os}`;
};
function trustedDeviceOf(req, user) {
  const raw = req.cookies?.[trustCookie(user)];
  if (!raw) return null;
  const hash = hashToken(String(raw));
  return (user.trustedDevices || []).find(d => d.hash === hash && d.expiresAt > new Date()) || null;
}
async function trustThisDevice(req, res, user) {
  const raw = randomBytes(32).toString('base64url');
  const now = new Date();
  const kept = (user.trustedDevices || []).filter(d => d.expiresAt > now).slice(-(MAX_TRUSTED - 1));
  const entry = { hash: hashToken(raw), label: deviceLabel(req), createdAt: now, lastUsedAt: now, expiresAt: new Date(now.getTime() + TRUST_DAYS * 86400000) };
  await User.updateOne({ _id: user._id }, { $set: { trustedDevices: [...kept, entry] } });
  res.cookie(trustCookie(user), raw, trustCookieOptions());
}
const forgetDevices = (id) => User.updateOne({ _id: id }, { $set: { trustedDevices: [] } });

// ── EMAIL AND FORGOTTEN PASSWORDS ────────────────────────────────────────────
// Each person can save an email in Settings. "Forgot password?" sends a link
// there that works once, for 30 minutes. Not for the superadmin: whoever got
// into that mailbox would own the whole system - that account is recovered by
// hand. The answer is the same whether or not the account exists, so the form
// cannot be used to find out who has one.
const sha = (t) => createHash('sha256').update(String(t)).digest('hex');
const RESET_MINUTES = 30;
app.get('/api/users/me/email', verifyToken, requireStaff, async (req, res) => {
  try {
    const u = await User.findById(req.user.id || req.user._id, { email: 1, role: 1 }).lean();
    res.json({ success: true, email: u?.email || '', canReset: u?.role !== 'superadmin', mailReady: mailConfigured() });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});
app.put('/api/users/me/email', verifyToken, requireStaff, async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 120);
    if (email && !isEmail(email)) return res.status(400).json({ success: false, error: 'That is not a valid email address.' });
    const id = req.user.id || req.user._id;
    if (email && await User.exists({ email, _id: { $ne: id } })) return res.status(409).json({ success: false, error: 'Another account already uses that email.' });
    await User.updateOne({ _id: id }, { $set: { email } });
    await logAudit(req, { action: 'email-changed', entity: 'User', entityId: id, after: { email: email ? email.replace(/^(.).*(@.*)$/, '$1***$2') : '(removed)' } });
    res.json({ success: true, email });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});
app.post('/api/auth/forgot-password', loginLimiter, async (req, res) => {
  const generic = { success: true, message: 'If that account has an email saved, a reset link is on its way. Check your inbox (and spam).' };
  try {
    const who = String(req.body?.name || '').trim().slice(0, 120);
    if (!who) return res.status(400).json({ success: false, error: 'Enter your username or email.' });
    if (!mailConfigured()) return res.status(503).json({ success: false, error: 'Email is not set up on this system yet. Ask the owner to reset your password.' });
    const rx = new RegExp(`^${who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const u = await User.findOne({ $or: [{ name: rx }, { email: who.toLowerCase() }] }, { name: 1, email: 1, role: 1 }).lean();
    if (!u || !u.email || u.role === 'superadmin') return res.json(generic);
    const token = randomBytes(32).toString('hex');
    await User.updateOne({ _id: u._id }, { $set: { resetTokenHash: sha(token), resetTokenExpires: new Date(Date.now() + RESET_MINUTES * 60000) } });
    const origin = String(req.get('origin') || ENV_ORIGINS?.[0] || '').replace(/\/$/, '');
    const link = `${origin}/?reset=${token}`;
    const sent = await sendMail({ to: u.email, subject: 'Reset your password', text: `Hi ${u.name},\n\nSomeone asked to reset the password for your account. To choose a new one, open this link within ${RESET_MINUTES} minutes:\n\n${link}\n\nIf it was not you, ignore this email - your password stays the same.` })
      .catch((err) => ({ ok: false, error: String(err?.message || err) }));
    // sendMail reports failure instead of throwing: say so, rather than "we sent it".
    if (!sent.ok) {
      captureError(req, new Error(`Password reset email failed: ${sent.error}`));
      return res.status(502).json({ success: false, error: 'We could not send the reset email right now. Try again later, or ask the owner to reset your password.' });
    }
    await AuditLog.create({ userId: u.name, action: 'PASSWORD_RESET_REQUESTED', targetReference: String(req.ip || '').slice(0, 60) || 'unknown' }).catch(() => {});
    res.json({ success: true, sentTo: maskEmail(u.email), message: `We sent a reset link to ${maskEmail(u.email)}. Check your inbox (and spam).` });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});
app.post('/api/auth/reset-password', loginLimiter, async (req, res) => {
  try {
    const token = String(req.body?.token || '').trim();
    const password = String(req.body?.password || '');
    if (password.length < 8) return res.status(400).json({ success: false, error: 'Use at least 8 characters for the new password.' });
    if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).json({ success: false, error: 'This reset link is not valid. Ask for a new one.' });
    const u = await User.findOneAndUpdate(
      { resetTokenHash: sha(token), resetTokenExpires: { $gt: new Date() }, role: { $ne: 'superadmin' } },
      { $set: { password: await bcrypt.hash(password, BCRYPT_ROUNDS), resetTokenHash: '', resetTokenExpires: null } },
      { returnDocument: 'after', projection: { name: 1 } });
    if (!u) return res.status(400).json({ success: false, error: 'This reset link has expired or was already used. Ask for a new one.' });
    await revokeUserSessions(u._id); await forgetDevices(u._id);
    await AuditLog.create({ userId: u.name, action: 'PASSWORD_RESET', targetReference: String(req.ip || '').slice(0, 60) || 'unknown' }).catch(() => {});
    res.json({ success: true, message: 'Password changed. Sign in with the new one.' });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.get('/api/users/me/two-step', verifyToken, requireStaff, async (req, res) => {
  try {
    const me = await User.findById(req.user._id).select('+totpBackupCodes +trustedDevices').lean();
    if (!me) return res.status(404).json({ success: false, error: 'User not found.' });
    const mine = trustedDeviceOf(req, me);
    const devices = (me.trustedDevices || []).filter(d => d.expiresAt > new Date())
      .map(d => ({ label: d.label, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, expiresAt: d.expiresAt, thisDevice: !!mine && mine.hash === d.hash }));
    res.json({
      success: true, enabled: !!me.totpEnabled, allowed: isOwnerAccount(me), trustDays: TRUST_DAYS,
      backupCodesLeft: me.totpEnabled ? (me.totpBackupCodes || []).length : 0,
      trustedDevices: me.totpEnabled ? devices : [],
    });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Step 1: a new secret, shown as a QR code. Nothing changes about signing in
// until step 2 proves the app really has it.
app.post('/api/users/me/two-step/setup', verifyToken, requireStaff, async (req, res) => {
  try {
    const me = await User.findById(req.user._id);
    if (!me) return res.status(404).json({ success: false, error: 'User not found.' });
    if (!isOwnerAccount(me)) return res.status(403).json({ success: false, error: 'Two-step sign-in is for Owner accounts.' });
    if (me.totpEnabled) return res.status(409).json({ success: false, error: 'Two-step sign-in is already on. Turn it off first to set it up again.' });
    const secret = newSecret();
    await User.updateOne({ _id: me._id }, { $set: { totpPending: secret } });
    res.json({ success: true, secret, otpauthUrl: otpauthUrl({ secret, account: me.name, issuer: twoStepIssuer() }) });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Step 2: the code the app shows. Right, and it is on; the backup codes are
// returned here, once, and only their hashes are kept.
app.post('/api/users/me/two-step/enable', verifyToken, requireStaff, async (req, res) => {
  try {
    const me = await User.findById(req.user._id).select('+totpPending');
    if (!me) return res.status(404).json({ success: false, error: 'User not found.' });
    if (!isOwnerAccount(me)) return res.status(403).json({ success: false, error: 'Two-step sign-in is for Owner accounts.' });
    if (me.totpEnabled) return res.status(409).json({ success: false, error: 'Two-step sign-in is already on.' });
    if (!me.totpPending) return res.status(400).json({ success: false, error: 'Start the setup again.' });
    if (!verifyCode(me.totpPending, req.body?.code)) return res.status(400).json({ success: false, error: 'That code is not right. Check the app shows this account and try the newest code.' });
    const codes = newBackupCodes();
    await User.updateOne({ _id: me._id }, { $set: { totpEnabled: true, totpSecret: me.totpPending, totpPending: '', totpBackupCodes: codes.map(hashBackupCode) } });
    await logAudit(req, { action: 'two-step-enabled', entity: 'User', entityId: me._id, after: { name: me.name } });
    // The device it was just proven on counts as checked.
    await trustThisDevice(req, res, { ...me.toObject(), trustedDevices: [] });
    res.json({ success: true, backupCodes: codes });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// Turning it off takes the password again: a till left signed in must not be
// enough to remove the second step from someone's account.
app.post('/api/users/me/two-step/disable', verifyToken, requireStaff, async (req, res) => {
  try {
    const me = await User.findById(req.user._id);
    if (!me) return res.status(404).json({ success: false, error: 'User not found.' });
    if (!req.body?.password || !(await bcrypt.compare(String(req.body.password), me.password))) return res.status(401).json({ success: false, error: 'Your password is incorrect.' });
    await User.updateOne({ _id: me._id }, { $set: { totpEnabled: false, totpSecret: '', totpPending: '', totpBackupCodes: [], trustedDevices: [] } });
    res.clearCookie(trustCookie(me), { ...trustCookieOptions(), maxAge: undefined });
    await logAudit(req, { action: 'two-step-disabled', entity: 'User', entityId: me._id, after: { name: me.name, by: 'self' } });
    res.json({ success: true });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// The way back for someone who lost their phone and their backup codes: the
// owner switches it off for them, proving who they are with their own
// password. Owner only - it removes a lock from somebody else's account.
app.post('/api/users/:id/two-step/reset', verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) return res.status(404).json({ success: false, error: 'User not found.' });
    const me = await User.findById(req.user._id);
    if (!me || !req.body?.confirmPassword || !(await bcrypt.compare(String(req.body.confirmPassword), me.password))) return res.status(401).json({ success: false, error: 'Your password is incorrect.' });
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'User not found.' });
    await User.updateOne({ _id: target._id }, { $set: { totpEnabled: false, totpSecret: '', totpPending: '', totpBackupCodes: [], trustedDevices: [] } });
    await logAudit(req, { action: 'two-step-disabled', entity: 'User', entityId: target._id, after: { name: target.name, by: me.name } });
    res.json({ success: true, name: target.name });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

// "Forget all devices": every device - this one too - is asked for the code
// at its next sign-in. For a lost or shared device.
app.post('/api/users/me/two-step/forget-devices', verifyToken, requireStaff, async (req, res) => {
  try {
    const me = await User.findById(req.user._id).lean();
    if (!me) return res.status(404).json({ success: false, error: 'User not found.' });
    await forgetDevices(me._id);
    res.clearCookie(trustCookie(me), { ...trustCookieOptions(), maxAge: undefined });
    await logAudit(req, { action: 'two-step-devices-forgotten', entity: 'User', entityId: me._id, after: { name: me.name } });
    res.json({ success: true });
  } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
});

app.patch('/api/users/me/password', verifyToken, requireStaff, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword)
      return res.status(400).json({ success: false, error: 'Both currentPassword and newPassword are required.' });
    if (newPassword.length < 6)
      return res.status(400).json({ success: false, error: 'New password must be at least 6 characters.' });

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ success: false, error: 'User not found.' });

    const valid = await bcrypt.compare(currentPassword, user.password);
    if (!valid) return res.status(403).json({ success: false, error: 'Current password is incorrect.' });

    user.password = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await user.save();

    // Invalidate all existing sessions (other devices), then re-issue one for the
    // current device so the user who just changed their password stays logged in here.
    await revokeUserSessions(user._id);
    await forgetDevices(user._id);
    // Re-read: revoking bumped tokenVersion, and a token minted from the copy
    // loaded above would carry the old version and be refused immediately.
    const fresh = await User.findById(user._id);
    const token = await issueSession(res, fresh, { userAgent: req.headers['user-agent'] });

    await AuditLog.create({
      userId: user.name,
      action: 'PASSWORD_CHANGED',
      targetReference: user.userCode || user._id.toString(),
      details: { changedBy: user.name }
    });

    res.json({ success: true, message: 'Password changed successfully.', token });
  } catch (err) {
    log.error({ err }, 'PATCH /api/users/me/password failed');
    (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
  }
});
}

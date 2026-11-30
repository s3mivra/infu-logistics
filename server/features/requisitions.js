// requisitions routes - Requisition Slips gate two kinds of movement that used
// to happen immediately: a petty-cash/revolving-fund disbursement, and a new
// purchase order. Staff files a slip (Pending); only once it's Approved does
// the real movement happen (fund balance actually drops / a real PurchaseOrder
// is actually created). Mirrors the existing Bill approve/reject shape.
import { captureError } from '../lib/errorLog.js';
import { hasPermission } from '../lib/authz.js';

import { atomic } from '../lib/atomicRoute.js';
import { rememberSupplierCosts } from '../lib/supplierCosts.js';
export default function registerRequisitions(ctx) {
  const {
    app,
    mongoose,
    IS_PROD,
    BUSINESS_TYPE,
    tenantScope,
    requireStaff,
    requirePermission,
    verifyToken,
    log,
    logAudit,
    emitToMgr,
    emitToAll,
    mkSeqRef,
    generateNextSequence,
    acctMeta,
    JournalEntry,
    RevolvingFund,
    issueCheckVoucher,
    RevolvingFundTx,
    PurchaseOrder,
    RequisitionSlip,
    REQ_SLIP_STATUSES,
  } = ctx;

  // Dedicated permissions (#11) - decoupled from accounting.view/manage so
  // granting someone the general ledger doesn't silently also hand them the
  // Approvals queue, and vice versa.
  const canApproveReq = [requireStaff, requirePermission('requisitions.approve')];
  // An expense account in the chart (built-in or a custom child of one).
  const isExpenseCode = (code) => acctMeta(code)?.type === 'expense';

  // ── LIST ──────────────────────────────────────────────────────────────────
  // Any staff can see this - just not everyone's, without requisitions.view.
  // Someone who files a slip needs to be able to check "is my request still
  // pending" regardless of whether they're allowed into the full Approvals
  // queue; requisitions.view widens that to every slip, not just their own.
  app.get('/api/requisition-slips', verifyToken, requireStaff, async (req, res) => {
    try {
      const filter = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
      if (req.query.status && REQ_SLIP_STATUSES.includes(req.query.status)) filter.status = req.query.status;
      if (req.query.type && ['petty-cash', 'procurement', 'new-fund'].includes(req.query.type)) filter.type = req.query.type;
      if (!hasPermission(req.user, 'requisitions.view')) filter.preparedBy = req.user?.name || '\0no-name\0';
      const slips = await RequisitionSlip.find(filter).sort({ createdAt: -1 }).limit(500).lean();
      res.json({ success: true, slips });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  app.get('/api/requisition-slips/:id', verifyToken, requireStaff, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const slip = await RequisitionSlip.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).lean();
      if (!slip) return res.status(404).json({ success: false, error: 'Not found' });
      // Same self-service scoping as the list above - can always open your own.
      if (!hasPermission(req.user, 'requisitions.view') && slip.preparedBy !== (req.user?.name || '')) {
        return res.status(404).json({ success: false, error: 'Not found' });
      }
      res.json({ success: true, slip });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── CREATE ────────────────────────────────────────────────────────────────
  // Any staff can file a slip - they don't get to move money/create the PO
  // themselves, that's the whole point. Nothing here posts anything yet.
  app.post('/api/requisition-slips', verifyToken, requireStaff, async (req, res) => {
    try {
      const { type } = req.body || {};
      if (!['petty-cash', 'procurement', 'new-fund', 'fund-replenish'].includes(type)) return res.status(400).json({ success: false, error: 'type must be "petty-cash", "procurement", "new-fund", or "fund-replenish".' });

      const year = new Date().getFullYear();
      const slipNumber = await generateNextSequence(RequisitionSlip, `REQ-${year}`, 'slipNumber');
      const preparedBy = req.user?.name || '';

      if (type === 'new-fund') {
        const { fundName, amount, description, sourceAccount } = req.body;
        const name = String(fundName || '').trim();
        if (!name) return res.status(400).json({ success: false, error: 'Fund name is required.' });
        const amt = Number(amount);
        if (!amt || amt <= 0) return res.status(400).json({ success: false, error: 'Opening amount must be a positive number.' });
        const dup = await RevolvingFund.findOne({ name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }, isActive: true });
        if (dup) return res.status(400).json({ success: false, error: `A fund named "${name}" already exists.` });

        const slip = await RequisitionSlip.create({
          slipNumber, type: 'new-fund', status: 'Pending',
          fundName: name, amount: amt, description: String(description || '').trim(),
          categoryCode: sourceAccount || '111000', // funding source account
          preparedBy, preparedById: String(req.user?._id || ''),
        });
        await logAudit(req, { action: 'create', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber, type, amount: amt } });
        return res.json({ success: true, slip });
      }

      if (type === 'fund-replenish') {
        const { fundId, amount, note, sourceAccount } = req.body;
        if (!mongoose.Types.ObjectId.isValid(fundId || '')) return res.status(400).json({ success: false, error: 'A valid fund is required.' });
        const fund = await RevolvingFund.findOne({ _id: fundId, isActive: true });
        if (!fund) return res.status(404).json({ success: false, error: 'Fund not found or closed.' });
        // amount is optional - omitted means "top up to full" (initialAmount),
        // computed from whatever the balance actually is AT APPROVAL time
        // (matches the old direct-replenish route's own behavior), not now -
        // the balance can move between filing and approval.
        let amt = 0;
        if (amount !== undefined && amount !== null && amount !== '') {
          amt = Number(amount);
          if (!amt || amt <= 0) return res.status(400).json({ success: false, error: 'Amount must be a positive number.' });
        }

        const slip = await RequisitionSlip.create({
          slipNumber, type: 'fund-replenish', status: 'Pending',
          fundId: fund._id, fundName: fund.name, amount: amt,
          description: String(note || '').trim(), categoryCode: sourceAccount || '111000',
          preparedBy, preparedById: String(req.user?._id || ''),
        });
        await logAudit(req, { action: 'create', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber, type, fundName: fund.name, amount: amt } });
        return res.json({ success: true, slip });
      }

      if (type === 'petty-cash') {
        const { fundId, amount, description, categoryCode } = req.body;
        if (!mongoose.Types.ObjectId.isValid(fundId || '')) return res.status(400).json({ success: false, error: 'A valid fund is required.' });
        const fund = await RevolvingFund.findOne({ _id: fundId, isActive: true });
        if (!fund) return res.status(404).json({ success: false, error: 'Fund not found.' });
        const amt = Number(amount);
        if (!amt || amt <= 0) return res.status(400).json({ success: false, error: 'Amount must be a positive number.' });
        if (!description?.trim()) return res.status(400).json({ success: false, error: 'Description is required.' });
        // Balance is re-checked at approval time too (it can move between
        // filing and approval) - this is just an early, friendly reject.
        if (amt > fund.currentBalance) return res.status(400).json({ success: false, error: `Exceeds fund balance. Available: ₱${fund.currentBalance.toFixed(2)}` });
        // The account the money is spent against must exist and be an expense:
        // any code was accepted (111000, ZZZ999), and the P&L silently dropped
        // the unknown ones.
        const spendCode = String(categoryCode || '760000');
        if (!isExpenseCode(spendCode)) return res.status(400).json({ success: false, error: `"${spendCode}" is not an expense account.` });

        const slip = await RequisitionSlip.create({
          slipNumber, type: 'petty-cash', status: 'Pending',
          fundId: fund._id, fundName: fund.name, amount: amt,
          description: description.trim(), categoryCode: spendCode,
          payee: String(req.body.payee || '').trim().slice(0, 120),
          refNo: String(req.body.refNo || '').trim().slice(0, 60),
          preparedBy, preparedById: String(req.user?._id || ''),
        });
        await attachBudgetCheck(req, slip);
        await logAudit(req, { action: 'create', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber, type, amount: amt } });
        return res.json({ success: true, slip });
      }

      // type === 'procurement'
      const { supplier, supplierId, expectedDate, lines, notes, payOnDelivery = false, payOnDeliveryAccount = '', orderDiscount = 0 } = req.body;
      if (!Array.isArray(lines) || lines.length === 0) return res.status(400).json({ success: false, error: 'At least one line item is required.' });
      const cleanLines = [];
      for (const l of lines) {
        const qty = Number(l.orderedQty), cost = Number(l.unitCost);
        if (!l.itemName?.trim() || !Number.isFinite(qty) || qty <= 0) return res.status(400).json({ success: false, error: 'Each line needs an item name and a positive quantity.' });
        // A negative unit cost made a purchase order worth -4,900.
        if (l.unitCost !== undefined && l.unitCost !== '' && (!Number.isFinite(cost) || cost < 0)) {
          return res.status(400).json({ success: false, error: `${String(l.itemName).trim()}: the unit cost must be zero or more.` });
        }
        const kind = ['inventory', 'fixedAsset', 'expense'].includes(l.purchaseType) ? l.purchaseType : 'inventory';
        if (kind === 'expense' && !isExpenseCode(String(l.expenseAccountCode || ''))) {
          return res.status(400).json({ success: false, error: `${String(l.itemName).trim()}: "${l.expenseAccountCode || ''}" is not an expense account.` });
        }
        cleanLines.push({
          purchaseType: kind,
          assetAccountCode: kind === 'fixedAsset' ? String(l.assetAccountCode || '') : '',
          expenseAccountCode: kind === 'expense' ? String(l.expenseAccountCode || '') : '',
          usefulLifeMonths: kind === 'fixedAsset' && l.usefulLifeMonths ? Number(l.usefulLifeMonths) || null : null,
          salvageValue: kind === 'fixedAsset' ? Number(l.salvageValue) || 0 : 0,
          invId: (kind === 'inventory' && l.invId) || null, itemName: String(l.itemName).trim(), itemCode: l.itemCode || '',
          unit: l.unit || '', packSize: l.packSize || null, orderedQty: qty, unitCost: Number.isFinite(cost) ? cost : 0,
          saveCost: l.saveCost === true,
          listUnitCost: l.listUnitCost != null && l.listUnitCost !== '' ? Math.max(0, Number(l.listUnitCost) || 0) : null,
          discountPercent: Math.min(100, Math.max(0, Number(l.discountPercent) || 0)),
          expiryDate: l.expiryDate ? new Date(l.expiryDate) : null, productionDate: l.productionDate ? new Date(l.productionDate) : null,
          expiryWarnDays: l.expiryWarnDays != null && l.expiryWarnDays !== '' ? Number(l.expiryWarnDays) || null : null,
          lowStockThreshold: l.lowStockThreshold != null && l.lowStockThreshold !== '' ? Number(l.lowStockThreshold) || null : null,
          stockLocation: l.stockLocation || null, stockCategory: l.stockCategory || null, creditAccount: l.creditAccount || null,
        });
      }
      const estTotal = +cleanLines.reduce((s, l) => s + l.orderedQty * l.unitCost, 0).toFixed(2);

      const slip = await RequisitionSlip.create({
        slipNumber, type: 'procurement', status: 'Pending',
        supplier: supplier || '', supplierId: mongoose.Types.ObjectId.isValid(supplierId || '') ? supplierId : null,
        expectedDate: expectedDate ? new Date(expectedDate) : null,
        lines: cleanLines, estTotal, notes: notes || '',
        // Paid on delivery from a cash, bank or e-wallet account (11xxxx).
        ...(payOnDelivery && /^11[123]/.test(String(payOnDeliveryAccount || '111000')) ? { payOnDelivery: true, payOnDeliveryAccount: String(payOnDeliveryAccount || '111000') } : {}),
        orderDiscount: Math.max(0, Number(orderDiscount) || 0),
        preparedBy, preparedById: String(req.user?._id || ''),
      });
      await attachBudgetCheck(req, slip);
      await logAudit(req, { action: 'create', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber, type, estTotal } });
      res.json({ success: true, slip });
    } catch (err) {
      log.error?.({ err }, 'POST /api/requisition-slips failed');
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });

  // ── APPROVE ───────────────────────────────────────────────────────────────
  // Executes the underlying movement, THEN marks the slip Approved with who
  // approved it - if the movement fails (e.g. fund balance moved since
  // filing), the slip stays Pending and nothing is half-done.
  // Budget availability, checked when the slip is filed and shown to whoever
  // approves it. A slip with no budget set for its account is not held up.
  const attachBudgetCheck = async (req, slip) => {
    try {
      if (typeof ctx.checkSlipBudget !== 'function') return;
      slip.budgetCheck = await ctx.checkSlipBudget(req, slip, { excludeId: slip._id });
      if (slip.budgetCheck.length) await slip.save();
    } catch (err) { log.error?.({ err }, 'budget check failed'); }
  };

  app.post('/api/requisition-slips/:id/approve', verifyToken, ...canApproveReq, atomic(mongoose, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const slip = await RequisitionSlip.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
      if (!slip) return res.status(404).json({ success: false, error: 'Not found' });
      if (slip.status !== 'Pending') return res.status(409).json({ success: false, error: `Only a Pending slip can be approved (this one is ${slip.status}).` });
      // Four eyes: the person who asked for the money does not approve it.
      // The owner (superadmin) may, since a one-person business has no one else.
      const isOwner = String(req.user?.role || '').toLowerCase() === 'superadmin';
      const mine = (slip.preparedById && slip.preparedById === String(req.user?._id || ''))
        || (!slip.preparedById && slip.preparedBy && slip.preparedBy === (req.user?.name || ''));
      if (mine && !isOwner) return res.status(403).json({ success: false, error: 'You prepared this slip - someone else has to approve it.' });

      // Over budget: approved only when the approver says so, and why. Checked
      // again now - the month may have moved on since the slip was filed.
      if (slip.type === 'petty-cash' || slip.type === 'procurement') {
        const check = typeof ctx.checkSlipBudget === 'function' ? await ctx.checkSlipBudget(req, slip, { excludeId: slip._id }) : [];
        slip.budgetCheck = check;
        const over = check.filter(c => c.over);
        if (over.length) {
          const reason = String(req.body?.overBudgetReason || '').trim();
          if (req.body?.acceptOverBudget !== true || !reason) {
            return res.status(409).json({
              success: false, overBudget: true, budgetCheck: check,
              error: `Over budget: ${over.map(c => `${c.accountName} has ₱${(c.available || 0).toFixed(2)} left this month, this asks for ₱${(c.requested || 0).toFixed(2)}`).join('; ')}. Approve anyway with a reason, or reject it.`,
            });
          }
          slip.overBudgetAcceptedBy = req.user?.name || '';
          slip.overBudgetReason = reason.slice(0, 500);
        }
      }

      if (slip.type === 'new-fund') {
        const dup = await RevolvingFund.findOne({ name: { $regex: `^${slip.fundName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }, isActive: true });
        if (dup) return res.status(400).json({ success: false, error: `A fund named "${slip.fundName}" already exists - reject this slip instead.` });

        // Mirrors POST /api/revolving-funds exactly (finance.js), just gated
        // behind approval instead of being immediate.
        const isCashLike = (c) => /^(111|112|113)/.test(String(c || ''));
        const srcCode = (acctMeta(slip.categoryCode) && isCashLike(slip.categoryCode)) ? slip.categoryCode : '111000';
        const srcName = acctMeta(srcCode)?.name || 'Cash on Hand';
        const amt = slip.amount;

        const fund = await RevolvingFund.create({
          name: slip.fundName, initialAmount: amt, currentBalance: amt,
          description: slip.description || '', createdBy: req.user?.name,
        });

        const reference = await mkSeqRef('RF-OPEN');
        const je = await JournalEntry.create({
          date: new Date(), description: `Revolving Fund established: ${slip.fundName} (from ${srcName}) [${slip.slipNumber}]`,
          lines: [
            { accountCode: '114000', accountName: 'Petty Cash / Revolving Fund', debit: amt, credit: 0 },
            { accountCode: srcCode, accountName: srcName, debit: 0, credit: amt },
          ],
          totalDebit: amt, totalCredit: amt, reference,
        });
        await issueCheckVoucher(req, {
          payeeType: 'other', payeeName: `Petty cash: ${slip.fundName}`,
          amount: amt, purpose: 'petty-cash', sourceAccount: srcCode,
          referenceNumber: slip.slipNumber || '',
          notes: 'Fund opened', journalEntryRef: reference,
        });
        await RevolvingFundTx.create({
          fundId: fund._id, type: 'replenishment', amount: amt,
          description: `Fund opened: initial amount [${slip.slipNumber}]`,
          performedBy: slip.preparedBy, balanceAfter: amt, journalRef: je._id,
        });

        slip.resultRefId = String(fund._id);
        slip.resultRefLabel = reference;
        slip.status = 'Approved';
        slip.approvedBy = req.user?.name || '';
        slip.approvedAt = new Date();
        await slip.save();

        await logAudit(req, { action: 'approve', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber: slip.slipNumber, approvedBy: slip.approvedBy, fundId: fund._id } });
        emitToMgr('erpUpdated');
        return res.json({ success: true, slip, fund });
      }

      if (slip.type === 'fund-replenish') {
        const fund = await RevolvingFund.findById(slip.fundId);
        if (!fund || !fund.isActive) return res.status(404).json({ success: false, error: 'Fund no longer exists or was closed.' });

        // Validate -> approve -> pay: the fund is topped up only for spending
        // whose receipts have been checked (Revolving Funds -> liquidation).
        const unchecked = await RevolvingFundTx.find({ fundId: fund._id, 'validation.status': 'Unvalidated' }, { amount: 1 }).lean();
        if (unchecked.length) {
          const total = unchecked.reduce((s, t) => s + (t.amount || 0), 0);
          return res.status(409).json({
            success: false, needsValidation: true,
            error: `${unchecked.length} spend(s) from ${fund.name} totalling ₱${total.toFixed(2)} have not been validated against their receipts yet. Validate or reject them first.`,
          });
        }

        const isCashLike = (c) => /^(111|112|113)/.test(String(c || ''));
        const srcCode = (acctMeta(slip.categoryCode) && isCashLike(slip.categoryCode)) ? slip.categoryCode : '111000';
        const srcName = acctMeta(srcCode)?.name || 'Cash on Hand';

        // Re-derive "top up to full" from the CURRENT balance, not whatever
        // it was when the slip was filed - the whole reason this needs
        // approval is money actually moves, so it has to be right as of now.
        const shortfall = +(fund.initialAmount - fund.currentBalance).toFixed(2);
        const amt = slip.amount > 0 ? slip.amount : shortfall;
        if (amt <= 0) return res.status(400).json({ success: false, error: 'Fund is already full; nothing to replenish - reject this slip instead.' });

        fund.currentBalance = +(fund.currentBalance + amt).toFixed(2);
        await fund.save();

        const reference = await mkSeqRef('RF-IN');
        const je = await JournalEntry.create({
          date: new Date(),
          description: `Revolving Fund replenishment: ${fund.name} (from ${srcName}) [${slip.slipNumber}]${slip.description ? ': ' + slip.description : ''}`,
          lines: [
            { accountCode: '114000', accountName: 'Petty Cash / Revolving Fund', debit: amt, credit: 0 },
            { accountCode: srcCode, accountName: srcName, debit: 0, credit: amt },
          ],
          totalDebit: amt, totalCredit: amt, reference,
        });
        await issueCheckVoucher(req, {
          payeeType: 'other', payeeName: `Petty cash: ${fund.name}`,
          amount: amt, purpose: 'petty-cash', sourceAccount: srcCode,
          referenceNumber: slip.slipNumber || '',
          notes: `Fund replenished${slip.description ? ` - ${slip.description}` : ''}`,
          journalEntryRef: reference,
        });
        const tx = await RevolvingFundTx.create({
          fundId: fund._id, type: 'replenishment', amount: amt,
          description: slip.description || `Replenished ₱${amt.toFixed(2)}; balance restored`,
          performedBy: slip.preparedBy, balanceAfter: fund.currentBalance, journalRef: je._id,
        });

        slip.resultRefId = String(tx._id);
        slip.resultRefLabel = reference;
        slip.status = 'Approved';
        slip.approvedBy = req.user?.name || '';
        slip.approvedAt = new Date();
        await slip.save();

        await logAudit(req, { action: 'approve', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber: slip.slipNumber, approvedBy: slip.approvedBy, amount: amt } });
        emitToMgr('erpUpdated');
        return res.json({ success: true, slip, fund, tx });
      }

      if (slip.type === 'petty-cash') {
        const fund = await RevolvingFund.findById(slip.fundId);
        if (!fund || !fund.isActive) return res.status(404).json({ success: false, error: 'Fund no longer exists or was closed.' });
        if (slip.amount > fund.currentBalance) return res.status(400).json({ success: false, error: `Insufficient fund balance. Available: ₱${fund.currentBalance.toFixed(2)}` });

        const { ACCOUNTS } = await import('../lib/chartOfAccounts.js');
        const expCode = slip.categoryCode || '760000';
        const expName = ACCOUNTS[expCode]?.name || acctMeta(expCode)?.name || 'Other Operating Expenses';

        fund.currentBalance = +(fund.currentBalance - slip.amount).toFixed(2);
        await fund.save();

        const reference = await mkSeqRef('RF-OUT');
        const je = await JournalEntry.create({
          date: new Date(), description: `Revolving Fund disbursement (${fund.name}): ${slip.description} [${slip.slipNumber}]`,
          lines: [
            { accountCode: expCode, accountName: expName, debit: slip.amount, credit: 0 },
            { accountCode: '114000', accountName: 'Petty Cash / Revolving Fund', debit: 0, credit: slip.amount },
          ],
          totalDebit: slip.amount, totalCredit: slip.amount,
          reference,
        });
        await issueCheckVoucher(req, {
          payeeType: 'other', payeeName: slip.payee || slip.description || `Petty cash: ${fund.name}`,
          amount: slip.amount, purpose: 'petty-cash', sourceAccount: '114000',
          referenceNumber: slip.slipNumber || '',
          notes: `Paid out of ${fund.name}`,
          journalEntryRef: reference,
        });
        const tx = await RevolvingFundTx.create({
          fundId: fund._id, type: 'disbursement', amount: slip.amount,
          description: slip.description, categoryCode: expCode, payee: slip.payee || '', refNo: slip.refNo || '',
          performedBy: slip.preparedBy, balanceAfter: fund.currentBalance,
          journalRef: je._id,
        });

        slip.resultRefId = String(tx._id);
        slip.resultRefLabel = reference;
        slip.status = 'Approved';
        slip.approvedBy = req.user?.name || '';
        slip.approvedAt = new Date();
        await slip.save();

        await logAudit(req, { action: 'approve', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber: slip.slipNumber, approvedBy: slip.approvedBy } });
        emitToMgr('erpUpdated');
        return res.json({ success: true, slip, fund });
      }

      // type === 'procurement' - approval creates the real Purchase Order.
      const year = new Date(slip.expectedDate || Date.now()).getFullYear();
      const poNumber = await generateNextSequence(PurchaseOrder, `PO-${year}`, 'poNumber');
      const estTotal = +slip.lines.reduce((s, l) => s + l.orderedQty * l.unitCost, 0).toFixed(2);
      const po = await PurchaseOrder.create({
        poNumber, supplier: slip.supplier, supplierId: slip.supplierId || null,
        status: 'Ordered', expectedDate: slip.expectedDate,
        ...(slip.payOnDelivery ? { payOnDelivery: true, payOnDeliveryAccount: slip.payOnDeliveryAccount || '111000' } : {}),
        orderDiscount: slip.orderDiscount || 0,
        notes: `${slip.notes || ''}${slip.notes ? ' - ' : ''}Requisition ${slip.slipNumber}`.trim(),
        lines: slip.lines.map(l => ({
          purchaseType: l.purchaseType || 'inventory',
          assetAccountCode: l.assetAccountCode || '',
          expenseAccountCode: l.expenseAccountCode || '',
          usefulLifeMonths: l.usefulLifeMonths ?? null,
          salvageValue: l.salvageValue || 0,
          invId: l.invId, itemName: l.itemName, itemCode: l.itemCode, unit: l.unit, packSize: l.packSize,
          orderedQty: l.orderedQty, unitCost: l.unitCost, listUnitCost: l.listUnitCost ?? null, discountPercent: l.discountPercent || 0, saveCost: !!l.saveCost,
          expiryDate: l.expiryDate, productionDate: l.productionDate,
          expiryWarnDays: l.expiryWarnDays, lowStockThreshold: l.lowStockThreshold,
          stockLocation: l.stockLocation, stockCategory: l.stockCategory, creditAccount: l.creditAccount,
          receivedQty: null,
        })),
        estTotal, actualTotal: 0,
      });
      const supplierPrices = await rememberSupplierCosts({ Supplier: mongoose.model('Supplier'), supplierId: po.supplierId, lines: po.lines, tenant: tenantScope(req) });

      slip.resultRefId = String(po._id);
      slip.resultRefLabel = poNumber;
      slip.status = 'Approved';
      slip.approvedBy = req.user?.name || '';
      slip.approvedAt = new Date();
      await slip.save();

      await logAudit(req, { action: 'approve', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber: slip.slipNumber, approvedBy: slip.approvedBy, poNumber, ...(supplierPrices.length ? { supplierPrices } : {}) } });
      emitToAll('menuUpdated');
      emitToMgr('erpUpdated');
      res.json({ success: true, slip, purchaseOrder: po });
    } catch (err) {
      log.error?.({ err }, 'POST /api/requisition-slips/:id/approve failed');
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  }));

  // ── REJECT ────────────────────────────────────────────────────────────────
  app.post('/api/requisition-slips/:id/reject', verifyToken, ...canApproveReq, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const { reason } = req.body || {};
      if (!reason?.trim()) return res.status(400).json({ success: false, error: 'A reason is required to reject a slip.' });
      const slip = await RequisitionSlip.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
      if (!slip) return res.status(404).json({ success: false, error: 'Not found' });
      if (slip.status !== 'Pending') return res.status(409).json({ success: false, error: `Only a Pending slip can be rejected (this one is ${slip.status}).` });

      slip.status = 'Rejected';
      slip.rejectedBy = req.user?.name || '';
      slip.rejectedAt = new Date();
      slip.rejectionReason = reason.trim().slice(0, 500);
      await slip.save();

      await logAudit(req, { action: 'reject', entity: 'RequisitionSlip', entityId: slip._id, after: { slipNumber: slip.slipNumber, reason: slip.rejectionReason } });
      res.json({ success: true, slip });
    } catch (err) {
      log.error?.({ err }, 'POST /api/requisition-slips/:id/reject failed');
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });
}

// Payroll: what the work cost, and what each person actually took home.
//
// The two are not the same number, and the gap is the whole reason this module
// exists. Gross pay is the expense - it is what the business owed for the work
// done. The statutory deductions come out of the EMPLOYEE's money, and the
// business holds them until each agency is paid. Recording only the net would
// understate wages and make three separate liabilities disappear.
//
//   run approved   DR 610000 Salaries & Wages   gross
//                  CR 240100/240200/240300      SSS / PhilHealth / Pag-IBIG
//                  CR 230200                    tax withheld on compensation
//                  CR 240400 Net Pay Payable    what is still owed to staff
//
//   run paid       DR 240400 Net Pay Payable    the obligation is discharged
//                  CR cash / bank               the money that actually left
//
// Two steps, not one, for the same reason purchase orders separate receiving
// from paying: approving the payroll and handing over the money happen on
// different days, and a payroll approved on the 28th but paid on the 3rd is a
// liability in between. Collapsing them would put the wages in the wrong month
// or the cash outflow in the wrong one.
import { businessDateStr } from '../lib/businessTime.js';
import { captureError } from '../lib/errorLog.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';
import { requireModule } from '../lib/optionalModules.js';
import { commissionsFromDb } from '../lib/commissions.js';
import { computeLine, mergeRules, readRules, PAY_FREQUENCIES } from '../lib/payrollCalc.js';

import { atomic } from '../lib/atomicRoute.js';
import { roundMoney } from '../lib/money.js';
export default function registerPayroll(ctx) {
  const {
    app, mongoose, IS_PROD, log, BUSINESS_TYPE, tenantScope, logAudit, issueCheckVoucher,
    PayrollRun, JournalEntry, Settings,
    assertBalanced, acctMeta, mkSeqRef, currentBranchCode, periodLockFor,
    verifyToken, requireStaff, requirePermission,
  } = ctx;

  const enabled = requireModule(Settings, 'payroll');
  const canView = [enabled, requireStaff, requirePermission('payroll.view')];
  const canPost = [enabled, requireStaff, requirePermission('payroll.manage')];

  const money = (n) => roundMoney(n);
  const isCashLike = (c) => /^(111|112|113|114)/.test(String(c || ''));
  const nameOf = (code, fallback) => acctMeta(code)?.name || fallback || code;

  // Where each deduction is held between being withheld and being remitted.
  const DEDUCTION_ACCOUNTS = {
    sss: '240100',
    philhealth: '240200',
    pagibig: '240300',
    withholdingTax: '230200',
  };

  // One employee's line, with the arithmetic done once and stored.
  function buildLine(raw) {
    // Basic pay is `basicPay` when the caller sends the split (the draft
    // screen does), else `grossPay` as it always was. Extra pay is added on
    // top; a stored line sent back carries basicPay, so it is never added twice.
    const hasSplit = raw?.basicPay !== undefined && raw?.basicPay !== null && raw?.basicPay !== '';
    // A computed line (lib/payrollCalc.js) carries its earnings: gross is
    // what was earned less absences. A hand-typed line is basic + extra.
    const earnings = Array.isArray(raw?.earnings) ? raw.earnings
      .map(e => ({ key: String(e.key || ''), label: String(e.label || e.key || '').slice(0, 80), amount: money(e.amount), taxable: !!e.taxable }))
      .filter(e => e.amount > 0) : [];
    const absenceDeduction = Math.max(0, money(raw?.absenceDeduction));
    const basic = earnings.length ? money(earnings.filter(e => e.key === 'basic').reduce((s, e) => s + e.amount, 0)) : money(hasSplit ? raw.basicPay : raw?.grossPay);
    const allowances = earnings.length ? money(earnings.filter(e => e.key !== 'basic').reduce((s, e) => s + e.amount, 0)) : Math.max(0, money(raw?.allowances));
    const gross = money(basic + allowances - absenceDeduction);
    if (!(gross > 0)) throw new Error(`${raw?.employeeName || 'A line'} needs a gross pay above zero.`);
    if (!String(raw?.employeeName || '').trim()) throw new Error('Every line needs an employee name.');

    const sss = Math.max(0, money(raw.sss));
    const philhealth = Math.max(0, money(raw.philhealth));
    const pagibig = Math.max(0, money(raw.pagibig));
    const withholdingTax = Math.max(0, money(raw.withholdingTax));
    const otherDeductions = Math.max(0, money(raw.otherDeductions));
    const deductions = money(sss + philhealth + pagibig + withholdingTax + otherDeductions);

    // Nobody takes home a negative amount. A run where the deductions exceed
    // the pay is a data-entry error, and posting it would credit the employee
    // with owing the business money through the payroll account.
    if (deductions > gross) {
      throw new Error(`${raw.employeeName}: deductions (${deductions.toFixed(2)}) exceed gross pay (${gross.toFixed(2)}).`);
    }

    return {
      employeeName: String(raw.employeeName).trim(),
      employeeId: String(raw.employeeId || '').trim(),
      sssNumber: String(raw.sssNumber || '').trim(),
      philhealthNumber: String(raw.philhealthNumber || '').trim(),
      pagibigNumber: String(raw.pagibigNumber || '').trim(),
      tin: String(raw.tin || '').trim(),
      basicPay: basic, allowances, grossPay: gross, sss, philhealth, pagibig, withholdingTax, otherDeductions,
      netPay: money(gross - deductions),
      notes: String(raw.notes || '').slice(0, 200),
      earnings, absenceDeduction,
      taxableIncome: Math.max(0, money(raw.taxableIncome)),
      nonTaxablePay: Math.max(0, money(raw.nonTaxablePay)),
      sssER: Math.max(0, money(raw.sssER)), philhealthER: Math.max(0, money(raw.philhealthER)), pagibigER: Math.max(0, money(raw.pagibigER)),
    };
  }

  // Fill in each employee's statutory numbers from their staff record, unless
  // the caller supplied them. Done when the run is built, so the numbers are
  // frozen onto the payslip rather than followed by reference - correcting a
  // number next year must not rewrite the slips already issued under the old.
  const withStaffNumbers = async (lines) => {
    const User = mongoose.models.User;
    if (!User) return lines;
    const names = [...new Set(lines.map(l => String(l?.employeeName || '').trim()).filter(Boolean))];
    if (!names.length) return lines;
    const staff = await User.find({ name: { $in: names } },
      { name: 1, sssNumber: 1, philhealthNumber: 1, pagibigNumber: 1, tin: 1, employeeNumber: 1 }).lean();
    const byName = new Map(staff.map(u => [u.name, u]));
    return lines.map((l) => {
      const u = byName.get(String(l?.employeeName || '').trim());
      if (!u) return l;
      return {
        ...l,
        employeeId: l.employeeId || u.employeeNumber || '',
        sssNumber: l.sssNumber || u.sssNumber || '',
        philhealthNumber: l.philhealthNumber || u.philhealthNumber || '',
        pagibigNumber: l.pagibigNumber || u.pagibigNumber || '',
        tin: l.tin || u.tin || '',
      };
    });
  };

  const sum = (lines, field) => money(lines.reduce((s, l) => s + (l[field] || 0), 0));
  const totalsFor = (lines) => ({
    gross: sum(lines, 'grossPay'),
    sss: sum(lines, 'sss'),
    philhealth: sum(lines, 'philhealth'),
    pagibig: sum(lines, 'pagibig'),
    withholdingTax: sum(lines, 'withholdingTax'),
    otherDeductions: sum(lines, 'otherDeductions'),
    net: sum(lines, 'netPay'),
    sssER: sum(lines, 'sssER'), philhealthER: sum(lines, 'philhealthER'), pagibigER: sum(lines, 'pagibigER'),
  });

  // ── LIST ──────────────────────────────────────────────────────────────────
  // The accounts ticked "Employee" in User Control - who Payroll offers when
  // lines are added. Pay rate and employee number come along; the statutory
  // numbers are copied onto the run when it is saved (see fillNumbers above).
  // Each seller's commission for the pay period, worked out as the Commissions
  // report does, so it can be added to their pay as extra.
  app.get('/api/payroll/commissions', verifyToken, ...canView, async (req, res) => {
    try {
      const { start, end } = req.query;
      if (!start || !end) return res.status(400).json({ success: false, error: 'Set the pay period first.' });
      const { sellers } = await commissionsFromDb(mongoose, {
        businessType: BUSINESS_TYPE, ...tenantScope(req), status: 'Completed', isComplimentary: { $ne: true },
        createdAt: { $gte: dayStart(start), $lte: dayEnd(end) },
      });
      res.json({ success: true, sellers: sellers.filter((x) => x.commissionEarned > 0) });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── RULES AND COMPUTATION ─────────────────────────────────────────────────
  // Tax brackets, contribution rates and which pay is taxable: defaults from
  // lib/payrollCalc.js, changed here when the government changes them.
  const loadRules = async () => mergeRules((await Settings.findOne({ key: 'payrollRules' }).lean())?.value);
  app.get('/api/payroll/rules', verifyToken, ...canView, async (req, res) => {
    try { res.json({ success: true, rules: await loadRules() }); }
    catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });
  app.put('/api/payroll/rules', verifyToken, ...canPost, async (req, res) => {
    try {
      const read = req.body?.reset ? { rules: mergeRules({}) } : readRules(req.body);
      if (read.error) return res.status(400).json({ success: false, error: read.error });
      const before = await loadRules();
      await Settings.findOneAndUpdate({ key: 'payrollRules' }, { $set: { value: req.body?.reset ? null : read.rules } }, { upsert: true });
      await logAudit(req, { action: 'update', entity: 'PayrollRules', before, after: read.rules });
      res.json({ success: true, rules: read.rules });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });
  // Works the lines out without saving: the screen shows the result to check.
  app.post('/api/payroll/compute', verifyToken, ...canView, async (req, res) => {
    try {
      const frequency = PAY_FREQUENCIES[req.body?.frequency] ? req.body.frequency : 'semiMonthly';
      const rules = await loadRules();
      const lines = (Array.isArray(req.body?.lines) ? req.body.lines : []).slice(0, 500)
        .map(l => ({ employeeName: l.employeeName, ...computeLine(l, rules, frequency) }));
      res.json({ success: true, frequency, lines });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── PAYROLL REPORT ────────────────────────────────────────────────────────
  // Approved and paid runs over a range, per employee: what was earned
  // (taxable and not), taken off, withheld, and what the employer paid on top.
  app.get('/api/payroll/report', verifyToken, ...canView, async (req, res) => {
    try {
      const { start, end } = req.query;
      if (!start || !end) return res.status(400).json({ success: false, error: 'Give a start and an end date.' });
      const runs = await PayrollRun.find({ businessType: BUSINESS_TYPE, ...tenantScope(req), status: { $in: ['Approved', 'Paid'] },
        periodEnd: { $gte: dayStart(start), $lte: dayEnd(end) } }).sort({ periodEnd: 1 }).lean();
      const FIELDS = ['grossPay', 'taxableIncome', 'nonTaxablePay', 'absenceDeduction', 'sss', 'philhealth', 'pagibig', 'withholdingTax', 'otherDeductions', 'netPay', 'sssER', 'philhealthER', 'pagibigER'];
      const by = new Map();
      for (const r of runs) for (const l of r.lines || []) {
        const k = l.employeeName;
        const row = by.get(k) || { employeeName: k, employeeId: l.employeeId || '', tin: l.tin || '', runs: 0, ...Object.fromEntries(FIELDS.map(f => [f, 0])) };
        row.runs += 1;
        for (const f of FIELDS) row[f] = money(row[f] + (Number(l[f]) || 0));
        by.set(k, row);
      }
      const rows = [...by.values()].sort((a, b) => a.employeeName.localeCompare(b.employeeName));
      const totals = Object.fromEntries(FIELDS.map(f => [f, money(rows.reduce((s, r) => s + r[f], 0))]));
      res.json({ success: true, start, end, runs: runs.map(r => ({ reference: r.reference, periodStart: r.periodStart, periodEnd: r.periodEnd, status: r.status })), rows, totals });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  app.get('/api/payroll/employees', verifyToken, ...canView, async (req, res) => {
    try {
      const employees = await mongoose.model('User').find({ isEmployee: true }, { name: 1, employeeNumber: 1, dailyRate: 1, role: 1 }).sort({ name: 1 }).lean();
      res.json({ success: true, employees: employees.map(e => ({ _id: e._id, name: e.name, employeeNumber: e.employeeNumber || '', dailyRate: e.dailyRate || 0, role: e.role })) });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  app.get('/api/payroll-runs', verifyToken, ...canView, async (req, res) => {
    try {
      const q = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
      if (req.query.status) q.status = req.query.status;
      if (req.query.start || req.query.end) {
        q.periodEnd = {};
        if (req.query.start) q.periodEnd.$gte = dayStart(req.query.start);
        if (req.query.end) q.periodEnd.$lte = dayEnd(req.query.end);
      }
      const runs = await PayrollRun.find(q).sort({ periodEnd: -1 }).limit(200).lean();
      res.json({
        success: true, runs,
        totals: {
          gross: money(runs.reduce((s, r) => s + (r.totals?.gross || 0), 0)),
          net: money(runs.reduce((s, r) => s + (r.totals?.net || 0), 0)),
          unpaid: money(runs.filter(r => r.status === 'Approved').reduce((s, r) => s + (r.totals?.net || 0), 0)),
        },
      });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // -- WHAT TO REMIT, AND UNDER WHOSE NUMBER ---------------------------------
  // GET /api/payroll-runs/remittance?agency=sss|philhealth|pagibig|tax&start=&end=
  //
  // The liabilities summary says how much is owed to each agency. That is not
  // what the agency asks for: every one of them wants the amount broken down by
  // employee, against that employee's own account number. Without this the
  // monthly filing was assembled by hand from the payslips, which is where the
  // numbers get transposed.
  //
  // Only Approved and Paid runs count - a draft has not been committed to the
  // books, so remitting against it would pay over money never withheld.
  const AGENCIES = {
    sss:        { field: 'sss',             idField: 'sssNumber',        label: 'SSS',        code: '240100' },
    philhealth: { field: 'philhealth',      idField: 'philhealthNumber', label: 'PhilHealth', code: '240200' },
    pagibig:    { field: 'pagibig',         idField: 'pagibigNumber',    label: 'Pag-IBIG',   code: '240300' },
    tax:        { field: 'withholdingTax',  idField: 'tin',              label: 'Withholding tax', code: '230200' },
  };

  app.get('/api/payroll-runs/remittance', verifyToken, ...canView, async (req, res) => {
    try {
      const agency = AGENCIES[String(req.query.agency || 'sss').toLowerCase()];
      if (!agency) {
        return res.status(400).json({ success: false, error: 'Pick one of: sss, philhealth, pagibig, tax.' });
      }
      const end = req.query.end ? dayEnd(req.query.end) : dayEnd(new Date());
      const start = req.query.start
        ? dayStart(req.query.start)
        : dayStart(new Date(end.getFullYear(), end.getMonth(), 1));

      if ([start, end].some(d => Number.isNaN(d?.getTime?.()))) {
        return res.status(400).json({ success: false, error: 'Those dates are not readable. Use YYYY-MM-DD.' });
      }
      if (end < start) {
        return res.status(400).json({ success: false, error: 'The period ends before it starts.' });
      }

      const runs = await PayrollRun.find({
        businessType: BUSINESS_TYPE, ...tenantScope(req),
        status: { $in: ['Approved', 'Paid'] },
        payDate: { $gte: start, $lte: end },
      }).sort({ payDate: 1 }).lean();

      // One row per employee across the period, not one per run - the agency
      // files a single figure per member per month.
      const byEmployee = new Map();
      for (const run of runs) {
        for (const line of run.lines || []) {
          const amount = money(line[agency.field] || 0);
          if (amount <= 0) continue;
          const key = `${line.employeeName}|${line[agency.idField] || ''}`;
          const row = byEmployee.get(key) || {
            employeeName: line.employeeName,
            employeeId: line.employeeId || '',
            idNumber: line[agency.idField] || '',
            grossPay: 0, amount: 0, runs: [],
          };
          row.grossPay = money(row.grossPay + (line.grossPay || 0));
          row.amount = money(row.amount + amount);
          if (!row.runs.includes(run.reference)) row.runs.push(run.reference);
          byEmployee.set(key, row);
        }
      }
      const rows = [...byEmployee.values()].sort((a, b) => a.employeeName.localeCompare(b.employeeName));

      res.json({
        success: true,
        agency: { key: String(req.query.agency || 'sss').toLowerCase(), label: agency.label, accountCode: agency.code, accountName: nameOf(agency.code) },
        period: { start, end },
        rows,
        total: money(rows.reduce((t, r) => t + r.amount, 0)),
        // Named so the filing clerk can chase the gaps BEFORE the deadline
        // rather than discovering them in a rejected submission.
        missingNumbers: rows.filter(r => !r.idNumber).map(r => r.employeeName),
        runCount: runs.length,
      });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  app.get('/api/payroll-runs/:id', verifyToken, ...canView, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const run = await PayrollRun.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).lean();
      if (!run) return res.status(404).json({ success: false, error: 'Not found' });
      res.json({ success: true, run });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── DRAFT ─────────────────────────────────────────────────────────────────
  // Nothing posts here. A draft is a working document - the figures get
  // checked against timesheets before anyone commits them to the books.
  app.post('/api/payroll-runs', verifyToken, ...canPost, async (req, res) => {
    try {
      const { periodStart, periodEnd, payDate, lines, notes } = req.body || {};
      const frequency = PAY_FREQUENCIES[req.body?.frequency] ? req.body.frequency : 'semiMonthly';
      if (!periodStart || !periodEnd) return res.status(400).json({ success: false, error: 'The pay period start and end are required.' });
      const start = dayStart(periodStart);
      const end = dayEnd(periodEnd);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return res.status(400).json({ success: false, error: 'Invalid pay period.' });
      if (end < start) return res.status(400).json({ success: false, error: 'The pay period ends before it starts.' });

      if (!Array.isArray(lines) || lines.length === 0) {
        return res.status(400).json({ success: false, error: 'Add at least one employee.' });
      }

      let built;
      try { built = (await withStaffNumbers(lines)).map(buildLine); }
      catch (e) { return res.status(400).json({ success: false, error: e.message }); }

      const run = await PayrollRun.create({
        businessType: BUSINESS_TYPE, ...tenantScope(req),
        branchCode: await currentBranchCode(),
        reference: await mkSeqRef('PAY'),
        periodStart: start, periodEnd: end,
        payDate: payDate ? dayStart(payDate) : end,
        lines: built, totals: totalsFor(built), frequency,
        notes: notes || '', createdBy: req.user?.name || '',
      });

      await logAudit(req, { action: 'create', entity: 'PayrollRun', entityId: run._id, after: { reference: run.reference, employees: built.length, gross: run.totals.gross } });
      res.json({ success: true, run });
    } catch (err) {
      log.error?.({ err }, 'POST /api/payroll-runs failed');
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });

  // ── EDIT A DRAFT ──────────────────────────────────────────────────────────
  app.put('/api/payroll-runs/:id', verifyToken, ...canPost, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const run = await PayrollRun.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
      if (!run) return res.status(404).json({ success: false, error: 'Not found' });
      // Once it has posted, the payslips are records of what was actually paid.
      if (run.status !== 'Draft') return res.status(409).json({ success: false, error: `Only a draft can be edited (this one is ${run.status}).` });

      if (Array.isArray(req.body?.lines)) {
        try { run.lines = (await withStaffNumbers(req.body.lines)).map(buildLine); }
        catch (e) { return res.status(400).json({ success: false, error: e.message }); }
        run.totals = totalsFor(run.lines);
      }
      if (req.body?.payDate) run.payDate = dayStart(req.body.payDate);
      if (req.body?.notes !== undefined) run.notes = String(req.body.notes).slice(0, 500);
      await run.save();
      res.json({ success: true, run });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });

  // ── APPROVE: the wages hit the books ──────────────────────────────────────
  app.post('/api/payroll-runs/:id/approve', verifyToken, ...canPost, atomic(mongoose, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const run = await PayrollRun.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
      if (!run) return res.status(404).json({ success: false, error: 'Not found' });
      if (run.status !== 'Draft') return res.status(409).json({ success: false, error: `Only a draft can be approved (this one is ${run.status}).` });

      // The wages belong to the period worked, so that is the date that has to
      // be open - approving a March payroll in April still moves March.
      const lock = await periodLockFor(run.periodEnd);
      if (lock) return res.status(423).json({ success: false, error: `Period ${lock.year}-${String(lock.month).padStart(2, '0')} is closed. Reopen the period first.` });

      const t = run.totals;
      const reference = await mkSeqRef('PAY-JE');
      const lines = [
        { accountCode: '610000', accountName: nameOf('610000', 'Salaries & Wages'), debit: t.gross, credit: 0 },
      ];
      for (const [field, code] of Object.entries(DEDUCTION_ACCOUNTS)) {
        if (t[field] > 0) lines.push({ accountCode: code, accountName: nameOf(code), debit: 0, credit: t[field] });
      }
      // Anything else held back (a cash advance being repaid, a uniform) is
      // still the employee's money not yet handed over, so it sits with the
      // rest of the net pay obligation rather than reducing the wage expense.
      // The employer's own SSS, PhilHealth and Pag-IBIG: a benefits expense,
      // owed to the same agencies as the employee shares.
      const ER = { sssER: '240100', philhealthER: '240200', pagibigER: '240300' };
      const erTotal = money(Object.keys(ER).reduce((s, k) => s + (t[k] || 0), 0));
      if (erTotal > 0) {
        lines.push({ accountCode: '620000', accountName: nameOf('620000', 'Employee Benefits'), debit: erTotal, credit: 0 });
        for (const [field, code] of Object.entries(ER)) if (t[field] > 0) lines.push({ accountCode: code, accountName: nameOf(code), debit: 0, credit: t[field] });
      }
      const owedToStaff = money(t.net + t.otherDeductions);
      if (owedToStaff > 0) {
        lines.push({ accountCode: '240400', accountName: nameOf('240400', 'Net Pay Payable'), debit: 0, credit: owedToStaff });
      }

      assertBalanced(lines, reference);
      await JournalEntry.create({
        date: run.periodEnd, reference,
        description: `Payroll ${run.reference} for ${run.lines.length} employee(s), period ending ${businessDateStr(run.periodEnd)}`,
        lines,
        totalDebit: money(lines.reduce((s, l) => s + l.debit, 0)),
        totalCredit: money(lines.reduce((s, l) => s + l.credit, 0)),
      });

      run.status = 'Approved';
      run.journalEntryRef = reference;
      run.approvedBy = req.user?.name || '';
      run.approvedAt = new Date();
      await run.save();

      await logAudit(req, { action: 'approve', entity: 'PayrollRun', entityId: run._id, after: { reference: run.reference, journalEntryRef: reference, gross: t.gross, net: t.net } });
      res.json({ success: true, run, reference });
    } catch (err) {
      log.error?.({ err }, 'POST /api/payroll-runs/:id/approve failed');
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  }));

  // ── PAY: the money actually leaves ────────────────────────────────────────
  app.post('/api/payroll-runs/:id/pay', verifyToken, ...canPost, atomic(mongoose, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const run = await PayrollRun.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) });
      if (!run) return res.status(404).json({ success: false, error: 'Not found' });
      if (run.status !== 'Approved') {
        return res.status(409).json({ success: false, error: `Only an approved run can be paid (this one is ${run.status}). Approving it first is what puts the wages in the books.` });
      }

      const { paidFromAccount, payDate } = req.body || {};
      const cashCode = (acctMeta(paidFromAccount) && isCashLike(paidFromAccount)) ? paidFromAccount : '111000';
      const when = payDate ? dayStart(payDate) : (run.payDate || new Date());
      const lock = await periodLockFor(when);
      if (lock) return res.status(423).json({ success: false, error: `Period ${lock.year}-${String(lock.month).padStart(2, '0')} is closed. Reopen the period first.` });

      // Only the take-home is handed over. Anything withheld under
      // "other deductions" was never going to the employee, so it stays on the
      // books until whoever it belongs to is settled.
      const paying = money(run.totals.net);
      if (!(paying > 0)) return res.status(400).json({ success: false, error: 'There is nothing to pay out on this run.' });

      const reference = await mkSeqRef('PAY-CV');
      const lines = [
        { accountCode: '240400', accountName: nameOf('240400', 'Net Pay Payable'), debit: paying, credit: 0 },
        { accountCode: cashCode, accountName: nameOf(cashCode), debit: 0, credit: paying },
      ];
      assertBalanced(lines, reference);
      await JournalEntry.create({
        date: when, reference,
        description: `Payroll ${run.reference} paid out to ${run.lines.length} employee(s)`,
        lines, totalDebit: paying, totalCredit: paying,
      });

      const voucher = await issueCheckVoucher(req, {
        payeeType: 'other',
        payeeName: `Payroll ${run.reference} - ${run.lines.length} employee(s)`,
        amount: paying, purpose: 'payroll', sourceAccount: cashCode,
        notes: `Net pay for ${businessDateStr(run.periodStart)} to ${businessDateStr(run.periodEnd)}`,
        journalEntryRef: reference, date: when,
      });

      run.status = 'Paid';
      run.paymentJournalRef = reference;
      run.paidFromAccount = cashCode;
      run.paidAt = new Date();
      await run.save();

      await logAudit(req, { action: 'update', entity: 'PayrollRun', entityId: run._id, after: { reference: run.reference, paid: paying, from: cashCode } });
      res.json({ success: true, run, reference, paid: paying, voucher });
    } catch (err) {
      log.error?.({ err }, 'POST /api/payroll-runs/:id/pay failed');
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  }));

  // ── ONE PERSON'S PAYSLIP ──────────────────────────────────────────────────
  app.get('/api/payroll-runs/:id/payslip/:index', verifyToken, ...canView, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, error: 'Not found' });
      const run = await PayrollRun.findOne({ _id: req.params.id, businessType: BUSINESS_TYPE, ...tenantScope(req) }).lean();
      if (!run) return res.status(404).json({ success: false, error: 'Not found' });
      const line = run.lines?.[parseInt(req.params.index, 10)];
      if (!line) return res.status(404).json({ success: false, error: 'No such line on this run.' });

      res.json({
        success: true,
        payslip: {
          reference: run.reference, status: run.status,
          periodStart: run.periodStart, periodEnd: run.periodEnd, payDate: run.payDate,
          ...line,
          totalDeductions: money(line.sss + line.philhealth + line.pagibig + line.withholdingTax + line.otherDeductions),
        },
      });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });


  // ── WHAT IS STILL OWED TO THE AGENCIES ────────────────────────────────────
  app.get('/api/payroll-runs/liabilities/summary', verifyToken, ...canView, async (req, res) => {
    try {
      const codes = [...Object.values(DEDUCTION_ACCOUNTS), '240400'];
      const rows = await JournalEntry.aggregate([
        { $unwind: '$lines' },
        { $match: { 'lines.accountCode': { $in: codes } } },
        { $group: {
          _id: '$lines.accountCode',
          credited: { $sum: { $ifNull: ['$lines.credit', 0] } },
          debited: { $sum: { $ifNull: ['$lines.debit', 0] } },
        } },
      ]);
      const byCode = new Map(rows.map(r => [r._id, r]));
      const liabilities = codes.map(code => {
        const r = byCode.get(code);
        return {
          accountCode: code, accountName: nameOf(code),
          withheld: money(r?.credited || 0),
          remitted: money(r?.debited || 0),
          outstanding: money((r?.credited || 0) - (r?.debited || 0)),
        };
      });
      res.json({
        success: true, liabilities,
        totalOutstanding: money(liabilities.reduce((s, l) => s + l.outstanding, 0)),
      });
    } catch (err) { (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message })); }
  });
}

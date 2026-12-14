import PayrollRules from './PayrollRules';
import PayrollReport from './PayrollReport';
import { useCallback, useEffect, useState } from 'react';
import { formatPeso } from '../../shared/money.js';
import { statusTone } from '../../shared/statusTone';
import {
  Users, Plus, RefreshCw, X, Trash2, Check, Banknote, FileText, ChevronLeft, Printer,
} from 'lucide-react';
import { useDashboard } from '../dashboard/DashboardContext';
import { buildBillingDocHTML, printBillingDoc } from '../../shared/billingDocument';
import * as ui from '../../shared/ui';

import { monthStartStr, todayStr } from '../../shared/businessDay.js';
import { useRefreshTick } from '../../shared/refreshBus';
import PagedRows from '../../shared/PagedRows';
// Payroll - what the work cost, and what each person took home.
//
// Those are different numbers, and the screen keeps them visibly apart: gross
// is the expense, the deductions are held for three different agencies, and
// only the net is handed over. Draft, approve, pay - three steps, because
// approving the payroll and handing over the money happen on different days.

const peso = formatPeso;
const shortDate = (d) => (d ? new Date(d).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '-');
const inputCls = 'w-full bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-sm text-fg focus:border-brand/50 focus:outline-none';
const numCls = 'w-full bg-page-bg border border-white/10 rounded px-2 py-1.5 text-xs text-right tabular-nums text-fg focus:border-brand/50 focus:outline-none';

// Shared colours (shared/statusTone.js): same meaning, same colour, on every screen.
const STATUS_TONE = new Proxy({}, { get: (_, k) => statusTone(k) });

// `grossPay` here is the BASIC pay typed on the line; `allowances` is extra
// pay on top. The server stores both and makes gross = basic + extra. `sel`
// is only this screen's tick for "apply to the ticked lines".
const blankLine = () => ({
  employeeName: '', employeeId: '', grossPay: '', allowances: '', sss: '', philhealth: '',
  pagibig: '', withholdingTax: '', otherDeductions: '', notes: '', sel: false,
  // For "Compute" (server lib/payrollCalc.js): non-taxable pay, overtime hours,
  // days absent at the daily rate - and the result, cleared when these change.
  nonTaxable: '', otHours: '', absentDays: '', dailyRate: '', computed: null,
});
// Changing any of these makes the computed figures out of date.
const COMPUTE_INPUTS = new Set(['grossPay', 'allowances', 'nonTaxable', 'otHours', 'absentDays']);

const num = (v) => Number(v) || 0;
const round2 = (n) => Math.round(n * 100) / 100;
const grossOf = (l) => (l.computed ? num(l.computed.grossPay) - num(l.computed.absenceDeduction)
  : num(l.grossPay) + num(l.allowances) + num(l.nonTaxable));
const netOf = (l) => grossOf(l) - num(l.sss) - num(l.philhealth) - num(l.pagibig)
  - num(l.withholdingTax) - num(l.otherDeductions);

// What "Apply to lines" can fill. Extra pay and other deductions ADD to what a
// line already has (a bonus on top of an allowance); the statutory amounts
// REPLACE it (a line has one SSS amount). A percent of extra pay is of basic
// pay; a percent of anything taken off is of gross (basic + extra).
export const APPLY_TARGETS = [
  { key: 'allowances',      label: 'Extra pay (allowance / bonus)', mode: 'add', base: 'basic' },
  { key: 'otherDeductions', label: 'Other deduction',               mode: 'add', base: 'gross' },
  { key: 'sss',             label: 'SSS',                           mode: 'set', base: 'gross' },
  { key: 'philhealth',      label: 'PhilHealth',                    mode: 'set', base: 'gross' },
  { key: 'pagibig',         label: 'Pag-IBIG',                      mode: 'set', base: 'gross' },
  { key: 'withholdingTax',  label: 'Withholding tax',               mode: 'set', base: 'gross' },
];

/** The lines after applying one rule: `how` is 'pct' or 'fixed', `scope` 'all' or 'selected'. */
export function applyToLines(lines, { key, how, value, scope }) {
  const t = APPLY_TARGETS.find(x => x.key === key);
  const v = Number(value);
  if (!t || !(v >= 0)) return lines;
  return lines.map(l => {
    if (!String(l.employeeName).trim()) return l;            // a blank row is not an employee yet
    if (scope === 'selected' && !l.sel) return l;
    const base = t.base === 'basic' ? num(l.grossPay) : grossOf(l);
    const amount = round2(how === 'pct' ? base * v / 100 : v);
    const next = t.mode === 'add' ? round2(num(l[key]) + amount) : amount;
    return { ...l, [key]: next ? String(next) : '' };
  });
}

export default function PayrollTab() {
  const { apiFetch, systemSettings = {} } = useDashboard();
  const [runs, setRuns] = useState([]);
  const [totals, setTotals] = useState({ gross: 0, net: 0, unpaid: 0 });
  const [liabilities, setLiabilities] = useState([]);
  const [loading, setLoading] = useState(false);
  const [draftOpen, setDraftOpen] = useState(false);
  const [openRun, setOpenRun] = useState(null);
  // The filing view: what to hand each agency, employee by employee, under
  // their own account number.
  const [remitOpen, setRemitOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await (await apiFetch('/api/payroll-runs')).json();
      if (d.success) { setRuns(d.runs || []); setTotals(d.totals || {}); }
      else ui.alert(d.error || 'Could not load payroll.');
      const l = await (await apiFetch('/api/payroll-runs/liabilities/summary')).json();
      if (l.success) setLiabilities(l.liabilities || []);
    } catch { /* keep the last good view */ }
    finally { setLoading(false); }
  }, [apiFetch]);

  const refreshTick = useRefreshTick();
  useEffect(() => { load(); }, [load, refreshTick]);

  const act = async (run, what) => {
    const label = what === 'approve' ? 'Approve' : 'Pay out';
    const detail = what === 'approve'
      ? `Post ${peso(run.totals.gross)} of wages to the books?\n\nThe deductions are held for SSS, PhilHealth, Pag-IBIG and the BIR. No cash moves yet - ${peso(run.totals.net)} becomes owed to staff.`
      : `Pay out ${peso(run.totals.net)} to ${run.lines.length} employee(s)?\n\nThis discharges what is owed to them. The deductions stay held until each agency is paid.`;
    if (!(await ui.confirm(detail))) return;
    try {
      const d = await (await apiFetch(`/api/payroll-runs/${run._id}/${what}`, {
        method: 'POST', body: JSON.stringify({}),
      })).json();
      if (!d.success) { ui.alert(d.error || `${label} failed.`); return; }
      ui.toast(`${label} done.`, { tone: 'success' });
      load();
    } catch { ui.alert('Network error.'); }
  };

  if (openRun) {
    return <RunDetail run={openRun} apiFetch={apiFetch} systemSettings={systemSettings}
      onBack={() => { setOpenRun(null); load(); }} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="flex items-center gap-2 font-black text-fg text-lg mr-auto">
          <Users size={18} /> Payroll
        </h1>
        <button onClick={load} disabled={loading}
          className="flex items-center gap-1.5 text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition disabled:opacity-40">
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
        <button onClick={() => setRulesOpen(true)}
          className="flex items-center gap-1.5 text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition">
          Tax &amp; contribution rules
        </button>
        <button onClick={() => setReportOpen(true)}
          className="flex items-center gap-1.5 text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition">
          Payroll report
        </button>
        <button onClick={() => setRemitOpen(true)}
          className="flex items-center gap-1.5 text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition">
          <FileText size={12} /> Remittance
        </button>
        <button onClick={() => setDraftOpen(true)}
          className="flex items-center gap-1.5 text-[10px] bg-brand hover:bg-brand/90 text-on-brand px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition">
          <Plus size={12} /> New Run
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
        {[
          ['Gross, all runs', peso(totals.gross), 'text-fg'],
          ['Net paid out', peso(totals.net), 'text-fg'],
          ['Approved, not yet paid', peso(totals.unpaid), totals.unpaid > 0 ? 'text-warning' : 'text-fg/70'],
        ].map(([label, val, cls]) => (
          <div key={label} className="bg-sidebar-bg border border-white/10 rounded-xl p-3">
            <p className="text-[10px] font-black uppercase tracking-widest text-fg/70">{label}</p>
            <p className={`text-base font-black tabular-nums ${cls}`}>{val}</p>
          </div>
        ))}
      </div>

      {/* What is still held on someone else's behalf. Three agencies, three
          schedules - a single pooled figure could not say which is short. */}
      {liabilities.some(l => l.outstanding > 0) && (
        <div className="bg-sidebar-bg border border-white/10 rounded-xl p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-2">Held, not yet remitted</p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {liabilities.map(l => (
              <div key={l.accountCode}>
                <p className="text-[10px] text-fg/75 truncate" title={String((l.accountName) ?? '')}>{l.accountName}</p>
                <p className={`text-sm font-black tabular-nums ${l.outstanding > 0 ? 'text-warning' : 'text-fg/65'}`}>
                  {peso(l.outstanding)}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-sidebar-bg border border-white/10 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[820px]">
            <thead>
              <tr className="text-[10px] font-black uppercase tracking-widest text-fg/70 border-b border-white/10">
                <th className="text-left px-3 py-2.5">Reference</th>
                <th className="text-left px-3 py-2.5">Period</th>
                <th className="text-right px-3 py-2.5">Staff</th>
                <th className="text-right px-3 py-2.5">Gross</th>
                <th className="text-right px-3 py-2.5">Deductions</th>
                <th className="text-right px-3 py-2.5">Net</th>
                <th className="text-left px-3 py-2.5">Status</th>
                <th className="text-right px-3 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 && (
                <tr><td colSpan={8} className="px-3 py-10 text-center text-fg/70">
                  {loading ? 'Loading…' : 'No payroll runs yet.'}
                </td></tr>
              )}
              {runs.map(r => {
                const deductions = (r.totals?.gross || 0) - (r.totals?.net || 0);
                return (
                  <tr key={r._id} className="border-b border-white/5 hover:bg-white/[0.02]">
                    <td className="px-3 py-2.5 font-bold text-fg">{r.reference}</td>
                    <td className="px-3 py-2.5 text-fg/65">{shortDate(r.periodStart)} - {shortDate(r.periodEnd)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-fg/65">{r.lines?.length || 0}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-fg">{peso(r.totals?.gross)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-warning">{peso(deductions)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-bold text-fg">{peso(r.totals?.net)}</td>
                    <td className="px-3 py-2.5">
                      <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded ${STATUS_TONE[r.status]}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        <button onClick={() => setOpenRun(r)}
                          className="text-[10px] border border-white/15 text-fg/75 hover:text-fg hover:bg-white/5 px-2 py-1 rounded font-bold uppercase tracking-wider transition">
                          Payslips
                        </button>
                        {r.status === 'Draft' && (
                          <button onClick={() => act(r, 'approve')}
                            className="flex items-center gap-1 text-[10px] bg-brand/10 hover:bg-brand/20 text-brand-text px-2 py-1 rounded font-bold uppercase tracking-wider transition">
                            <Check size={10} /> Approve
                          </button>
                        )}
                        {r.status === 'Approved' && (
                          <button onClick={() => act(r, 'pay')}
                            className="flex items-center gap-1 text-[10px] bg-brand hover:bg-brand/90 text-on-brand px-2 py-1 rounded font-bold uppercase tracking-wider transition">
                            <Banknote size={10} /> Pay out
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {draftOpen && (
        <DraftModal apiFetch={apiFetch}
          onClose={() => setDraftOpen(false)}
          onDone={() => { setDraftOpen(false); load(); }} />
      )}

      {remitOpen && <RemittanceModal apiFetch={apiFetch} onClose={() => setRemitOpen(false)} />}
      {rulesOpen && <PayrollRules apiFetch={apiFetch} onClose={() => setRulesOpen(false)} />}
      {reportOpen && <PayrollReport apiFetch={apiFetch} onClose={() => setReportOpen(false)} />}
    </div>
  );
}

function DraftModal({ apiFetch, onClose, onDone }) {
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [payDate, setPayDate] = useState('');
  const [lines, setLines] = useState([blankLine()]);
  const [saving, setSaving] = useState(false);
  const [frequency, setFrequency] = useState('semiMonthly');

  const setLine = (i, k, v) => setLines(prev => prev.map((l, j) => (j === i ? { ...l, [k]: v, ...(COMPUTE_INPUTS.has(k) ? { computed: null } : {}) } : l)));

  // SSS, PhilHealth, Pag-IBIG and tax worked out by the server's rules
  // (Payroll > Rules). Typed amounts in those columns are replaced; change one
  // afterwards and it stays as typed.
  const [computing, setComputing] = useState(false);
  const computeLines = async (src = lines) => {
    const filled = src.filter(l => String(l.employeeName).trim());
    if (!filled.length) { ui.alert('Add the employees first.'); return null; }
    setComputing(true);
    try {
      const d = await (await apiFetch('/api/payroll/compute', { method: 'POST', body: JSON.stringify({
        frequency,
        lines: filled.map(l => ({
          employeeName: l.employeeName, dailyRate: num(l.dailyRate), absentDays: num(l.absentDays), overtimeHours: num(l.otHours),
          earnings: { basic: num(l.grossPay), allowance: num(l.allowances), nonTaxableAllowance: num(l.nonTaxable) },
          otherDeductions: num(l.otherDeductions),
        })),
      }) })).json();
      if (!d.success) { ui.alert(d.error || 'Could not compute.'); return null; }
      let k = 0;
      const next = src.map(l => {
        if (!String(l.employeeName).trim()) return l;
        const c = d.lines[k++];
        return { ...l, computed: c, sss: String(c.sss), philhealth: String(c.philhealth), pagibig: String(c.pagibig), withholdingTax: String(c.withholdingTax) };
      });
      setLines(next);
      return next;
    } catch { ui.alert('Network error.'); return null; }
    finally { setComputing(false); }
  };

  // The accounts ticked "Employee" in User Control. Picking one by name ties the
  // line to that account, so the payslip carries its numbers; a name typed by
  // hand still works for someone with no login.
  const [employees, setEmployees] = useState([]);
  const [rule, setRule] = useState({ key: 'allowances', how: 'pct', value: '', scope: 'all' });
  const applyRule = () => {
    const target = APPLY_TARGETS.find(t => t.key === rule.key);
    const touched = lines.filter(l => String(l.employeeName).trim() && (rule.scope === 'all' || l.sel)).length;
    if (!touched) return ui.alert(rule.scope === 'all' ? 'Add the employees first.' : 'Tick the lines to apply it to.');
    setLines(prev => applyToLines(prev, rule));
    ui.toast(`${target.label}: ${rule.how === 'pct' ? `${rule.value}%` : `₱${rule.value}`} ${target.mode === 'add' ? 'added to' : 'set on'} ${touched} line(s).`, { tone: 'success' });
  };
  useEffect(() => {
    let alive = true;
    apiFetch('/api/payroll/employees').then(r => r.json())
      .then(d => { if (alive && d.success) setEmployees(d.employees || []); }).catch(() => {});
    return () => { alive = false; };
  }, [apiFetch]);
  const pickName = (i, name) => {
    const e = employees.find(x => x.name === name);
    setLines(prev => prev.map((l, j) => (j === i ? { ...l, employeeName: name, employeeId: e ? (e.employeeNumber || l.employeeId) : l.employeeId } : l)));
  };
  const addAllEmployees = () => {
    const have = new Set(lines.map(l => String(l.employeeName).trim()));
    const add = employees.filter(e => !have.has(e.name));
    if (!add.length) return ui.alert(employees.length ? 'Every employee already has a line.' : 'No account is marked as an employee yet. Tick "Employee (on payroll)" on their account in User Control.');
    setLines(prev => [...prev.filter(l => String(l.employeeName).trim()), ...add.map(e => ({ ...blankLine(), employeeName: e.name, employeeId: e.employeeNumber || '' }))]);
  };

  // Days clocked in, approved paid leave and approved overtime for the period,
  // at each person's daily rate - a starting point, still editable line by line.
  const [filling, setFilling] = useState(false);
  const fillFromTimesheet = async () => {
    if (!periodStart || !periodEnd) return ui.alert('Set the pay period first.');
    setFilling(true);
    try {
      const d = await (await apiFetch(`/api/payroll/timesheet?start=${periodStart}&end=${periodEnd}`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not read the timesheet.');
      if (!d.rows.length) return ui.alert('Nobody clocked in, took leave or worked overtime in that period.');
      const kept = lines.filter(l => String(l.employeeName).trim() && !d.rows.some(r => r.name === l.employeeName));
      setLines([...kept, ...d.rows.map(r => ({
        ...blankLine(), employeeName: r.name, employeeId: r.userId,
        // Basic for the days worked and paid leave; overtime goes in its own
        // column so Compute prices it at the overtime rate.
        grossPay: r.dailyRate ? String(Math.round(r.dailyRate * (r.daysWorked + r.paidLeaveDays) * 100) / 100) : '',
        dailyRate: r.dailyRate ? String(r.dailyRate) : '', otHours: r.overtimeHours ? String(r.overtimeHours) : '',
        notes: [
          `${r.daysWorked} day(s) worked`,
          r.paidLeaveDays ? `${r.paidLeaveDays} paid leave` : '',
          r.unpaidLeaveDays ? `${r.unpaidLeaveDays} unpaid leave` : '',
          r.overtimeHours ? `${r.overtimeHours}h overtime` : '',
        ].filter(Boolean).join(', '),
      }))]);
      const missing = d.rows.filter(r => r.missingRate).map(r => r.name);
      if (missing.length) ui.alert(`Filled. No daily rate on file for ${missing.join(', ')} - enter their gross by hand, or set the rate on their staff record.`);
      else ui.toast('Filled from the timesheet. Check each line before saving.', { tone: 'success' });
    } catch { ui.alert('Network error.'); }
    finally { setFilling(false); }
  };
  // Each seller's commission for the period (as on Reports > Commissions),
  // added to their extra pay - once: a line already noting it is skipped.
  const addCommissions = async () => {
    if (!periodStart || !periodEnd) return ui.alert('Set the pay period first.');
    setFilling(true);
    try {
      const d = await (await apiFetch(`/api/payroll/commissions?start=${periodStart}&end=${periodEnd}`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not read the commissions.');
      if (!d.sellers.length) return ui.alert('Nobody earned a commission in that period.');
      const next = [...lines.filter(l => String(l.employeeName).trim())];
      let added = 0;
      for (const sl of d.sellers) {
        const note = `commission ${sl.commissionEarned.toFixed(2)}`;
        let i = next.findIndex(l => l.employeeName === sl.name);
        if (i < 0) { next.push({ ...blankLine(), employeeName: sl.name }); i = next.length - 1; }
        if (String(next[i].notes || '').includes('commission ')) continue;
        next[i] = { ...next[i], allowances: String(round2(num(next[i].allowances) + sl.commissionEarned)),
          notes: [next[i].notes, note].filter(Boolean).join(', ') };
        added++;
      }
      setLines(next);
      ui.toast(added ? `Commission added to extra pay for ${added} person(s). Check each line.` : 'Commissions were already added.', { tone: 'success' });
    } catch { ui.alert('Network error.'); }
    finally { setFilling(false); }
  };
  const totals = lines.reduce((acc, l) => ({
    gross: acc.gross + grossOf(l),
    net: acc.net + Math.max(0, netOf(l)),
  }), { gross: 0, net: 0 });

  const submit = async () => {
    if (!periodStart || !periodEnd) return ui.alert('Set the pay period.');
    let filled = lines.filter(l => String(l.employeeName).trim());
    if (filled.length === 0) return ui.alert('Add at least one employee.');
    // Nothing typed for the government deductions and not computed yet: compute.
    if (filled.some(l => !l.computed && !['sss', 'philhealth', 'pagibig', 'withholdingTax'].some(k => String(l[k]).trim()))) {
      const next = await computeLines();
      if (!next) return;
      filled = next.filter(l => String(l.employeeName).trim());
    }
    const bad = filled.find(l => netOf(l) < 0);
    if (bad) return ui.alert(`${bad.employeeName}: the deductions come to more than the gross pay.`);

    setSaving(true);
    try {
      const d = await (await apiFetch('/api/payroll-runs', {
        method: 'POST',
        body: JSON.stringify({
          periodStart, periodEnd, payDate: payDate || periodEnd, frequency,
          lines: filled.map(l => ({
            employeeName: l.employeeName, employeeId: l.employeeId,
            basicPay: num(l.grossPay), allowances: num(l.allowances) + num(l.nonTaxable), grossPay: num(l.grossPay),
            sss: num(l.sss), philhealth: num(l.philhealth),
            pagibig: num(l.pagibig), withholdingTax: num(l.withholdingTax),
            otherDeductions: num(l.otherDeductions), notes: l.notes,
            // The computed breakdown, for the payslip and the payroll report.
            ...(l.computed ? {
              earnings: l.computed.earnings, absenceDeduction: l.computed.absenceDeduction,
              taxableIncome: l.computed.taxableIncome, nonTaxablePay: l.computed.nonTaxablePay,
              sssER: l.computed.sssER, philhealthER: l.computed.philhealthER, pagibigER: l.computed.pagibigER,
            } : {}),
          })),
        }),
      })).json();
      if (!d.success) { ui.alert(d.error || 'Could not save that run.'); return; }
      ui.toast('Draft saved. Nothing posts until it is approved.', { tone: 'success' });
      onDone();
    } catch { ui.alert('Network error.'); }
    finally { setSaving(false); }
  };

  const COLS = [
    ['grossPay', 'Basic'], ['allowances', 'Taxable extra'], ['nonTaxable', 'Non-taxable'], ['otHours', 'OT hrs'], ['absentDays', 'Absent days'],
    ['sss', 'SSS'], ['philhealth', 'PhilHealth'], ['pagibig', 'Pag-IBIG'], ['withholdingTax', 'Tax'], ['otherDeductions', 'Other'],
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-sidebar-bg border border-white/10 rounded-2xl shadow-2xl w-full max-w-4xl p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-black text-fg text-lg">New payroll run</h2>
            <p className="text-xs text-fg/75">A draft posts nothing - check it against the timesheets, then approve.</p>
          </div>
          <button onClick={onClose} className="text-fg/70 hover:text-fg transition"><X size={18} /></button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 mb-4">
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Paid</span>
            <select className={inputCls} value={frequency} onChange={e => { setFrequency(e.target.value); setLines(prev => prev.map(l => ({ ...l, computed: null }))); }}>
              <option value="semiMonthly">Twice a month</option>
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly</option>
            </select>
            <span className="block text-[10px] text-fg/70 mt-1">Picks the tax table and splits the monthly contributions.</span>
          </label>
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Period start</span>
            <input type="date" className={inputCls} value={periodStart} onChange={e => setPeriodStart(e.target.value)} />
          </label>
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Period end</span>
            <input type="date" className={inputCls} value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} />
            <span className="block text-[10px] text-fg/70 mt-1">The wages are dated here - that is the month they belong to.</span>
          </label>
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Pay date</span>
            <input type="date" className={inputCls} value={payDate} onChange={e => setPayDate(e.target.value)} />
            <span className="block text-[10px] text-fg/70 mt-1">When the cash actually leaves. Often a later month.</span>
          </label>
        </div>

        {/* One amount for everyone, or for the ticked lines: a percent of pay or
            a fixed peso amount. Each cell stays editable afterwards, so anyone
            who differs is just typed over. */}
        <div className="flex items-end gap-2 flex-wrap mb-3 p-3 border border-white/10 rounded-lg bg-white/[0.02]">
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Apply</span>
            <select className={inputCls} value={rule.key} onChange={e => setRule(r => ({ ...r, key: e.target.value }))}>
              {APPLY_TARGETS.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">As</span>
            <select className={inputCls} value={rule.how} onChange={e => setRule(r => ({ ...r, how: e.target.value }))}>
              <option value="pct">% of {APPLY_TARGETS.find(t => t.key === rule.key)?.base === 'basic' ? 'basic pay' : 'gross pay'}</option>
              <option value="fixed">Fixed amount (₱)</option>
            </select>
          </label>
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">{rule.how === 'pct' ? 'Percent' : 'Amount'}</span>
            <input type="number" min="0" step="0.01" className={`${inputCls} w-28`} value={rule.value} onChange={e => setRule(r => ({ ...r, value: e.target.value }))} placeholder={rule.how === 'pct' ? '10' : '500'} />
          </label>
          <label className="block">
            <span className="block text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">To</span>
            <select className={inputCls} value={rule.scope} onChange={e => setRule(r => ({ ...r, scope: e.target.value }))}>
              <option value="all">All lines</option>
              <option value="selected">Ticked lines ({lines.filter(l => l.sel && String(l.employeeName).trim()).length})</option>
            </select>
          </label>
          <button onClick={applyRule} disabled={rule.value === '' || (rule.scope === 'selected' && !lines.some(l => l.sel))}
            className="text-[10px] bg-brand text-on-brand px-3 py-2 rounded-lg font-bold uppercase tracking-wider disabled:opacity-40">Apply</button>
          <span className="text-[10px] text-fg/65 basis-full">
            {APPLY_TARGETS.find(t => t.key === rule.key)?.mode === 'add' ? 'Adds to what each line already has.' : 'Replaces what each line has in that column.'}
          </span>
        </div>

        <div className="overflow-x-auto border border-white/10 rounded-lg">
          <table className="w-full text-xs min-w-[1240px]">
            <thead>
              <tr className="text-[10px] font-black uppercase tracking-widest text-fg/70 border-b border-white/10">
                <th className="w-8 px-2 py-2">
                  <input type="checkbox" aria-label="Tick every line"
                    checked={lines.length > 0 && lines.every(l => l.sel)}
                    onChange={e => setLines(prev => prev.map(l => ({ ...l, sel: e.target.checked })))} />
                </th>
                <th className="text-left px-2 py-2">Employee</th>
                {COLS.map(([k, label]) => <th key={k} className="text-right px-2 py-2">{label}</th>)}
                <th className="text-right px-2 py-2">Net</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const net = netOf(l);
                return (
                  <tr key={i} className="border-b border-white/5">
                    <td className="px-2 py-1.5 text-center">
                      <input type="checkbox" aria-label={`Tick ${l.employeeName || 'this line'}`} checked={!!l.sel} onChange={e => setLine(i, 'sel', e.target.checked)} />
                    </td>
                    <td className="px-2 py-1.5">
                      <input className={numCls.replace('text-right tabular-nums', 'text-left')} value={l.employeeName} list="payroll-employees"
                        onChange={e => pickName(i, e.target.value)} placeholder="Name" aria-label="Employee" />
                    </td>
                    {COLS.map(([k]) => (
                      <td key={k} className="px-2 py-1.5">
                        <input type="number" min="0" step="0.01" className={numCls} value={l[k]}
                          onChange={e => setLine(i, k, e.target.value)} placeholder="0" />
                      </td>
                    ))}
                    <td className={`px-2 py-1.5 text-right tabular-nums font-bold ${net < 0 ? 'text-danger' : 'text-fg'}`}
                      title={l.computed ? `Taxable income ${peso(l.computed.taxableIncome)} · non-taxable ${peso(l.computed.nonTaxablePay)} · absences ${peso(l.computed.absenceDeduction)}` : 'Not computed yet'}>
                      {peso(net)}
                      {l.computed && <span className="block text-[10px] font-normal text-fg/60">taxable {peso(l.computed.taxableIncome)}</span>}
                    </td>
                    <td className="px-2 py-1.5">
                      {lines.length > 1 && (
                        <button onClick={() => setLines(prev => prev.filter((_, j) => j !== i))}
                          className="text-fg/65 hover:text-danger transition"><Trash2 size={12} /></button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between gap-4 mt-3">
          <div className="flex gap-2 flex-wrap">
          <button onClick={() => setLines(prev => [...prev, blankLine()])}
            className="flex items-center gap-1.5 text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-1.5 rounded-lg font-bold uppercase tracking-wider transition">
            <Plus size={11} /> Add employee
          </button>
          <button onClick={addAllEmployees}
            className="flex items-center gap-1.5 text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-1.5 rounded-lg font-bold uppercase tracking-wider transition">
            <Plus size={11} /> Add all employees{employees.length ? ` (${employees.length})` : ''}
          </button>
          <datalist id="payroll-employees">
            {employees.map(e => <option key={e._id} value={e.name}>{e.employeeNumber || ''}</option>)}
          </datalist>
          <button onClick={fillFromTimesheet} disabled={filling}
            className="flex items-center gap-1.5 text-[10px] border border-brand/40 text-brand hover:bg-brand/10 px-3 py-1.5 rounded-lg font-bold uppercase tracking-wider transition disabled:opacity-50">
            {filling ? 'Reading…' : 'Fill from timesheet'}
          </button>
          <button onClick={addCommissions} disabled={filling}
            className="flex items-center gap-1.5 text-[10px] border border-brand/40 text-brand hover:bg-brand/10 px-3 py-1.5 rounded-lg font-bold uppercase tracking-wider transition disabled:opacity-50">
            Add commissions
          </button>
          <button onClick={() => computeLines()} disabled={computing}
            className="flex items-center gap-1.5 text-[10px] bg-brand text-on-brand hover:bg-brand/90 px-3 py-1.5 rounded-lg font-bold uppercase tracking-wider transition disabled:opacity-50">
            {computing ? 'Computing…' : 'Compute SSS, PhilHealth, Pag-IBIG & tax'}
          </button>
          </div>
          <p className="text-xs text-fg/65">
            Gross <span className="font-black text-fg tabular-nums">{peso(totals.gross)}</span>
            <span className="mx-2 text-fg/65">·</span>
            Take-home <span className="font-black text-fg tabular-nums">{peso(totals.net)}</span>
          </p>
        </div>

        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onClose} disabled={saving}
            className="text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-4 py-2 rounded-lg font-bold uppercase tracking-wider transition disabled:opacity-40">Cancel</button>
          <button onClick={submit} disabled={saving}
            className="text-[10px] bg-brand hover:bg-brand/90 text-on-brand px-4 py-2 rounded-lg font-bold uppercase tracking-wider transition disabled:opacity-40">
            {saving ? 'Saving…' : 'Save draft'}
          </button>
        </div>
      </div>
    </div>
  );
}

// One person's payslip, on the shop's own letterhead. Built from the run's own
// stored line, not from the staff record as it stands today - the slip has to
// say what was actually withheld, under the number it was withheld against.
function printPayslip(run, line, settings) {
  const deductions = [
    ['SSS', line.sss, line.sssNumber],
    ['PhilHealth', line.philhealth, line.philhealthNumber],
    ['Pag-IBIG', line.pagibig, line.pagibigNumber],
    ['Withholding tax', line.withholdingTax, line.tin],
    ['Other deductions', line.otherDeductions, ''],
  ].filter(([, amt]) => Number(amt) > 0);

  printBillingDoc(buildBillingDocHTML({
    docTitle: 'PAYSLIP',
    dateLabel: 'Pay date',
    dateStr: shortDate(run.payDate),
    settings,
    metaFields: [
      { label: 'Employee', value: line.employeeName },
      { label: 'Employee No.', value: line.employeeId || '' },
      { label: 'Pay Period', value: `${shortDate(run.periodStart)} - ${shortDate(run.periodEnd)}` },
      ...(line.tin ? [{ label: 'TIN', value: line.tin }] : []),
      ...(line.sssNumber ? [{ label: 'SSS No.', value: line.sssNumber }] : []),
      ...(line.philhealthNumber ? [{ label: 'PhilHealth No.', value: line.philhealthNumber }] : []),
      ...(line.pagibigNumber ? [{ label: 'Pag-IBIG MID', value: line.pagibigNumber }] : []),
      { label: 'Payroll Ref.', value: run.reference },
    ],
    itemColumns: [
      { label: 'Description', key: 'desc' },
      { label: 'Reference', key: 'ref' },
      { label: 'Amount', key: 'amount', align: 'right', money: true },
    ],
    items: line.earnings?.length ? [
      ...line.earnings.map(e => ({ desc: e.label, ref: e.taxable ? 'Taxable' : 'Non-taxable', amount: e.amount })),
      ...(Number(line.absenceDeduction) > 0 ? [{ desc: 'Less: Absences / late', ref: '', amount: -Number(line.absenceDeduction) }] : []),
      ...deductions.map(([label, amt, ref]) => ({ desc: `Less: ${label}`, ref: ref || '', amount: amt })),
    ] : [
      ...(Number(line.allowances) > 0
        ? [{ desc: 'Basic pay', ref: '', amount: line.basicPay ?? (Number(line.grossPay) - Number(line.allowances)) },
           { desc: 'Extra pay (allowances, bonus)', ref: '', amount: line.allowances }]
        : [{ desc: 'Gross pay', ref: '', amount: line.grossPay }]),
      ...deductions.map(([label, amt, ref]) => ({ desc: `Less: ${label}`, ref: ref || '', amount: amt })),
    ],
    totals: [
      { label: 'Gross pay', value: line.grossPay },
      ...(line.earnings?.length ? [{ label: 'Taxable income', value: line.taxableIncome }] : []),
      { label: 'Total deductions', value: Number(line.grossPay || 0) - Number(line.netPay || 0) },
      { label: 'NET PAY', value: line.netPay, grand: true },
    ],
    termsTitle: 'Please note',
    terms: [
      'The deductions above are withheld from your pay and remitted to the agency shown against each one.',
      ...(Number(line.sssER) + Number(line.philhealthER) + Number(line.pagibigER) > 0
        ? [`Your employer also paid, on top of your pay: SSS ${peso(line.sssER)}, PhilHealth ${peso(line.philhealthER)}, Pag-IBIG ${peso(line.pagibigER)}.`] : []),
      'Keep this payslip - it is your record of what was withheld under your own account numbers.',
      'If anything here does not agree with your records, raise it with the office before the next pay date.',
    ],
    signatures: ['PREPARED BY: Signature over Printed Name / Date', 'RECEIVED BY: Signature over Printed Name / Date'],
    copies: ['EMPLOYEE COPY'],
  }));
}

// What each agency is owed for a period, broken down by member. The agencies do
// not accept a lump sum: every one of them wants the amount against the
// individual's own account number, which is why the numbers are on the run.
function RemittanceModal({ apiFetch, onClose }) {
  const monthStart = () => monthStartStr();
  const [agency, setAgency] = useState('sss');
  const [range, setRange] = useState({ start: monthStart(), end: todayStr() });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      setLoading(true);
      try {
        const d = await (await apiFetch(`/api/payroll-runs/remittance?agency=${agency}&start=${range.start}&end=${range.end}`)).json();
        if (live) setData(d.success ? d : null);
      } catch { if (live) setData(null); }
      finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [apiFetch, agency, range.start, range.end]);

  return (
    <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={onClose}>
      <div className="bg-sidebar-bg border border-white/10 rounded-2xl shadow-2xl w-full max-w-3xl my-8" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-white/10">
          <div>
            <h2 className="font-black text-fg text-lg">Remittance</h2>
            <p className="text-xs text-fg/70">What to file, and under whose number.</p>
          </div>
          <button onClick={onClose} className="text-fg/70 hover:text-fg transition"><X size={18} /></button>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 py-3 border-b border-white/10">
          {[['sss', 'SSS'], ['philhealth', 'PhilHealth'], ['pagibig', 'Pag-IBIG'], ['tax', 'Withholding tax']].map(([key, label]) => (
            <button key={key} onClick={() => setAgency(key)}
              className={`text-[10px] px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition ${agency === key ? 'bg-brand text-on-brand' : 'border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5'}`}>
              {label}
            </button>
          ))}
          <div className="flex items-center gap-2 ml-auto">
            <input type="date" value={range.start} onChange={e => setRange(r => ({ ...r, start: e.target.value }))} className={numCls + ' w-36 text-left'} />
            <span className="text-fg/65 text-xs">to</span>
            <input type="date" value={range.end} onChange={e => setRange(r => ({ ...r, end: e.target.value }))} className={numCls + ' w-36 text-left'} />
          </div>
        </div>

        <div className="p-5 max-h-[60vh] overflow-y-auto">
          {loading || !data ? (
            <p className="text-fg/65 text-sm font-bold py-6 text-center">{loading ? 'Adding it up…' : 'Nothing to remit for this period.'}</p>
          ) : data.rows.length === 0 ? (
            <p className="text-fg/65 text-sm font-bold py-6 text-center">No approved runs in this period.</p>
          ) : (
            <>
              {data.missingNumbers.length > 0 && (
                <p className="mb-3 text-[11px] font-bold text-warning bg-amber-400/10 border border-amber-400/20 rounded-lg px-3 py-2">
                  No account number on file for: {data.missingNumbers.join(', ')}. Add it under their staff record before filing.
                </p>
              )}
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[10px] font-black uppercase tracking-widest text-fg/70 border-b border-white/10">
                    <th className="text-left py-2">Employee</th>
                    <th className="text-left py-2">{data.agency.label} no.</th>
                    <th className="text-right py-2">Gross pay</th>
                    <th className="text-right py-2">To remit</th>
                  </tr>
                </thead>
                <tbody>
                  <PagedRows items={data.rows} label="rows" render={r => (
                    <tr key={`${r.employeeName}-${r.idNumber}`} className="border-b border-white/5">
                      <td className="py-2 font-bold text-fg">{r.employeeName}</td>
                      <td className={`py-2 font-mono ${r.idNumber ? 'text-fg/70' : 'text-warning'}`}>{r.idNumber || 'not on file'}</td>
                      <td className="py-2 text-right tabular-nums text-fg/75">{peso(r.grossPay)}</td>
                      <td className="py-2 text-right tabular-nums font-black text-fg">{peso(r.amount)}</td>
                    </tr>
                  )} />
                </tbody>
                <tfoot>
                  <tr className="border-t border-white/10 text-fg font-black">
                    <td className="py-2" colSpan={3}>Total to remit ({data.agency.accountName})</td>
                    <td className="py-2 text-right tabular-nums">{peso(data.total)}</td>
                  </tr>
                </tfoot>
              </table>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RunDetail({ run, apiFetch, systemSettings = {}, onBack }) {
  const [fresh, setFresh] = useState(run);
  useEffect(() => {
    (async () => {
      try {
        const d = await (await apiFetch(`/api/payroll-runs/${run._id}`)).json();
        if (d.success) setFresh(d.run);
      } catch { /* the list row is already good enough to render */ }
    })();
  }, [apiFetch, run._id]);

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-xs text-fg/75 hover:text-fg transition">
        <ChevronLeft size={14} /> All runs
      </button>
      <div>
        <h1 className="flex items-center gap-2 font-black text-fg text-lg">
          <FileText size={17} /> {fresh.reference}
        </h1>
        <p className="text-xs text-fg/75">
          {shortDate(fresh.periodStart)} - {shortDate(fresh.periodEnd)} · paid {shortDate(fresh.payDate)} · {fresh.status}
        </p>
      </div>

      <div className="bg-sidebar-bg border border-white/10 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[760px]">
            <thead>
              <tr className="text-[10px] font-black uppercase tracking-widest text-fg/70 border-b border-white/10">
                <th className="text-left px-3 py-2.5">Employee</th>
                <th className="text-right px-3 py-2.5">Gross</th>
                <th className="text-right px-3 py-2.5">SSS</th>
                <th className="text-right px-3 py-2.5">PhilHealth</th>
                <th className="text-right px-3 py-2.5">Pag-IBIG</th>
                <th className="text-right px-3 py-2.5">Tax</th>
                <th className="text-right px-3 py-2.5">Other</th>
                <th className="text-right px-3 py-2.5">Take-home</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {(fresh.lines || []).map((l, i) => (
                <tr key={i} className="border-b border-white/5">
                  <td className="px-3 py-2.5 font-bold text-fg">
                    {l.employeeName}
                    {l.employeeId && <span className="block text-[10px] text-fg/70">{l.employeeId}</span>}
                    {/* The numbers each deduction is remitted under, as they
                        stood when this run was made. */}
                    {(l.sssNumber || l.philhealthNumber || l.pagibigNumber || l.tin) && (
                      <span className="block text-[10px] text-fg/65 leading-snug">
                        {[l.sssNumber && `SSS ${l.sssNumber}`, l.philhealthNumber && `PH ${l.philhealthNumber}`,
                          l.pagibigNumber && `HDMF ${l.pagibigNumber}`, l.tin && `TIN ${l.tin}`]
                          .filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-fg">{peso(l.grossPay)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-fg/75">{peso(l.sss)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-fg/75">{peso(l.philhealth)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-fg/75">{peso(l.pagibig)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-fg/75">{peso(l.withholdingTax)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-fg/75">{peso(l.otherDeductions)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums font-black text-fg">{peso(l.netPay)}</td>
                  <td className="px-3 py-2.5 text-right">
                    <button onClick={() => printPayslip(fresh, l, systemSettings)} title="Print this payslip"
                      className="p-1.5 rounded-lg text-fg/65 hover:bg-white/10 hover:text-fg transition"><Printer size={13} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-white/10 text-fg font-black">
                <td className="px-3 py-2.5">Total</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{peso(fresh.totals?.gross)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-fg/65">{peso(fresh.totals?.sss)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-fg/65">{peso(fresh.totals?.philhealth)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-fg/65">{peso(fresh.totals?.pagibig)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-fg/65">{peso(fresh.totals?.withholdingTax)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-fg/65">{peso(fresh.totals?.otherDeductions)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{peso(fresh.totals?.net)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}

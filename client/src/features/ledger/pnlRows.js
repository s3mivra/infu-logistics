// The monthly P&L laid out as a statement: accounts down the side, months
// across with the full period last, and the subtotal lines in between -
// Net Revenue, Gross Profit, Total Expenses, Operating Income, Net Income.
// Discounts and returns read as negatives under revenue. Used by the screen
// and the PDF so both show the same lines.
//
// Each row: { kind: 'header' | 'account' | 'subtotal' | 'total' | 'gap', label, values: { [month]: n }, total }
export function pnlStatementRows(m) {
  const t = m.monthTotals || {}, g = m.grandTotals || {};
  const acc = (sec, sign = 1) => (m.accounts || []).filter((a) => a.section === sec).map((a) => ({
    kind: 'account', label: `${a.code} · ${a.name}`,
    values: Object.fromEntries(m.months.map((mm) => [mm, a.byMonth[mm] ? sign * a.byMonth[mm] : 0])), total: sign * a.total,
  }));
  const line = (kind, label, key, total) => ({ kind, label, values: Object.fromEntries(m.months.map((mm) => [mm, Number(t[key]?.[mm]) || 0])), total: Number(total ?? g[key]) || 0 });
  const derived = (kind, label, fn) => ({ kind, label, values: Object.fromEntries(m.months.map((mm) => [mm, fn(mm)])), total: fn(null) });
  const v = (key, mm) => (mm === null ? Number(g[key]) || 0 : Number(t[key]?.[mm]) || 0);
  const rows = [];
  const push = (...r) => rows.push(...r);

  push({ kind: 'header', label: 'Revenue' }, ...acc('revenue'), ...acc('contra', -1));
  push(line('subtotal', 'Total Net Revenue', 'netRevenue'), { kind: 'gap' });
  push({ kind: 'header', label: 'Cost of Sales' }, ...acc('cogs'));
  push(line('subtotal', 'Gross Profit', 'grossProfit'), { kind: 'gap' });
  push({ kind: 'header', label: 'Expenses' }, ...acc('opex'));
  push(line('subtotal', 'Total Expenses', 'opex'));
  push(derived('subtotal', 'Operating Income', (mm) => +(v('grossProfit', mm) - v('opex', mm)).toFixed(2)), { kind: 'gap' });
  const other = [...acc('otherincome'), ...acc('otherexpense', -1)];
  if (other.length) {
    push({ kind: 'header', label: 'Other Income / (Expenses)' }, ...other);
    push(derived('subtotal', 'Total Other Income / (Expenses)', (mm) => +(v('otherincome', mm) - v('otherexpense', mm)).toFixed(2)), { kind: 'gap' });
  }
  push(line('total', 'Net Income', 'netIncome'));
  return rows;
}

// 1,234.50 / (1,234.50) / '-' - the way a statement reads.
export const statementNumber = (n) => {
  const x = Math.round((Number(n) || 0) * 100) / 100;
  if (!x) return '-';
  const s = Math.abs(x).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return x < 0 ? `(${s})` : s;
};

// "2026-01" -> "JAN"; with the year when the range spans more than one.
export const monthLabel = (ym, months = []) => {
  const [y, mo] = String(ym).split('-').map(Number);
  const name = new Date(Date.UTC(y || 2000, (mo || 1) - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase();
  const years = new Set(months.map((x) => String(x).slice(0, 4)));
  return years.size > 1 ? `${name} ${String(y).slice(2)}` : name;
};

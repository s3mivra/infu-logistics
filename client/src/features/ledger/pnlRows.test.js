import { describe, it, expect } from 'vitest';
import { pnlStatementRows, statementNumber, monthLabel } from './pnlRows';

const m = {
  months: ['2026-01', '2026-02'],
  accounts: [
    { code: '410000', name: 'Sales', section: 'revenue', byMonth: { '2026-01': 1000, '2026-02': 1200 }, total: 2200 },
    { code: '430000', name: 'Discounts', section: 'contra', byMonth: { '2026-01': 50 }, total: 50 },
    { code: '510000', name: 'COGS', section: 'cogs', byMonth: { '2026-01': 400, '2026-02': 500 }, total: 900 },
    { code: '610000', name: 'Rent', section: 'opex', byMonth: { '2026-01': 100, '2026-02': 100 }, total: 200 },
  ],
  monthTotals: { netRevenue: { '2026-01': 950, '2026-02': 1200 }, grossProfit: { '2026-01': 550, '2026-02': 700 }, opex: { '2026-01': 100, '2026-02': 100 }, otherincome: {}, otherexpense: {}, netIncome: { '2026-01': 450, '2026-02': 600 } },
  grandTotals: { netRevenue: 2150, grossProfit: 1250, opex: 200, otherincome: 0, otherexpense: 0, netIncome: 1050 },
};

describe('the monthly P&L as a statement', () => {
  it('runs revenue, discounts as negatives, subtotals, then net income', () => {
    const rows = pnlStatementRows(m).filter((r) => r.kind !== 'gap');
    expect(rows.map((r) => r.label)).toEqual(['Revenue', '410000 · Sales', '430000 · Discounts', 'Total Net Revenue', 'Cost of Sales', '510000 · COGS', 'Gross Profit',
      'Expenses', '610000 · Rent', 'Total Expenses', 'Operating Income', 'Net Income']);
    expect(rows.find((r) => r.label.includes('Discounts')).values['2026-01']).toBe(-50);
    expect(rows.find((r) => r.label === 'Operating Income')).toMatchObject({ values: { '2026-01': 450, '2026-02': 600 }, total: 1050 });
    expect(rows.at(-1)).toMatchObject({ kind: 'total', total: 1050 });
  });
  it('writes numbers the way a statement does', () => {
    expect(statementNumber(-21)).toBe('(21.00)');
    expect(statementNumber(0)).toBe('-');
    expect(monthLabel('2026-01', ['2026-01'])).toBe('JAN');
    expect(monthLabel('2026-01', ['2025-12', '2026-01'])).toBe('JAN 26');
  });
});

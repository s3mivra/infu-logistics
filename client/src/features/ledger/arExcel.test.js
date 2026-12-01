import { it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { unpaidSheets, voidedSheets, arWorkbook } from './arExcel.js';

const now = Date.parse('2026-12-01T04:00:00Z');
const orders = [
  { orderNumber: 'AR-1', billingNumber: 'BIL-1', customerName: 'Altezza', account: { _id: 'a', name: 'New Cafe', clientCode: 'C-1' }, paymentMethod: 'Credit', createdAt: '2026-11-26T04:00:00Z', total: 900.1, paid: 400, refundedAmount: 100, balance: 400.1, source: 'Till / portal', items: [{ quantity: 2, name: 'Milk' }, { quantity: 1, name: 'Syrup' }] },
  { orderNumber: '2026-09-2227', customerName: '=1+1', account: null, paymentMethod: 'On Account', createdAt: '2026-09-20T04:00:00Z', total: 510.2, balance: 510.2, items: [] },
];
// Out to a real file and back in.
const back = (sheets) => { const wb = XLSX.read(XLSX.write(arWorkbook(XLSX, sheets), { type: 'array', bookType: 'xlsx' }), { type: 'array', cellNF: true }); return [wb, (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' })]; };

it('unpaid: one row a sale, amounts as numbers that add up, and a sheet by client', () => {
  const [wb, rows] = back(unpaidSheets({ orders }, 2, '2026-12-01', now));
  expect(wb.SheetNames).toEqual(['Unpaid', 'By client']);
  const r = rows('Unpaid');
  expect(r[1][0]).toBe('All 2 unpaid sales');
  const row = (i) => Object.fromEntries(r[3].map((h, c) => [h, r[i][c]]));
  expect(row(4)).toMatchObject({ Order: 'AR-1', 'Billing no.': 'BIL-1', 'Client account': 'New Cafe', 'Client code': 'C-1', 'Name on the sale': 'Altezza', Date: '2026-11-26', Days: 5, Invoiced: 900.1, Collected: 400, Refunded: 100, Owed: 400.1, Items: '2 x Milk, 1 x Syrup' });
  // Text stays text: an order number is not a date, a name is not a formula.
  expect(row(5)).toMatchObject({ Order: '2026-09-2227', 'Client account': '', 'Name on the sale': '=1+1', Owed: 510.2, Refunded: 0 });
  expect(wb.Sheets.Unpaid.F6.f).toBeUndefined();
  expect(row(6)).toMatchObject({ Order: 'Total', Invoiced: 1410.3, Collected: 400, Refunded: 100, Owed: 910.3 });
  expect(wb.Sheets.Unpaid.P5.z).toBe('#,##0.00');
  expect(rows('By client').slice(1)).toEqual([['=1+1 (not linked)', 0, 0, 510.2, 0, 510.2], ['New Cafe', 400.1, 0, 0, 0, 400.1], ['Total', 400.1, 0, 510.2, 0, 910.3]]);
});
it('a filtered list says so and totals only itself', () => {
  const r = back(unpaidSheets({ orders: [orders[0]], filters: ['search "al"', 'payment type Credit'] }, 2, '2026-12-01', now))[1]('Unpaid');
  expect(r[1][0]).toBe('Only search "al", payment type Credit (1 of 2 unpaid sales)');
  expect(r[r.length - 1][15]).toBe(400.1);
});
it('voided', () => {
  const r = back(voidedSheets([{ orderNumber: 'VD-1', customerName: 'A', account: null, opening: true, paymentMethod: 'Credit', createdAt: '2026-11-26T04:00:00Z', voidedAt: '2026-11-30T04:00:00Z', voidedBy: 'Boss', reason: 'DUP', total: 9.5 }], 3, 'a', '2026-12-01'))[1]('Voided');
  expect(r[1][0]).toBe('Only search "a". The newest 1 of 3.');
  expect(r[4]).toEqual(['VD-1', '', '', '', '', 'A', 'Credit', 'Yes', '2026-11-26', '2026-11-30', 'Boss', 'DUP', 9.5]);
  expect(r[5][12]).toBe(9.5);
});

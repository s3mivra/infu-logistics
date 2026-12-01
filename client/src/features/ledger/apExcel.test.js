import { it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { apSheets } from './apExcel.js';
import { arWorkbook } from './arExcel.js';

const data = { outstandingBalance: 70.3, bySupplier: [{ supplier: 'Dairy Co', entries: 2, incurred: 100.1, paid: 20, balance: 80.1 }, { supplier: 'Sugar', entries: 1, incurred: 0, paid: 9.8, balance: -9.8 }],
  recent: [{ date: '2026-11-30T17:00:00Z', reference: 'PO-1', supplierName: 'Dairy Co', description: '=x', credit: 100.1, debit: 0 }, { date: '2026-11-02T04:00:00Z', reference: 'P-2', supplierName: 'Sugar', description: 'paid', credit: 0, debit: 9.8 }] };
const back = (o) => { const wb = XLSX.read(XLSX.write(arWorkbook(XLSX, apSheets(data, o, '2026-12-01')), { type: 'array', bookType: 'xlsx' }), { type: 'array', cellNF: true }); return [wb, (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' })]; };

it('everything, with totals, as numbers', () => {
  const [wb, rows] = back({});
  expect(rows('By supplier').slice(2)).toEqual([['Owed in the books, all suppliers', 70.3, '', '', ''], ['', '', '', '', ''], ['Supplier', 'Entries', 'Purchased', 'Paid', 'Balance'], ['Dairy Co', 2, 100.1, 20, 80.1], ['Sugar', 1, 0, 9.8, -9.8], ['Total', 3, 100.1, 29.8, 70.3]]);
  expect(rows('Entries').slice(4)).toEqual([['2026-12-01', 'PO-1', 'Dairy Co', '=x', 100.1, 0], ['2026-11-02', 'P-2', 'Sugar', 'paid', 0, 9.8], ['Total', '', '', '', 100.1, 9.8]]);
  expect([wb.Sheets.Entries.D5.f, wb.Sheets.Entries.E5.z]).toEqual([undefined, '#,##0.00']);
});
it('follows the search and "still owed", and says so', () => {
  const rows = back({ q: 'dairy', unpaidOnly: true })[1];
  expect(rows('By supplier')[1][0]).toBe('Only search "dairy", suppliers still owed');
  expect(rows('By supplier').at(-1)).toEqual(['Total', 2, 100.1, 20, 80.1]);
  expect(rows('Entries')).toHaveLength(6);
});

import { it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { arWorkbook } from '../ledger/arExcel.js';
import { promisedShown, promisedSheets } from './promised.js';

const o = (orderNumber, state, qty, customerName = 'Kape') => ({ orderNumber, billingNumber: '', customerName, state, qty });
const items = [{ itemName: 'Matcha', itemCode: 'M1', orders: [o('A', 'unpaid', 1.1), o('B', 'sent unpaid', 2.2), o('C', 'paid', 4)] }, { itemName: 'Milk', itemCode: 'K1', orders: [o('D', 'paid', 1, 'Farmero')] }];
const see = (f) => promisedShown(items, f).map((i) => [i.itemName, i.orders.map((x) => x.orderNumber).join(''), i.shown]);
it('unpaid first, all, or one kind', () => {
  expect(see({})).toEqual([['Matcha', 'AB', 3.3]]);
  expect(see({ show: 'all' })).toEqual([['Matcha', 'ABC', 7.3], ['Milk', 'D', 1]]);
  expect(see({ show: 'sent unpaid' })).toEqual([['Matcha', 'B', 2.2]]);
});
it('search by item, code, order or customer', () => {
  expect(see({ show: 'all', q: 'k1' })).toEqual([['Milk', 'D', 1]]);
  expect(see({ show: 'all', q: 'farm' })).toEqual([['Milk', 'D', 1]]);
  expect(see({ q: 'milk' })).toEqual([]);
});
it('Excel: by item, item and order, and each order once - only what is on screen', () => {
  const one = { _id: '1', orderNumber: '2026-11-1', billingNumber: 'BIL-1', customerName: '=Kape', byClient: true, state: 'unpaid', status: 'Pending', createdAt: '2026-11-30T17:00:00Z', freesAt: '2026-12-01T17:00:00Z', paymentMethod: 'Cash', total: 500.5 };
  const two = { _id: '2', orderNumber: 'ORD-2', billingNumber: '', customerName: 'Farmero', state: 'sent unpaid', status: 'Preparing', createdAt: '2026-11-20T04:00:00Z', freesAt: null, paymentMethod: 'Credit', total: 90 };
  const data = [{ itemName: 'Matcha', itemCode: 'M1', stock: 10, held: 1, promised: 7.5, left: 1, orders: [{ ...one, qty: 2.5 }, { ...two, qty: 3 }, { ...two, _id: '3', orderNumber: 'PAID', state: 'paid', qty: 2 }] }, { itemName: 'Milk', itemCode: '', stock: 4, held: 0, promised: 1, left: 3, orders: [{ ...one, qty: 1 }] }];
  const f = { q: '', show: 'unpaid' };
  const wb = XLSX.read(XLSX.write(arWorkbook(XLSX, promisedSheets(promisedShown(data, f), f, '2026-12-01', Date.parse('2026-12-01T04:00:00Z'))), { type: 'array', bookType: 'xlsx' }), { type: 'array', cellNF: true });
  const rows = (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' }).slice(4);
  expect(wb.Sheets['By item'].A2.v).toBe('Only all unpaid orders');
  expect(rows('By item')).toEqual([['Matcha', 'M1', 10, 1, 7.5, 1, 5.5, 2.5, 3, 0, 2], ['Milk', '', 4, 0, 1, 3, 1, 1, 0, 0, 1]]);
  expect(rows('Item and order')).toHaveLength(3);
  expect(rows('Item and order')[0]).toEqual(['Matcha', 'M1', 2.5, '2026-11-1', 'BIL-1', '=Kape', 'Yes', 'Not paid yet', 'Pending', '2026-12-01', 0, '2026-12-02', 'Cash']);
  expect(rows('Orders').map((r) => [r[0], r[7], r[10], r[11]])).toEqual([['ORD-2', 11, 90, '3 x Matcha'], ['2026-11-1', 0, 500.5, '2.5 x Matcha, 1 x Milk']]);
  expect([wb.Sheets.Orders.C6.f, wb.Sheets.Orders.K5.z]).toEqual([undefined, '#,##0.00']);
  expect(promisedSheets([], { q: ' mat ', show: 'all' }, 'x')[0][1][1][0]).toBe('Only all open orders, paid too, search "mat"');
});

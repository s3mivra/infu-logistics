import { it, expect } from 'vitest';
import { promisedShown } from './promised.js';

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

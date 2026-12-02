import { it, expect } from 'vitest';
import { maxOf, clampCart, applyLimits, orderable } from './clientStock.js';

const P = [{ _id: 'a', stockAvailable: true, maxOrder: 4 }, { _id: 'b', stockAvailable: false, maxOrder: 0 }, { _id: 'c', stockAvailable: true, maxOrder: null }];
const line = (productId, quantity) => ({ productId, name: productId.toUpperCase(), quantity });
it('max', () => expect([...P, { isAvailable: false, maxOrder: 9 }, undefined, { maxOrder: -2 }].map(maxOf)).toEqual([4, 0, Infinity, 0, 0, 0]));
it('5 of 4 becomes 4; out of stock stays at 0; gone leaves the cart; the rest is untouched', () => {
  const r = clampCart([line('a', 5), line('b', 1), line('c', 999), line('gone', 1)], P);
  expect(r.cart.map((i) => [i.productId, i.quantity])).toEqual([['a', 4], ['b', 0], ['c', 999]]);
  expect(r.notes).toEqual([
    'Only 4 of A available - your cart now has 4',
    'B is out of stock right now - it stays in your cart at 0 and will not be ordered',
    'GONE is no longer sold and was taken out of your cart',
  ]);
  expect(clampCart(r.cart, P).cart).toBe(r.cart); // no second note for the line already at 0
  expect(orderable(r.cart).map((i) => i.productId)).toEqual(['a', 'c']);
});
it('changes nothing when it fits, or before the products are loaded', () => {
  const cart = [line('a', 4)];
  expect(clampCart(cart, P).cart).toBe(cart);
  const any = [line('b', 5)];
  expect(clampCart(any, [])).toEqual({ cart: any, notes: [] });
});
it('takes the limits a refusal came back with', () => {
  const p = applyLimits(P, [{ productId: 'a', max: 1 }, { productId: 'c', max: 0 }]);
  expect(p.map(maxOf)).toEqual([1, 0, 0]);
});

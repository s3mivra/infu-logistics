import { it, expect } from 'vitest';
import { maxOf, clampCart, applyLimits } from './clientStock.js';

const P = [{ _id: 'a', stockAvailable: true, maxOrder: 4 }, { _id: 'b', stockAvailable: false, maxOrder: 0 }, { _id: 'c', stockAvailable: true, maxOrder: null }];
const line = (productId, quantity) => ({ productId, name: productId.toUpperCase(), quantity });
it('max', () => expect([...P, { isAvailable: false, maxOrder: 9 }, undefined, { maxOrder: -2 }].map(maxOf)).toEqual([4, 0, Infinity, 0, 0, 0]));
it('5 of 4 becomes 4; out of stock and gone leave the cart; the rest is untouched', () => {
  const r = clampCart([line('a', 5), line('b', 1), line('c', 999), line('gone', 1)], P);
  expect(r.cart.map((i) => [i.productId, i.quantity])).toEqual([['a', 4], ['c', 999]]);
  expect(r.notes).toEqual(['Only 4 of A left', 'B is out of stock and was taken out of your cart', 'GONE is out of stock and was taken out of your cart']);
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

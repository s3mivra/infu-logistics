import { describe, it, expect } from 'vitest';
import { afterRefund } from './afterRefund.js';

const order = (o = {}) => ({
  status: 'Completed', total: 1000, subtotal: 1000, discount: 0, refundedAmount: 400, amountTendered: 1000, changeDue: 0,
  items: [{ name: 'A', price: 100, quantity: 6 }, { name: 'B', price: 400, quantity: 1, refundedQty: 1 }],
  refundHistory: [{ at: '2026-11-30T04:27:00Z', amount: 400, reason: 'wrong order', items: [{ qty: 1, name: 'B' }] }], ...o,
});
const ties = (o) => expect(Math.round((o.subtotal - o.discount + (o.deliveryFee || 0)) * 100) / 100).toBe(o.total);

describe('afterRefund', () => {
  it('drops what came back, lowers the total and keeps the history', () => {
    const r = afterRefund(order());
    expect(r.items.map((i) => i.name)).toEqual(['A']);
    expect(r).toMatchObject({ subtotal: 600, total: 600, discount: 0, originalTotal: 1000, amountTendered: 0 });
    expect(r.refundNotes[0]).toMatch(/1 x B returned, less 400\.00/);
    ties(r);
  });
  it('keeps the rest of a line that came back in part', () => {
    const r = afterRefund(order({ refundedAmount: 200, items: [{ name: 'A', price: 100, quantity: 10, refundedQty: 2 }] }));
    expect(r.items[0].quantity).toBe(8);
    expect(r.total).toBe(800);
  });
  it('ties with a discount, a delivery fee and VAT', () => {
    // 1000 less 100, plus 50 = 950; 40% returned = 380.
    const r = afterRefund(order({ total: 950, discount: 100, deliveryFee: 50, vatAmount: 101.79, refundedAmount: 380 }));
    expect(r).toMatchObject({ subtotal: 600, deliveryFee: 30, discount: 60, total: 570, vatAmount: 61.07 });
    ties(r);
  });
  it('leaves an untouched or fully refunded order as it is, and never edits the original', () => {
    const whole = order({ status: 'Refunded' });
    expect(afterRefund(whole)).toBe(whole);
    const plain = order({ refundedAmount: 0, items: [{ name: 'A', price: 1, quantity: 1 }] });
    expect(afterRefund(plain)).toBe(plain);
    const o = order(); const before = JSON.stringify(o); afterRefund(o);
    expect(JSON.stringify(o)).toBe(before);
  });
});

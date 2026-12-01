import { it, expect } from 'vitest';
import { sendsWhole, sendPayload } from './payPartial.js';

const order = (o = {}) => ({ status: 'Pending', items: [{ quantity: 2 }, { quantity: 3 }], ...o });
const amount = (total, ...tenders) => sendPayload({ total, mode: 'amount', tenders });
it('whole order only: nothing delivered, every unit, nothing paid ahead', () => {
  expect([sendsWhole(order()), sendsWhole(order(), { 0: 2, 1: 3 }), sendsWhole(order(), { 1: 2 }), sendsWhole(order({ status: 'Partially Fulfilled' })), sendsWhole(order({ items: [{ quantity: 2, fulfilledQty: 1 }] })), sendsWhole(order({ amountPaid: 5 })), sendsWhole(order({ reservationDeposits: [{}] })), sendsWhole(order({ isComplimentary: true })), sendsWhole(null)])
    .toEqual([true, true, false, false, false, false, false, false, false]);
});
it('what is not paid is Credit, and the parts always add up to the order', () => {
  expect(amount(156000, { method: 'Cash', amount: '100000' })).toEqual({ credit: 56000, extra: { paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 100000 }, { method: 'Credit', amount: 56000 }] } });
  expect(amount(100, { method: 'Cash', amount: 33.33 }, { method: 'GCash', amount: 33.33 }).extra.payments).toEqual([{ method: 'Cash', amount: 33.33 }, { method: 'GCash', amount: 33.33 }, { method: 'Credit', amount: 33.34 }]);
  expect(amount(100, { method: 'Cash', amount: 60 }, { method: 'Credit', amount: 10 }).extra.payments).toEqual([{ method: 'Cash', amount: 60 }, { method: 'Credit', amount: 40 }]);
  expect(amount(100, { method: 'Cash', amount: 40 }, { method: 'Cash', amount: 20 }).extra.payments[0]).toEqual({ method: 'Cash', amount: 60 });
});
it('one way only is not a split; nothing paid is all Credit; too much is refused', () => {
  expect(amount(100, { method: 'Cash', amount: 100 })).toEqual({ credit: 0, extra: { paymentMethod: 'Cash' } });
  expect(amount(100, { method: 'Cash', amount: '' })).toEqual({ credit: 100, extra: { paymentMethod: 'Credit' } });
  expect(amount(100, { method: 'Cash', amount: 100.01 }).error).toBeTruthy();
  expect(sendPayload({ total: 100, mode: 'partial', method: 'Credit' })).toEqual({ credit: 100, extra: { paymentMethod: 'Credit' } });
  expect(sendPayload({ total: 100, mode: 'full', method: 'Check', reference: 'C1', checkDate: '2026-12-01' }).extra).toEqual({ paymentMethod: 'Check', paymentReference: 'C1', paymentCheckDate: '2026-12-01' });
});
it('keeps check and QR numbers', () => {
  const r = amount(100, { method: 'Check', amount: 30, reference: ' C1 ' }, { method: 'Check', amount: 20, reference: 'C2' }, { method: 'QR', amount: 10, reference: 'Q9' });
  expect(r.extra.payments.map((p) => [p.method, p.amount, p.reference])).toEqual([['Check', 30, 'C1'], ['Check', 20, 'C2'], ['QR', 10, undefined], ['Credit', 40, undefined]]);
  expect(r.extra.paymentReference).toBe('Q9, C1, C2');
});

import { it, expect } from 'vitest';
import { channelsShown, groupCollections, collectionSums } from './salesLayout.js';

const CH = [{ key: 'cash', of: (r) => r.cash }, { key: 'check', of: (r) => r.check }, { key: 'credit', of: (r) => r.credit }];
it('leaves out payment columns with nothing in them, never all of them', () => {
  expect(channelsShown([{ cash: 5, check: 0, credit: 0 }, { cash: 0, credit: 2 }], null, CH).map((c) => c.key)).toEqual(['cash', 'credit']);
  expect(channelsShown([{ cash: 0 }], { check: 3 }, CH).map((c) => c.key)).toEqual(['check']);
  expect(channelsShown([], null, CH).map((c) => c.key)).toEqual(['cash']);
});

const pay = (customerName, amount, o = {}) => ({ customerName, amount, date: '2026-10-01', orderNumber: 'O', method: 'Bank Transfer', ...o });
const list = [pay('Altezza', 100), pay('Kape', 500, { date: '2026-10-02' }), pay('Altezza', 50.5, { date: '2026-10-05', method: 'Check', undeposited: true, checkNumber: '0012' }), pay('Kape', 1, { orderNumber: 'ORD-9' })];
it('groups by customer, biggest first, newest payment first, with checks on hand', () => {
  const g = groupCollections(list);
  expect(g.map((x) => [x.customer, x.count, x.amount, x.onHand, x.methods])).toEqual([['Kape', 2, 501, 0, ['Bank Transfer']], ['Altezza', 2, 150.5, 50.5, ['Bank Transfer', 'Check']]]);
  expect(g[1].payments.map((p) => p.amount)).toEqual([50.5, 100]);
  expect(collectionSums(g)).toEqual({ total: 651.5, onHand: 50.5, count: 4, methods: [['Bank Transfer', 601], ['Check', 50.5]] });
});
it('search finds a customer, an order, a check number', () => {
  expect(groupCollections(list, 'alt').map((g) => g.customer)).toEqual(['Altezza']);
  expect(groupCollections(list, 'ord-9')[0]).toMatchObject({ customer: 'Kape', count: 1, amount: 1 });
  expect(groupCollections(list, '0012')[0]).toMatchObject({ customer: 'Altezza', count: 1 });
  expect(collectionSums(groupCollections(list, 'nothing'))).toEqual({ total: 0, onHand: 0, count: 0, methods: [] });
});

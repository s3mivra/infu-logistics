import { it, expect } from 'vitest';
import { arParty, arParties, accountNote } from './arParty.js';

const acc = { _id: 'a1', name: 'New Cafe' };
it('groups by account whatever name is on the sale, and keeps unlinked rows apart', () => {
  const r = arParties([
    { customerName: 'Altezza', account: acc, balance: 10 }, { customerName: 'New Cafe', account: acc, total: 5 },
    { customerName: 'New Cafe', account: null, balance: 7 }, { customerName: ' new cafe ', account: null, balance: 1 }, { account: null, balance: 2 },
    { customerName: 'New Cafe', account: { _id: 'a2', name: 'New Cafe' }, balance: 3 },
  ]);
  expect(r.map((x) => [x.key, x.name, x.linked, x.count, x.due])).toEqual([
    ['id:a1', 'New Cafe', true, 2, 15], ['name:NEW CAFE', 'New Cafe', false, 2, 8], ['id:a2', 'New Cafe', true, 1, 3], ['name:WALK-IN', 'Walk-in', false, 1, 2]]);
});
it('notes the code, another name on the sale, or no account', () => {
  const a = { ...acc, clientCode: 'C-1' };
  expect([{ customerName: 'NEW CAFE', account: a }, { customerName: 'Altezza', account: a }, { account: acc }, { customerName: 'X', account: null }, { customerName: 'X' }].map(accountNote))
    .toEqual(['C-1', 'C-1 - sale name: Altezza', 'sale name: Walk-in', '(not linked)', '']);
});
it('an older server sends no account: by name, and nothing is called unlinked', () => {
  expect(arParty({ customerName: 'X' })).toEqual({ key: 'name:X', name: 'X', linked: true });
});

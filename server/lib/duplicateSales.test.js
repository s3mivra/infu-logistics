import { describe, it, expect } from 'vitest';
import { findDuplicateSales, nameKey, nearKey, isWalkIn } from './duplicateSales.js';

let n = 0;
const milk = [{ name: 'Milk', quantity: 2 }, { name: 'Syrup', quantity: 1 }];
const sale = (o = {}) => { n += 1; return { _id: `id${String(n).padStart(4, '0')}`, orderNumber: `ORD-2026-A${5000 + n}`, customerName: 'KYND Dining', total: 1000, items: milk, createdAt: '2026-11-10T04:00:00Z', ...o }; };
const run = (list, o) => findDuplicateSales(list, o);
const levels = (list, o) => run(list, o).groups.map((g) => g.level);
const on = (d) => `2026-11-${d}T04:00:00Z`;

describe('names', () => {
  it('ignores capitals, spaces and punctuation; a company suffix only makes it near', () => {
    expect(nameKey("  Dar's   Kitchen. ")).toBe('DAR S KITCHEN');
    expect(nearKey('KYND DINING AND VILLAS CORP')).toBe(nearKey('Kynd Dining and Villas, Inc.'));
    for (const w of ['', 'Walk-in', 'WALK IN', 'Walk-in (backdated)', 'Guest']) expect(isWalkIn(w), w).toBe(true);
    expect(isWalkIn('Walker Cafe')).toBe(false);
  });
});

describe('levels', () => {
  it('certain: same customer, items, total and day - whatever the order of the lines', () => {
    expect(levels([sale(), sale({ customerName: 'kynd  dining.', items: [...milk].reverse() })])).toEqual(['certain']);
  });
  it('certain: the same reference, even when the rest differs', () => {
    expect(levels([sale({ importRef: '2026-09-2329', createdAt: on('01') }), sale({ orderNumber: '2026-09-2329', items: [], total: 4700, customerName: 'Other' })])).toEqual(['certain']);
  });
  it('a number freed by a cancel is not the same reference', () => {
    expect(levels([sale({ orderNumber: 'ORD-2026-A0001-X', total: 5 }), sale({ orderNumber: 'ORD-2026-A0001', total: 9 })])).toEqual([]);
  });
  it('likely: same items up to 3 days apart, or within a peso - across a peso boundary too', () => {
    expect(levels([sale(), sale({ createdAt: on('13') })])).toEqual(['likely']);
    expect(levels([sale({ total: 999.5 }), sale({ total: 1000.5 })])).toEqual(['likely']);
    expect(levels([sale({ total: 999.4 }), sale({ total: 1000.5 })])).toEqual([]);
  });
  it('possible: same total up to 7 days apart, items missing or different', () => {
    expect(levels([sale(), sale({ createdAt: on('17'), items: [] })])).toEqual(['possible']);
    expect(levels([sale(), sale({ createdAt: on('18'), items: [] })])).toEqual([]);
  });
  it('a near name is only ever possible', () => {
    expect(levels([sale({ customerName: 'KYND CORP' }), sale({ customerName: 'KYND INC.' })])).toEqual(['possible']);
  });
  it('two accounts are two customers, even with one name; a name and an account are one', () => {
    expect(levels([sale({ client: 'a', customerName: 'X Y' }), sale({ client: 'b', customerName: 'X Y' })])).not.toContain('certain');
    expect(levels([sale({ client: 'a' }), sale()])).toEqual(['certain']);
  });
  it('different customers never match', () => expect(levels([sale(), sale({ customerName: 'Dats' })])).toEqual([]));
  it('walk-ins need the same items and total within minutes', () => {
    const w = { customerName: 'Walk-in' };
    expect(levels([sale(w), sale({ ...w, createdAt: '2026-11-10T04:05:00Z' })])).toEqual(['likely']);
    expect(levels([sale(w), sale({ ...w, createdAt: '2026-11-10T05:00:00Z' })])).toEqual([]);
    expect(levels([sale(w), sale()])).toEqual([]);
  });
  it('goes by the day it was completed, on the business clock', () => {
    expect(levels([sale({ createdAt: on('01'), completedAt: on('10') }), sale()])).toEqual(['certain']);
    // 1 am and 11 pm of 10 Nov in Manila are two UTC days.
    expect(levels([sale({ createdAt: '2026-11-09T17:00:00Z' }), sale({ createdAt: '2026-11-10T15:00:00Z' })])).toEqual(['certain']);
  });
});

describe('regular orders', () => {
  it('are set apart', () => {
    const r = run(['03', '06', '09', '12'].map((d) => sale({ createdAt: on(d) })));
    expect(r.groups).toEqual([]);
    expect(r.regular.length).toBeGreaterThan(0);
    expect(r.totals.likely.amount).toBe(0);
  });
  it('but two on one day of a standing order are still a duplicate', () => {
    const r = run([...['03', '06', '09'].map((d) => sale({ createdAt: on(d) })), sale({ createdAt: on('09') })]);
    expect(r.groups.map((g) => [g.level, g.extra])).toEqual([['certain', 1000]]);
  });
});

describe('groups and totals', () => {
  it('three copies are one group, two too many', () => {
    const r = run([sale(), sale(), sale()]);
    expect(r.groups).toHaveLength(1);
    expect(r.totals.certain).toMatchObject({ groups: 1, sales: 2, amount: 2000 });
  });
  it('a group is certain only if every copy is', () => {
    expect(levels([sale(), sale(), sale({ createdAt: on('12') })])).toEqual(['likely']);
  });
  it('suggests keeping the one with money collected, then the one that took stock, then the first entered', () => {
    const a = sale({ enteredAt: on('01') }); const b = sale({ enteredAt: on('02'), stockMoves: [{}] }); const c = sale({ enteredAt: on('03'), arPayments: [{}] });
    expect(run([a, b, c]).groups[0].keep).toBe(c._id);
    expect(run([a, b]).groups[0].keep).toBe(b._id);
    expect(run([a, { ...b, stockMoves: [] }]).groups[0].keep).toBe(a._id);
  });
  it('adds up what is owed on the extra copies only', () => {
    expect(run([sale({ owed: 0, arPayments: [{}] }), sale({ owed: 1000 })]).totals.certain.owed).toBe(1000);
  });
  it('a possible match to a sale already in a group does not repeat the group', () => {
    const r = run([sale(), sale(), sale({ createdAt: on('15'), items: [] })]);
    expect(r.groups.map((g) => g.level)).toEqual(['certain', 'possible', 'possible']);
    expect(r.totals.possible.sales).toBe(1);   // the one sale, once
  });
  it('a dismissed pair does not come back, but a third copy still does', () => {
    const [a, b, c] = [sale(), sale(), sale()];
    const dismissed = new Set([[a._id, b._id].sort().join('|')]);
    expect(run([a, b], { dismissed }).groups).toEqual([]);
    expect(run([a, b, c], { dismissed }).groups).toHaveLength(1);
  });
  it('leaves out sales of nothing, and copes with none', () => {
    expect(run([sale({ total: 0 }), sale({ total: 0 })]).groups).toEqual([]);
    expect(run([])).toMatchObject({ checked: 0, groups: [], regular: [] });
  });
  it('handles a busy year quickly', () => {
    const list = Array.from({ length: 8000 }, (_, i) => sale({ customerName: `C${i % 200}`, total: 100 + (i % 900), createdAt: new Date(Date.UTC(2026, 0, 1 + (i % 360))).toISOString() }));
    const t = Date.now(); run(list); expect(Date.now() - t).toBeLessThan(8000);
  });
});

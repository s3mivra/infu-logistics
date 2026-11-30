import { describe, it, expect } from 'vitest';
import { inventorySoldTable } from './inventorySoldTable.js';

const milk = { _id: 'm', itemName: 'ALASKA', srp: 70 };
const opts = { isLog: true, money: (n) => n.toFixed(2), products: [{ basePrice: 81, baseRecipe: [{ invId: 'm', qty: 377 }] }],
  itemDisplay: () => ({ packBase: 377 }), effectiveDisplay: () => ({ mult: 1000, unit: 'kg' }) };
const row = { invId: 'm', itemCode: 'P50012', itemName: 'ALASKA', qty: 3770, cost: 660, estimatedQty: 0, stockQty: 37700 };

describe('inventorySoldTable', () => {
  it('log: per pc, at the catalog price', () => {
    const t = inventorySoldTable([row], [milk], opts);
    expect(t.body[0]).toEqual(['P50012', 'ALASKA', 'pcs', '10', '100', '66.00', '81.00', '660.00', '810.00', '150.00']);
    expect(t).toMatchObject({ cost: 660, srp: 810, margin: 150, estimated: false });
  });
  it("falls back to the item's own SRP, still per pc", () => {
    expect(inventorySoldTable([row], [milk], { ...opts, products: [] }).body[0][6]).toBe('70.00');
  });
  it('cafe: per kg, at the SRP per kg', () => {
    const t = inventorySoldTable([{ ...row, qty: 500, cost: 100 }], [{ ...milk, srp: 300 }], { ...opts, isLog: false });
    expect(t.body[0].slice(2)).toEqual(['kg', '0.5', '37.7', '200.00', '300.00', '100.00', '150.00', '50.00']);
  });
  it('an item with no SRP, or deleted since, adds cost but no margin; estimates are marked', () => {
    const t = inventorySoldTable([row, { invId: 'gone', itemName: 'Deleted item', unit: 'pcs', qty: 2, cost: 40, estimatedQty: 2, stockQty: null }], [milk], opts);
    expect(t.body[1]).toEqual(['', 'Deleted item *', 'pcs', '2', '-', '20.00', '-', '40.00', '-', '-']);
    expect(t).toMatchObject({ cost: 700, srp: 810, noSrpCost: 40, margin: 150, estimated: true });
  });
});

import { describe, it, expect } from 'vitest';
import { prefillFor, supplierProducts, lineId, isBlankLine } from './poPicker.js';

const milk = { _id: 'm', itemName: 'MILK', itemCode: 'P1', unit: 'g', displayUnit: 'kg', packSize: 0.377, unitCost: 66 / 377 };
const cup = { _id: 'c', itemName: 'CUP', unit: 'pcs', unitCost: 2 };
const inventory = [milk, cup];
const units = {
  isLog: false,
  effectiveDisplay: (i) => ({ mult: i.unit === 'g' ? 1000 : 1 }),
  packInfo: (i) => ({ cost: i.unitCost * (i.packSize ? i.packSize * 1000 : 1) }),
};

describe('prefillFor', () => {
  it('is what the item costs per pack when the supplier has no price', () => {
    expect(prefillFor(milk, null, units)).toMatchObject({ unitCost: 66, packSize: 0.377, unit: 'kg' });
    expect(prefillFor(cup, null, units)).toMatchObject({ unitCost: 2, packSize: '' });
  });
  it("is the supplier's own price, for the pack we stock", () => {
    const s = { catalog: [{ invId: 'm', itemName: 'MILK', packSize: 1, unitCost: 200 }, { invId: 'm', itemName: 'MILK', packSize: 0.377, unitCost: 70 }] };
    expect(prefillFor(milk, s, units)).toMatchObject({ unitCost: 70, packSize: 0.377, fromSupplier: true });
  });
});

describe('supplierProducts', () => {
  it('lists their price list and what was bought before, once each', () => {
    const list = supplierProducts({
      catalog: [{ invId: 'm', itemName: 'MILK', unitCost: 70 }, { itemName: 'New Syrup', unitCost: 5 }],
      purchaseHistory: [{ itemName: 'Milk', itemCode: 'P1' }, { itemName: 'cup' }],
    }, inventory);
    expect(list.map((x) => x.id)).toEqual(['inv:c', 'inv:m', 'name:NEW SYRUP']);
  });
});

it('knows a line by its item, and an untouched line', () => {
  expect(lineId({ invId: 'm' })).toBe('inv:m');
  expect(lineId({ itemName: ' new syrup ' })).toBe('name:NEW SYRUP');
  expect(isBlankLine({ itemName: '', orderedQty: '', unitCost: '' })).toBe(true);
  expect(isBlankLine({ itemName: 'x' })).toBe(false);
});

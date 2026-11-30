import { describe, it, expect } from 'vitest';
import { inventorySold } from './inventorySold.js';

const inventory = [
  { _id: 'milk', itemName: 'MILK', itemCode: 'P1', unit: 'g', unitCost: 0.2, stockQty: 1000 },
  { _id: 'cup', itemName: 'CUP', itemCode: 'P2', unit: 'pcs', unitCost: 2, stockQty: 50 },
];
const products = [
  { _id: 'pm', name: 'MILK', productCode: 'P1', baseRecipe: [] },
  { _id: 'latte', name: 'LATTE', baseRecipe: [{ invId: 'milk', qty: 100 }, { invId: 'cup', qty: 1 }, { name: 'WATER', qty: 5, nonStock: true }], sizes: [{ name: 'Large', recipe: [{ invId: 'milk', qty: 200 }] }] },
];
const run = (orders, search) => inventorySold({ orders, products, inventory, unitsPerSale: () => 377, search });
const of = (r, id) => r.rows.find((x) => x.invId === id);

describe('inventorySold', () => {
  it('uses what the sale recorded, at the cost it left at', () => {
    const r = run([{ items: [{ name: 'MILK', quantity: 2 }], stockMoves: [{ invId: 'milk', qty: 754, unitCost: 0.175, lineIndex: 0 }] }]);
    expect(of(r, 'milk')).toMatchObject({ qty: 754, cost: 131.95, estimatedQty: 0, stockQty: 1000 });
  });
  it('leaves out what was refunded', () => {
    const r = run([{ items: [{ name: 'MILK', quantity: 4, refundedQty: 1 }], stockMoves: [{ invId: 'milk', qty: 400, unitCost: 1, lineIndex: 0 }] }]);
    expect(of(r, 'milk')).toMatchObject({ qty: 300, cost: 300 });
    expect(run([{ items: [{ productId: 'pm', name: 'MILK', quantity: 1, refundedQty: 1 }] }]).rows).toEqual([]);
  });
  it('works out a sale that took no stock, and says it is an estimate', () => {
    const r = run([{ items: [{ productId: 'pm', name: 'MILK', quantity: 2 }, { productId: 'latte', name: 'LATTE', quantity: 3 }, { productId: 'latte', name: 'LATTE (Large)', quantity: 1 }] }]);
    expect(of(r, 'milk')).toMatchObject({ qty: 754 + 300 + 200, estimatedQty: 1254, cost: 250.8 });
    expect(of(r, 'cup')).toMatchObject({ qty: 3, cost: 6 });
  });
  it('opens a promo into what it holds', () => {
    const r = run([{ items: [{ name: 'PROMO', isCombo: true, quantity: 2, comboItems: [{ productId: 'latte', name: 'LATTE', quantity: 3 }] }] }]);
    expect(of(r, 'cup').qty).toBe(6);
  });
  it('lists what has no stock item instead of dropping it', () => {
    expect(run([{ items: [{ name: 'Historical Sale', price: 500, quantity: 1 }] }])).toEqual({ rows: [], unmatched: [{ name: 'Historical Sale', qty: 1, amount: 500 }] });
  });
  it('keeps an item deleted since', () => {
    expect(of(run([{ items: [{ name: 'X', quantity: 1 }], stockMoves: [{ invId: 'gone', qty: 5, unitCost: 2, lineIndex: 0 }] }]), 'gone')).toMatchObject({ itemName: 'Deleted item', qty: 5, cost: 10, stockQty: null });
  });
  it('searches as the page does: a customer brings the order, a product only its lines', () => {
    const o = { customerName: 'KYND', items: [{ productId: 'pm', name: 'MILK', quantity: 1 }, { productId: 'latte', name: 'LATTE', quantity: 1 }] };
    expect(of(run([o], 'kynd'), 'milk').qty).toBe(477);
    expect(of(run([o], 'latte'), 'milk').qty).toBe(100);
    expect(run([o], 'nobody').rows).toEqual([]);
  });
});

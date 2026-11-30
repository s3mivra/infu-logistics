import { describe, it, expect } from 'vitest';
import { searchSalesDocs, searchSalesLines } from './salesSearch.js';

const docs = { count: 2, total: 300, rows: [
  { customerName: 'BULK BUYER', orderNumber: 'ORD-1', amount: 100, items: ['Milk'] },
  { customerName: 'CORNER STORE', orderNumber: 'ORD-2', amount: 200 },
] };
const line = (o) => ({ lineTotal: o.grossSales, netSales: o.grossSales - (o.discount || 0), discount: 0, ...o });
const lines = { grandTotal: 180, totals: { gross: 180, discount: 10, net: 170 }, rows: [
  line({ customerName: 'BULK BUYER', itemName: 'PROMO', grossSales: 100, discount: 10, isCombo: true }),
  line({ customerName: 'BULK BUYER', itemName: 'SYRUP', grossSales: 0, isComponent: true }),
  line({ customerName: 'CORNER STORE', itemName: 'MILK', grossSales: 80 }),
] };

describe('sales search', () => {
  it('leaves the report alone with nothing typed or not loaded', () => {
    expect(searchSalesDocs(docs, '  ')).toBe(docs);
    expect(searchSalesLines(null, 'x')).toBeNull();
  });
  it('Orders: by customer or product, totals follow', () => {
    expect(searchSalesDocs(docs, 'corner')).toMatchObject({ count: 1, total: 200 });
    expect(searchSalesDocs(docs, 'milk')).toMatchObject({ count: 1, total: 100 });
    expect(searchSalesDocs(docs, 'nobody')).toMatchObject({ count: 0, total: 0, rows: [] });
  });
  it('Detailed: totals follow, and a promo stays with its items', () => {
    const r = searchSalesLines(lines, 'bulk');
    expect(r.rows).toHaveLength(2);
    expect(r.totals).toEqual({ gross: 100, discount: 10, net: 90 });
    expect(searchSalesLines(lines, 'syrup').rows.map((x) => x.itemName)).toEqual(['PROMO', 'SYRUP']);
  });
});

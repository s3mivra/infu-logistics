// Sales paid by "Stock Transfer" are stock sent to a branch, not sales: kept
// out of the Sales Summary rows and totals, and listed apart.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let ctx, app, tok;
beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'StOwner', role: 'superadmin' });
  tok = await loginStaff(app, 'StOwner');
}, 120000);
afterAll(async () => { await ctx.stop(); });

const sale = (no, total, extra) => mongoose.model('Order').create({ orderNumber: no, businessType: 'log', status: 'Completed', total, subtotal: total, discount: 0,
  createdAt: new Date('2026-12-02T10:00:00+08:00'), completedAt: new Date('2026-12-02T10:00:00+08:00'), customerName: 'Branch A', items: [{ name: 'MILK', price: total, quantity: 1 }], ...extra });

describe('stock transfers in the sales summary', () => {
  it('leaves them out of sales and lists them apart', async () => {
    await sale('ST-1', 1000, { paymentMethod: 'Cash' });
    await sale('ST-2', 500, { paymentMethod: 'Stock Transfer' });
    await sale('ST-3', 300, { paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 100 }, { method: 'Stock Transfer', amount: 200 }] });
    const CT = mongoose.model('CrossTransfer'); const when = new Date('2026-12-02T09:00:00+08:00');
    await CT.create([
      { businessType: 'log', direction: 'outbound', shipmentRef: 'HT-ONE', reference: 'HT-ONE-L1', partnerName: 'INFU BAR', itemName: 'MILK', qtyBase: 2, unitCost: 100, status: 'Released', createdAt: when },
      { businessType: 'log', direction: 'outbound', shipmentRef: 'HT-ONE', reference: 'HT-ONE-L2', partnerName: 'INFU BAR', itemName: 'SYRUP', qtyBase: 1, unitCost: 50, status: 'Released', createdAt: when },
      { businessType: 'log', direction: 'outbound', shipmentRef: 'HT-VOID', reference: 'HT-VOID-L1', partnerName: 'INFU BAR', itemName: 'MILK', qtyBase: 9, unitCost: 100, status: 'Voided', createdAt: when },
    ]);
    const r = await request(app).get('/api/reports/sales-summary?start=2026-12-01&end=2026-12-03').set('Authorization', `Bearer ${tok}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rows.map((x) => x.orderNumber).sort()).toEqual(['ST-1', 'ST-3']);
    expect(r.body.totals.total).toBe(1100);
    expect(r.body.transfers.map((x) => [x.orderNumber, x.amount])).toEqual([['HT-ONE', 250], ['ST-2', 500], ['ST-3', 200]]);
    expect(r.body.transferTotals).toMatchObject({ total: 950, count: 3, srp: 700 });
    // Hub shipments are at cost and have no SRP; sales paid by transfer have both.
    const hub = r.body.transfers.find((x) => x.orderNumber === 'HT-ONE');
    expect(hub).toMatchObject({ srp: null, cost: 250 });
  });

  it('keeps them out of the Owner Overview sales', async () => {
    const now = new Date();
    await sale('OV-1', 400, { paymentMethod: 'Cash', createdAt: now, completedAt: now });
    await sale('OV-2', 900, { paymentMethod: 'Stock Transfer', createdAt: now, completedAt: now });
    await sale('OV-3', 300, { paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 100 }, { method: 'stock transfer', amount: 200 }], createdAt: now, completedAt: now });
    const r = await request(app).get('/api/owner/overview').set('Authorization', `Bearer ${tok}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sales.today).toBe(500);
    expect(r.body.sales.todayCount).toBe(2);
  });
});

describe('stock that left on a transfer', () => {
  it('is valued at cost from its stock card, reads Transfer Out, and is not counted as sold', async () => {
    const inv = await mongoose.model('Inventory').create({ businessType: 'log', itemName: 'MILK', stockQty: 100, unitCost: 60, unit: 'pcs' });
    const at = new Date('2026-12-05T10:00:00+08:00');
    await sale('TC-1', 800, { paymentMethod: 'Stock Transfer', createdAt: at, completedAt: at, items: [{ name: 'MILK', price: 100, quantity: 8 }] });
    await sale('TC-2', 300, { paymentMethod: 'Cash', createdAt: at, completedAt: at, items: [{ name: 'MILK', price: 100, quantity: 3 }] });
    await mongoose.model('StockCard').create([
      { inventoryId: inv._id, itemName: 'MILK', type: 'Sale', reference: 'TC-1', qtyChange: -8, balanceAfter: 92, unitCost: 60, date: at },
      { inventoryId: inv._id, itemName: 'MILK', type: 'Sale', reference: 'TC-2', qtyChange: -3, balanceAfter: 89, unitCost: 60, date: at },
    ]);
    const auth = (p) => request(app).get(p).set('Authorization', `Bearer ${tok}`);

    const r = await auth('/api/reports/sales-summary?start=2026-12-05&end=2026-12-05');
    expect(r.body.transfers.find((x) => x.orderNumber === 'TC-1')).toMatchObject({ srp: 800, cost: 480 });

    const h = await auth(`/api/inventory/history/${inv._id}`);
    const byRef = Object.fromEntries(h.body.history.map((c) => [c.reference, c.type]));
    expect(byRef).toMatchObject({ 'TC-1': 'Transfer Out', 'TC-2': 'Sale' });

    const m = await auth('/api/analytics/stock-movement?start=2026-12-05&end=2026-12-05');
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    const row = (m.body.rows || m.body.items || []).find((x) => x.itemName === 'MILK');
    expect(row).toMatchObject({ soldQty: 3, transferredQty: 8 });
  });
});

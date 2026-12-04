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
    expect(r.body.transferTotals).toEqual({ total: 950, count: 3 });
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

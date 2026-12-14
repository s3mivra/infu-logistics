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
    expect(r.body.transfers.map((x) => [x.orderNumber, x.amount]).sort((a, b) => a[0].localeCompare(b[0]))).toEqual([['HT-ONE', 250], ['ST-2', 500], ['ST-3', 200]]);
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

    // Inventory Sold: the transfer is apart, never in what was sold.
    const inv2 = await auth('/api/reports/inventory-sold?start=2026-12-05&end=2026-12-05');
    expect(inv2.status, JSON.stringify(inv2.body)).toBe(200);
    const qtyIn = (rows) => (rows || []).filter((x) => /milk/i.test(x.itemName || x.name || '')).reduce((t, x) => t + (Number(x.qty ?? x.sold ?? x.quantity) || 0), 0);
    expect(inv2.body.orders).toBe(1);
    expect(inv2.body.transfers.orders).toBe(1);
    expect(qtyIn(inv2.body.transfers.rows)).toBeGreaterThan(0);
  });
});

describe('a sale paid by Stock Transfer, in the books', () => {
  it('nets to stock moved at cost - no sales revenue, no cost of sales - and a void undoes it', async () => {
    const M = (n) => mongoose.model(n);
    const auth = (m, p) => request(app)[m](p).set('Authorization', `Bearer ${tok}`);
    const inv = await M('Inventory').create({ businessType: 'log', itemName: 'BOOKED ITEM', stockQty: 50, unitCost: 40, unit: 'pcs' });
    const prod = await M('Product').create({ name: 'BOOKED ITEM', category: 'General', basePrice: 100, inventoryId: inv._id, linkedInventoryId: inv._id });
    const placed = await auth('post', '/api/orders').send({ table: 'Pickup', paymentMethod: 'Stock Transfer', customerName: 'Branch B',
      items: [{ productId: String(prod._id), name: 'BOOKED ITEM', price: 100, quantity: 2 }] });
    expect(placed.body.success, JSON.stringify(placed.body)).toBe(true);
    const id = placed.body.order._id; const no = placed.body.order.orderNumber;
    const done = await auth('put', `/api/orders/${id}`).send({ status: 'Completed' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    const net = async () => {
      const rows = await M('JournalEntry').find({ reference: { $in: [no, `TRF-${no}`, `TRF-REV-${no}`, `VOID-${no}`] } }).lean();
      const by = {};
      for (const e of rows) for (const l of e.lines) by[l.accountCode] = Math.round(((by[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0)) * 100) / 100;
      for (const k of Object.keys(by)) if (!by[k]) delete by[k];
      return { by, refs: rows.map((e) => e.reference) };
    };
    const after = await net();
    expect(after.refs).toContain(`TRF-${no}`);
    const cost = -(after.by["130000"] || 0);
    expect(cost).toBe(80);
    expect(after.by['510000'] || 0).toBe(0);
    expect(after.by['410000'] || 0).toBe(0);
    expect(after.by['170400'] || 0).toBe(cost);
    // Nothing else is left in the books for it: owed back by the branch at cost.
    expect(Object.keys(after.by).sort()).toEqual(['130000', '170400']);

    // In the A/R list, under Affiliates, at cost.
    const ar = await auth('get', '/api/finance/ar-outstanding');
    const row = ar.body.orders.find((o) => o.orderNumber === no);
    expect(row).toMatchObject({ stockTransfer: true, affiliate: true, balance: 80 });

    // Settling part of it credits Due from Affiliates, not trade A/R.
    const st = await auth('post', `/api/orders/${id}/settle-ar`).send({ paymentMethod: 'Cash', amount: 30, referenceNumber: 'BR-30' });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    const ars = await M('JournalEntry').find({ reference: new RegExp(`^ARS-${no}`) }).lean();
    const credited = ars.flatMap((e) => e.lines).filter((l) => l.credit > 0).map((l) => l.accountCode);
    expect(credited).toEqual(['170400']);
    expect((await auth('get', '/api/finance/ar-outstanding')).body.orders.find((o) => o.orderNumber === no).balance).toBe(50);

    // The branch has paid part of it: voiding now would leave that ₱30 with no transfer behind it.
    const v = await auth('post', `/api/orders/${id}/void`).send({ reason: 'Restock' });
    expect(v.status, JSON.stringify(v.body)).toBe(409);
    expect((await auth('get', '/api/finance/ar-outstanding')).body.orders.find((o) => o.orderNumber === no).balance).toBe(50);
  });
});

describe('sales by market segment', () => {
  it('counts each sale under its client price tier, walk-ins apart', async () => {
    const M = (n) => mongoose.model(n);
    await M('PriceTier').create({ name: 'Wholesale', businessType: 'log', isActive: true, pricingMode: 'percent' });
    const w = await M('ClientAccount').create({ clientCode: 'CUS-1000-SG1', username: 'seg1', password: 'x', name: 'SEG ONE', segments: ['vip', 'Wholesale'] });
    const at = new Date('2026-12-10T10:00:00+08:00');
    await sale('SG-1', 700, { paymentMethod: 'Cash', createdAt: at, completedAt: at, clientAccountId: String(w._id), customerName: 'SEG ONE' });
    await sale('SG-2', 300, { paymentMethod: 'Cash', createdAt: at, completedAt: at, customerName: 'Somebody' });
    const r = await request(app).get('/api/reports/sales-summary?start=2026-12-10&end=2026-12-10').set('Authorization', `Bearer ${tok}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rows.find((x) => x.orderNumber === 'SG-1').segment).toBe('Wholesale');
    expect(r.body.bySegment).toEqual([
      { segment: 'Wholesale', count: 1, total: 700, refunded: 0, share: 70 },
      { segment: 'Walk-in', count: 1, total: 300, refunded: 0, share: 30 },
    ]);
  });
});

describe('a transfer completed before transfers were booked apart', () => {
  it('gets the transfer booking once, and not twice', async () => {
    const { syncTransferBooking } = await import('../lib/stockTransfer.js');
    const JE = mongoose.model('JournalEntry');
    const o = await sale('OLD-T1', 500, { paymentMethod: 'Stock Transfer' });
    await JE.create({ reference: 'OLD-T1', description: 'Sales & COGS for Order OLD-T1', totalDebit: 700, totalCredit: 700, lines: [
      { accountCode: '119900', accountName: 'Stock Transfer', debit: 500, credit: 0 },
      { accountCode: '410000', accountName: 'Sales Revenue', debit: 0, credit: 500 },
      { accountCode: '510000', accountName: 'Cost of Goods Sold', debit: 200, credit: 0 },
      { accountCode: '130000', accountName: 'Inventory Asset', debit: 0, credit: 200 },
    ] });
    expect(await syncTransferBooking(o.toObject())).toBe('posted');
    expect(await syncTransferBooking(o.toObject())).toBe(null);
    const by = {};
    for (const e of await JE.find({ reference: { $in: ['OLD-T1', 'TRF-OLD-T1'] } }).lean()) for (const l of e.lines) by[l.accountCode] = (by[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0);
    for (const k of Object.keys(by)) if (!by[k]) delete by[k];
    expect(by).toEqual({ 130000: -200, 170400: 200 });
    expect((await mongoose.model('Order').findById(o._id).lean())).toMatchObject({ arAccount: '170400', transferCost: 200 });
  });
});

describe('a Split sale saved without its parts', () => {
  it('shows the payments from its ledger entry - till and backdated alike', async () => {
    const day = new Date('2026-12-05T10:00:00+08:00');
    const mk = (no, extra) => mongoose.model('Order').create({ orderNumber: no, businessType: 'log', status: 'Completed', total: 150, subtotal: 150, discount: 0, createdAt: day, completedAt: day, customerName: 'Split Co', paymentMethod: 'Split', items: [{ name: 'MILK', price: 150, quantity: 1 }], ...extra });
    await mk('SPL-TILL'); await mk('SPL-BD', { isBackdated: true });
    const JE = mongoose.model('JournalEntry');
    const lines = [{ accountCode: '111000', accountName: 'Cash on Hand', debit: 100, credit: 0 }, { accountCode: '120000', accountName: 'Accounts Receivable', debit: 50, credit: 0 }, { accountCode: '410000', accountName: 'Sales', debit: 0, credit: 150 }];
    await JE.create({ date: day, reference: 'SPL-TILL', description: 'Sales & COGS SPL-TILL', lines, totalDebit: 150, totalCredit: 150 });
    await JE.create({ date: day, reference: 'BD-SPL', description: 'Backdated sale: SPL-BD (sheet)', lines, totalDebit: 150, totalCredit: 150 });
    const r = await request(app).get('/api/reports/sales-summary?start=2026-12-05&end=2026-12-05').set('Authorization', `Bearer ${tok}`);
    for (const no of ['SPL-TILL', 'SPL-BD']) expect(r.body.rows.find((x) => x.orderNumber === no).methods).toEqual({ Cash: 100, 'On Account / Credit (A/R)': 50 });
    expect(r.body.totals.methods.Split).toBeUndefined();
  });
});

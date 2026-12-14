// A walk through the whole business, end to end, with the books checked at
// every step: buy (PO → receive → bill → pay → return), sell (cash, on account,
// collection, partial refund, void), and close the till (shift → count →
// bank deposit). After each step the stock count must match what happened, and
// every Books health tie-out (A/R, A/P, inventory, deposits, credits, advances,
// petty cash, checks) must agree with the ledger.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let ctx, app, tok, item, product, client, po, bill, cashSale, credSale;
const M = (n) => mongoose.model(n);
const call = (m, p) => request(app)[m](p).set('Authorization', `Bearer ${tok}`);
const ok = (r) => { expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBeLessThan(300); return r.body; };
const stock = async () => (await M('Inventory').findById(item._id).lean()).stockQty;
const gl = async (code) => { let t = 0; for (const e of await M('JournalEntry').find({ 'lines.accountCode': code }).lean()) for (const l of e.lines) if (l.accountCode === code) t += (l.debit || 0) - (l.credit || 0); return Math.round(t * 100) / 100; };
const tiesOut = async (step) => {
  const h = (await call('get', '/api/reports/books-health')).body;
  const off = (h.checks || []).filter((c) => !c.ok).map((c) => `${c.label}: documents ${c.documents} vs ledger ${c.ledger}`);
  expect(off, `after ${step}`).toEqual([]);
  // Every journal entry balances.
  for (const e of await M('JournalEntry').find({}).lean()) {
    const d = e.lines.reduce((t, l) => t + (l.debit || 0), 0), c = e.lines.reduce((t, l) => t + (l.credit || 0), 0);
    expect(Math.abs(d - c), `${e.reference} unbalanced after ${step}`).toBeLessThan(0.01);
  }
};

beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'WalkBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'WalkBoss');
  await M('Category').create({ name: 'Goods', department: 'Logistics' });
  ok(await call('post', '/api/inventory').send({ itemName: 'BEANS', unit: 'pcs', displayUnit: 'pcs', unitMultiplier: 1, stockQty: 0, unitCost: 50, creditAccount: '111000' }));
  item = await M('Inventory').findOne({ itemName: 'BEANS' }).lean();
  product = await M('Product').create({ name: 'BEANS', productCode: 'BEANS', category: 'Goods', basePrice: 100 });
  client = ok(await call('post', '/api/client-accounts').send({ username: 'walkco', password: 'secret123', name: 'Walk Co', paymentMethod: 'On Account' })).client;
}, 120000);
afterAll(async () => { await ctx.stop(); });

describe('buying', () => {
  it('PO → receive 100 → stock 100, payable raised', async () => {
    po = ok(await call('post', '/api/purchase-orders').send({ supplier: 'Bean Co', lines: [{ invId: String(item._id), itemName: 'BEANS', unit: 'pcs', packSize: 1, orderedQty: 100, unitCost: 50 }] })).purchaseOrder;
    const r = ok(await call('post', `/api/purchase-orders/${po._id}/receive`).send({ received: [{ lineId: po.lines[0]._id, index: 0, receivedQty: 100 }] }));
    bill = r.bill;
    expect(await stock()).toBe(100);
    expect(bill?._id, 'a bill is raised for the delivery').toBeTruthy();
    await tiesOut('receiving');
  });
  it('bill paid by bank needs a reference, then clears the payable', async () => {
    ok(await call('post', `/api/bills/${bill._id}/invoice`).send({ supplierInvoiceNo: 'INV-77', invoiceAmount: 5000, invoiceDate: '2026-12-01' }));
    ok(await call('post', `/api/bills/${bill._id}/approve`));
    const noRef = await call('post', `/api/bills/${bill._id}/pay`).send({ payFromAccount: '112000' });
    expect(noRef.status).toBe(400);
    ok(await call('post', `/api/bills/${bill._id}/pay`).send({ payFromAccount: '112000', referenceNumber: 'TXN-1' }));
    expect(await gl('220000')).toBe(0);
    await tiesOut('bill payment');
  });
  it('return 10 to the supplier → stock 90', async () => {
    ok(await call('post', `/api/purchase-orders/${po._id}/return`).send({ lines: [{ index: 0, qty: 10 }], reason: 'Damaged' }));
    expect(await stock()).toBe(90);
    await tiesOut('purchase return');
  });
});

describe('selling', () => {
  it('cash sale of 10 and an on-account sale of 5 → stock 75', async () => {
    cashSale = ok(await call('post', '/api/orders').send({ table: 'Pickup', paymentMethod: 'Cash', items: [{ productId: String(product._id), name: 'BEANS', price: 100, quantity: 10 }] })).order;
    ok(await call('put', `/api/orders/${cashSale._id}`).send({ status: 'Completed', amountTendered: 1000 }));
    credSale = ok(await call('post', '/api/orders').send({ table: 'Pickup', paymentMethod: 'On Account', clientAccountId: client._id, items: [{ productId: String(product._id), name: 'BEANS', price: 100, quantity: 5 }] })).order;
    ok(await call('put', `/api/orders/${credSale._id}`).send({ status: 'Completed' }));
    expect(await stock()).toBe(75);
    await tiesOut('sales');
  });
  it('collection by GCash needs a reference; 200 collected leaves 300 owed', async () => {
    const noRef = await call('post', `/api/orders/${credSale._id}/settle-ar`).send({ amount: 200, paymentMethod: 'GCash' });
    expect(noRef.status).toBe(400);
    ok(await call('post', `/api/orders/${credSale._id}/settle-ar`).send({ amount: 200, paymentMethod: 'GCash', referenceNumber: 'GC-1' }));
    expect(await gl('120000')).toBe(300);
    await tiesOut('collection');
  });
  it('partial refund of 2 restocked → stock 77', async () => {
    ok(await call('post', `/api/orders/${cashSale._id}/partial-refund`).send({ items: [{ itemIndex: 0, qty: 2 }], reason: 'Wrong item', inventoryAction: 'Restock' }));
    expect(await stock()).toBe(77);
    await tiesOut('partial refund');
  });
  it('a sale with money collected on it cannot be voided - that would leave the payment as negative A/R', async () => {
    const vr = await call('post', `/api/orders/${credSale._id}/void`).send({ reason: 'Restock' });
    expect(vr.status).toBe(409);
    expect(await gl('120000')).toBe(300);
    await tiesOut('refused void');
  });
  it('void an uncollected on-account sale with restock → stock back, nothing owed', async () => {
    const o = ok(await call('post', '/api/orders').send({ table: 'Pickup', paymentMethod: 'On Account', clientAccountId: client._id, items: [{ productId: String(product._id), name: 'BEANS', price: 100, quantity: 4 }] })).order;
    ok(await call('put', `/api/orders/${o._id}`).send({ status: 'Completed' }));
    expect(await stock()).toBe(73);
    ok(await call('post', `/api/orders/${o._id}/void`).send({ reason: 'Restock' }));
    expect(await stock()).toBe(77);
    expect(await gl('120000')).toBe(300);
    await tiesOut('void');
  });
});

describe('closing the till', () => {
  it('shift → cash sale → count → bank deposit', async () => {
    const sh = ok(await call('post', '/api/shifts/start').send({ startingCash: 1000 }));
    const s = ok(await call('post', '/api/orders').send({ table: 'Pickup', paymentMethod: 'Cash', items: [{ productId: String(product._id), name: 'BEANS', price: 100, quantity: 3 }] })).order;
    ok(await call('put', `/api/orders/${s._id}`).send({ status: 'Completed', amountTendered: 300 }));
    expect(await stock()).toBe(74);
    const shiftId = sh.shift?._id || sh._id;
    ok(await call('post', '/api/shifts/end').send({ actualCash: 1300 }));
    const cashBefore = await gl('111000');
    ok(await call('post', '/api/bank-deposits').send({ shiftId, amount: 300, sourceAccount: '111000', destAccount: '112000' }));
    expect(await gl('111000')).toBe(Math.round((cashBefore - 300) * 100) / 100);
    await tiesOut('shift close and deposit');
  });
});

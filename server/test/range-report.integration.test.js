// The money side of the all-in-one report.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { markPaidAtSale } from '../lib/backdatedReturn.js';

let app, stop, tok, clerk, inv;
const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const at = (d) => new Date(`${d}T04:00:00Z`);
const je = (reference, d, lines, extra = {}) => M('JournalEntry').create({ reference, date: at(d), description: reference, lines: lines.map(([accountCode, debit, credit]) => ({ accountCode, accountName: accountCode, debit, credit })), ...extra });
const get = (q = 'start=2026-03-01&end=2026-03-31', t) => call('get', `/api/reports/range-money?${q}`, undefined, t);

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'RrBoss', role: 'superadmin' }); await makeUser({ name: 'RrClerk', role: 'cashier' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'RrBoss'); clerk = await loginStaff(app, 'RrClerk');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  inv = await M('Inventory').create({ itemName: 'Rr Milk', itemCode: 'RR-1', unit: 'g', unitCost: 1, stockQty: 10, businessType: 'log' });
  const order = (orderNumber, o) => M('Order').create({ businessType: 'log', orderNumber, customerName: 'Buyer', status: 'Completed', items: [], total: 100, subtotal: 100, createdAt: at('2026-02-10'), ...o });
  await order('R-OWED', { paymentMethod: 'Credit', arPaidAmount: 30, refundedAmount: 20 });
  await order('R-SETTLED', { paymentMethod: 'Credit', arSettled: true });
  await order('R-CASH', { paymentMethod: 'Cash' });
  await order('R-VOID', { paymentMethod: 'Credit', status: 'Voided' });
  await order('R-OPEN', { paymentMethod: 'Credit', status: 'Opening Balance' });
  await order('R-BANK', { paymentMethod: 'Bank Transfer', isBackdated: true });
  await order('R-BDCREDIT', { paymentMethod: 'On Account', isBackdated: true });
  await order('R-BDOLD', { paymentMethod: 'On Account', isBackdated: true });
  await je('BD1', '2026-02-10', [['112000', 100, 0], ['410000', 0, 100]], { description: 'Backdated sale: R-BANK (note)' });
  await je('BD2', '2026-02-10', [['120000', 100, 0], ['410000', 0, 100]], { description: 'Backdated sale: R-BDCREDIT' });
  await je('BD3', '2026-02-10', [['220000', 100, 0], ['410000', 0, 100]], { description: 'Backdated sale: R-BDOLD' });
  await order('R-BANKMAR', { paymentMethod: 'Bank Transfer', isBackdated: true, createdAt: at('2026-03-20') });
  await je('BD4', '2026-03-20', [['112000', 100, 0], ['410000', 0, 100]], { description: 'Backdated sale: R-BANKMAR' });
  await markPaidAtSale(mongoose, { businessType: 'log' });
  const sup = new mongoose.Types.ObjectId();
  for (const [billNumber, status, amount, paidAmount] of [['B-OPEN', 'Approved', 500, 0], ['B-PART', 'Partially Paid', 300, 100], ['B-PAID', 'Paid', 50, 50], ['B-PEND', 'Pending', 70, 0], ['B-REJ', 'Rejected', 80, 0]]) await M('Bill').create({ businessType: 'log', supplierId: sup, supplierName: 'Sup', source: 'Manual', billNumber, status, amount, paidAmount });
  await je('AR1', '2026-03-05', [['120000', 40, 0], ['410000', 0, 40]]);
  await je('AR2', '2026-03-31', [['111000', 15, 0], ['120000', 0, 15]]);
  await je('AR3', '2026-04-01', [['120000', 999, 0], ['410000', 0, 999]]);
  await je('PO-RCV-9', '2026-03-10', [['130000', 60, 0], ['220000', 0, 60]], { supplierName: 'Milk Co' });
  const card = (type, reference, d, qtyChange, unitCost) => M('StockCard').create({ inventoryId: String(inv._id), itemName: 'Rr Milk', type, reference, date: at(d), qtyChange, unitCost });
  await card('Restock', 'PO-RCV-9', '2026-03-10', 60, 1); await card('Adjustment', 'PO-RET-9', '2026-03-11', -10, 1);
  await card('Adjustment', 'ADJ-9', '2026-03-12', 5, 1); await card('Sale', 'S-9', '2026-03-12', -5, 1);
  await card('Initial', 'I-9', '2026-03-12', 5, 1); await card('Restock', 'OUT-9', '2026-04-01', 5, 1);
  const rec = (o) => M('PurchaseRecord').create({ businessType: 'log', date: at('2026-03-15'), itemName: 'Rr Milk', inventoryId: inv._id, qtyBase: 7, amountPaid: 7, ...o });
  await rec({ reference: 'REC-ONLY', affectsStock: false }); await rec({ reference: 'REC-STOCK', affectsStock: true, stockRef: 'PO-RCV-9' });
}, 120000);
afterAll(async () => { await stop(); });

it('receivables: only what is still owed; a backdated sale paid when sold is apart, and only if it is in the range', async () => {
  const { ar } = (await get()).body;
  expect(ar.owed.map((o) => [o.orderNumber, o.balance]).sort()).toEqual([['R-BDCREDIT', 100], ['R-BDOLD', 100], ['R-OPEN', 100], ['R-OWED', 50]]);
  expect(ar.alreadyPaid.map((o) => o.orderNumber)).toEqual(['R-BANKMAR']);
  expect((await get('start=2026-02-01&end=2026-02-28')).body.ar.alreadyPaid.map((o) => o.orderNumber)).toEqual(['R-BANK']);
});
it('payables: approved bills, less what was paid', async () => {
  expect((await get('start=2026-03-01&end=2099-12-31')).body.ap.bills.map((b) => [b.billNumber, b.balance]).sort()).toEqual([['B-OPEN', 500], ['B-PART', 200]]);
});
it('payables: a bill dated after the range is left out', async () => { expect((await get()).body.ap.bills).toEqual([]); });
it('the books: before, in and at the end of the range, both ends included', async () => {
  const { ar, ap } = (await get()).body;
  expect(ar.books).toEqual({ opening: 100, added: 40, reduced: 15, closing: 125 });
  expect(ap.books).toEqual({ opening: -100, added: 60, reduced: 0, closing: -40 });
});
it('purchases: received, returned and recorded-only, each once', async () => {
  const { purchases } = (await get()).body;
  expect(purchases.map((p) => [p.reference, p.kind, p.qty, p.amount, p.supplier])).toEqual([['PO-RCV-9', 'Received', 60, 60, 'Milk Co'], ['PO-RET-9', 'Returned', -10, -10, ''], ['REC-ONLY', 'Recorded only', 7, 7, '']]);
});
it('needs a valid range and the books permission', async () => {
  for (const q of ['', 'start=2026-03-01', 'start=x&end=y', 'start=2026-03-31&end=2026-03-01']) expect((await get(q)).status).toBe(400);
  expect((await get(undefined, clerk)).status).toBe(403);
});
it('expenses can be read for a whole range', async () => {
  const rows = Array.from({ length: 230 }, (_, i) => ({ reference: `EX${i}`, date: at('2026-05-05'), description: 'e', lines: [{ accountCode: '630000', accountName: 'Rent', debit: 1, credit: 0 }, { accountCode: '111000', accountName: 'Cash', debit: 0, credit: 1 }], totalDebit: 1, totalCredit: 1 }));
  await M('JournalEntry').collection.insertMany(rows);
  const r = (await call('get', '/api/expenses?start=2026-05-01&end=2026-05-31&limit=5000')).body;
  expect([r.expenses.length, r.total]).toEqual([230, 230]);
});
it('books gap: splits A/R and A/P by sale, bill and kind of entry', async () => {
  const { body } = await call('get', '/api/reports/books-gap');
  expect(body.success).toBe(true);
  expect(Array.isArray(body.ar.sales) && Array.isArray(body.ar.bySource) && Array.isArray(body.ar.other)).toBe(true);
  expect(body.ap.byKind.map((k) => k.kind)).toContain('PO-RCV');
  expect(body.ap.notPosted.map((b) => b.billNumber).sort()).toEqual(['B-OPEN', 'B-PART']);
});
it('inventory roll-forward: beginning + in - out = ending, ending tied to stock now', async () => {
  const { body } = await call('get', '/api/reports/inventory-rollforward?start=2026-03-01&end=2026-03-31');
  expect(body.success).toBe(true);
  const r = body.rows.find((x) => x.invId === String(inv._id));
  expect(r, JSON.stringify(body).slice(0, 300)).toBeTruthy();
  expect(r.purchases).toBe(65); // 60 restock + 5 initial
  expect(r.sales).toBe(5);
  expect(r.beginning + r.purchases + r.transfersIn - r.sales - r.transfersOut + r.other).toBeCloseTo(r.ending, 6);
});

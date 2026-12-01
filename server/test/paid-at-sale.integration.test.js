// A backdated sale paid when it was sold is in no A/R view, and cannot be
// collected. One on account still is.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { markPaidAtSale } from '../lib/backdatedReturn.js';

let app, stop, tok, client, n = 0;
const M = (x) => mongoose.model(x);
const call = (m, p, b) => request(app)[m](p).set('Authorization', `Bearer ${tok}`).send(b);
const DAY = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
const sale = async (paymentMethod, extra = {}) => {
  n += 1;
  const r = await call('post', '/api/admin/backdate-sale', { date: DAY, paymentMethod, customerName: 'Pas Client', clientId: String(client._id), items: [{ name: `Thing ${n}`, price: 100 + n, quantity: 1 }], ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return M('Order').findOne({ isBackdated: true }).sort({ _id: -1 }).lean();
};
const VIEWS = ['/api/finance/ar-outstanding', '/api/finance/ar-ageing', '/api/collections/overdue', '/api/collections/due', '/api/reports/exceptions', '/api/reports/books-health', '/api/reports/cash-forecast'];

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'PasBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'PasBoss');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  client = await M('ClientAccount').create({ clientCode: 'PAS-1', username: 'pas', name: 'Pas Client', password: 'x', isActive: true, creditLimit: 1000 });
}, 120000);
afterAll(async () => { await stop(); });
const fresh = (o) => M('Order').findById(o._id).lean();

it.each(['Bank Transfer', 'GCash', 'Cash'])('%s: marked paid, and never owed', async (m) => {
  const o = await sale(m);
  expect(o.paidAtSale).toBe(true);
  expect(o.arSettled).toBe(false);
});
it.each(['On Account', 'Grab Delivery'])('%s: still a receivable', async (m) => expect((await sale(m)).paidAtSale).toBeUndefined());
it('a check is paid when sold; a split with a part on account is not', async () => {
  expect((await sale('Check', { paymentReference: '123' })).paidAtSale).toBe(true);
  n += 1;
  const half = (100 + n + 1) / 2;
  expect((await sale('Split', { payments: [{ method: 'GCash', amount: half }, { method: 'On Account', amount: half }] })).paidAtSale).toBeUndefined();
  n += 1;
  const part = (100 + n + 1) / 2;
  expect((await sale('Split', { payments: [{ method: 'GCash', amount: part }, { method: 'Bank Transfer', amount: part }] })).paidAtSale).toBe(true);
});

it('no A/R screen changes when a paid sale is added; every one that totals A/R sees one on account', async () => {
  const strip = (b) => JSON.stringify(b, (k, v) => (/asOf|generatedAt|timestamp|checkedAt/i.test(k) ? undefined : v));
  const read = async (u) => { const r = await call('get', u); return r.status === 404 ? null : (expect(r.status, u).toBe(200), r.body); };
  const ar = async () => (await read('/api/finance/ar-outstanding')).totalOutstanding;
  const aged = async () => (await read('/api/finance/ar-ageing')).totals;
  const before = { ar: await ar(), aged: strip(await aged()) };
  const o = await sale('Bank Transfer');
  await M('Order').updateOne({ _id: o._id }, { $set: { arDueDate: new Date('2026-01-01') } });   // and long overdue
  expect(await ar()).toBe(before.ar);
  expect(strip(await aged())).toBe(before.aged);
  for (const u of VIEWS) { const b = await read(u); if (b && u !== '/api/reports/books-health') expect(JSON.stringify(b), u).not.toContain(o.orderNumber); }
  const owed = await sale('On Account');
  expect(await ar()).toBeCloseTo(before.ar + owed.total, 2);
});

it("is not on the client's statement as a charge, nor against their credit limit", async () => {
  const st = async () => (await call('get', `/api/clients/${client._id}/statement?start=${DAY}&end=${DAY}`)).body;
  const before = (await st()).closingBalance;
  expect(typeof before).toBe('number');
  const o = await sale('Bank Transfer', { items: [{ name: 'Big', price: 5000, quantity: 1 }] });
  expect((await st()).closingBalance).toBe(before);
  expect(JSON.stringify(await st())).not.toContain(o.orderNumber);
});

it('cannot be collected, and the refusal posts nothing', async () => {
  const o = await sale('Bank Transfer'); const jes = await M('JournalEntry').countDocuments();
  const r = await call('post', `/api/orders/${o._id}/settle-ar`, { amount: o.total, paymentMethod: 'Bank Transfer' });
  expect(r.status, JSON.stringify(r.body)).toBe(409);
  expect(await M('JournalEntry').countDocuments()).toBe(jes);
});

it('can still be refunded in part, and then voided', async () => {
  const o = await sale('Bank Transfer', { items: [{ name: 'Part', price: 321, quantity: 2 }] });
  expect((await call('post', `/api/orders/${o._id}/partial-refund`, { items: [{ itemIndex: 0, qty: 1 }], reason: 'x', inventoryAction: 'None' })).status).toBe(200);
  expect((await fresh(o)).arSettled).toBe(false);
  expect((await call('post', `/api/orders/${o._id}/void`, { reason: 'Restock' })).status).toBe(200);
});

it('the ones from before are marked at start-up - not those owed, collected on or with no entry', async () => {
  const all = { bank: await sale('Bank Transfer'), owed: await sale('On Account'), collected: await sale('Bank Transfer'), noEntry: await sale('Bank Transfer') };
  await M('Order').collection.updateMany({ isBackdated: true }, { $unset: { paidAtSale: '' } });
  await M('Order').collection.updateOne({ _id: all.collected._id }, { $push: { arPayments: { amount: 1 } } });
  await M('Order').collection.updateOne({ _id: all.noEntry._id }, { $set: { orderNumber: 'NO-ENTRY' } });
  const jes = await M('JournalEntry').countDocuments();
  expect(await markPaidAtSale(mongoose, { businessType: 'log' })).toBeGreaterThan(0);
  expect(await Promise.all(Object.values(all).map(async (o) => !!(await fresh(o)).paidAtSale))).toEqual([true, false, false, false]);
  expect(await markPaidAtSale(mongoose, { businessType: 'log' })).toBe(0);   // again: nothing left
  expect(await M('JournalEntry').countDocuments()).toBe(jes);
});

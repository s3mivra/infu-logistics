// The duplicate sales check, through the app.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok; const toks = {}; const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const get = async (q = 'start=2026-03-01&end=2026-03-31', t) => call('get', `/api/sales/duplicates?${q}`, undefined, t);
const order = (orderNumber, o = {}) => M('Order').create({ businessType: 'log', orderNumber, customerName: 'Kynd', status: 'Completed', paymentMethod: 'Credit', total: 500, subtotal: 500, items: [{ name: 'Milk', price: 250, quantity: 2 }], createdAt: new Date('2026-03-10T04:00:00Z'), ...o });

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'DsBoss', role: 'superadmin' });
  for (const r of ['admin', 'manager', 'cashier']) await makeUser({ name: `Ds_${r}`, role: r });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'DsBoss');
  for (const r of ['admin', 'manager', 'cashier']) toks[r] = await loginStaff(app, `Ds_${r}`);
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  await order('T-1', { stockMoves: [{ invId: 'x', qty: 1, unitCost: 1 }] });
  await order('T-1I', { isBackdated: true, isArchived: true, importRef: '2026-03-77', customerName: 'KYND.' });
  await order('T-2'); // and one voided, cancelled, complimentary or out of range - never counted
  await M('Order').deleteOne({ orderNumber: 'T-2' });
  for (const [n, o] of [['T-V', { status: 'Voided' }], ['T-R', { status: 'Refunded' }], ['T-C', { status: 'Cancelled' }], ['T-F', { isComplimentary: true }], ['T-OUT', { createdAt: new Date('2026-04-10T04:00:00Z') }]]) await order(n, o);
}, 120000);
afterAll(async () => { await stop(); });

it('finds a sale rung up and imported again, with what it would double', async () => {
  const r = (await get()).body;
  expect(r.checked).toBe(2);
  expect(r.groups).toHaveLength(1);
  const g = r.groups[0];
  expect(g).toMatchObject({ level: 'certain', extra: 500 });
  expect(g.sales.map((s) => [s.orderNumber, s.source, s.tookStock, s.owed])).toEqual([['T-1', 'Till / portal', true, 500], ['T-1I', 'Imported', false, 500]]);
  expect(g.keep).toBe(g.sales[0]._id);
  expect(r.totals.certain).toEqual({ groups: 1, sales: 1, amount: 500, owed: 500 });
});

it('reading it changes nothing', async () => {
  const snap = async () => JSON.stringify([await M('Order').find({}).sort({ _id: 1 }).lean(), await M('JournalEntry').countDocuments(), await M('StockCard').countDocuments()]);
  const before = await snap();
  await get(); await get();
  expect(await snap()).toBe(before);
});

it('"not a duplicate" is remembered, kept in the audit log, and can be undone', async () => {
  const g = (await get()).body.groups[0];
  expect((await call('post', '/api/sales/duplicates/dismiss', { pairs: g.pairs })).body).toMatchObject({ success: true, marked: 1 });
  expect((await call('post', '/api/sales/duplicates/dismiss', { pairs: g.pairs })).status).toBe(200);   // again is harmless
  expect((await get()).body.groups).toEqual([]);
  expect(await M('AuditLog').countDocuments({ action: /NOT_DUPLICATE/i })).toBeGreaterThan(0);
  expect((await call('post', '/api/sales/duplicates/restore', { pairs: g.pairs })).body.restored).toBe(1);
  expect((await get()).body.groups).toHaveLength(1);
  for (const pairs of [undefined, [], ['x'], [{ $ne: 1 }]]) expect((await call('post', '/api/sales/duplicates/dismiss', { pairs })).status).toBe(400);
});

it('is the superadmin\'s alone', async () => {
  for (const r of Object.keys(toks)) {
    expect((await get(undefined, toks[r])).status, r).toBe(403);
    for (const w of ['dismiss', 'restore']) expect((await call('post', `/api/sales/duplicates/${w}`, { pairs: [] }, toks[r])).status, r).toBe(403);
  }
  expect((await request(app).get('/api/sales/duplicates?start=2026-03-01&end=2026-03-31')).status).toBe(401);
});

it('needs a sensible range', async () => {
  for (const q of ['', 'start=2026-03-01', 'start=x&end=y', 'start=2026-03-31&end=2026-03-01', 'start=2024-01-01&end=2026-03-31']) expect((await get(q)).status, q).toBe(400);
});

it('after the extra copy is voided it is no longer listed', async () => {
  const s = (await get()).body.groups[0].sales[1];
  await M('JournalEntry').create({ reference: 'BDX', date: new Date('2026-03-10T04:00:00Z'), description: 'Backdated sale: T-1I', lines: [{ accountCode: '120000', accountName: 'A/R', debit: 500, credit: 0 }, { accountCode: '410000', accountName: 'Sales', debit: 0, credit: 500 }] });
  const r = await call('post', `/api/orders/${s._id}/void-receivable`, { reason: 'Duplicate of T-1' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await get()).body).toMatchObject({ checked: 1, groups: [] });
});

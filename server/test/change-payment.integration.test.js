// Correcting how a completed sale was paid.
import { it, expect, beforeAll, afterAll, describe } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok, admin, prod, client, n = 0; const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const url = (o) => `/api/orders/${o._id}/change-payment`;
const parts = (...p) => ({ reason: 'wrong', payments: p.map(([method, amount, reference]) => ({ method, amount, ...(reference ? { reference } : {}) })) });
const change = (o, b, t) => call('post', url(o), b, t);
const ok = async (o, b) => { const r = await change(o, b); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const read = (o) => M('Order').findById(o._id).lean();
const net = async () => { const t = {}; for (const e of await M('JournalEntry').find({}).lean()) for (const l of e.lines) t[l.accountCode] = Math.round(((t[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0)) * 100) / 100; return Object.fromEntries(Object.entries(t).filter(([, v]) => v)); };
const diff = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, Math.round(((b[k] || 0) - (a[k] || 0)) * 100) / 100]).filter(([, v]) => v));
const onList = async (o) => (await call('get', '/api/finance/ar-outstanding')).body.orders.find((x) => x._id === String(o._id))?.balance ?? 0;
const sale = async (qty = 100, method = 'Cash') => {
  const o = (await call('post', '/api/orders', { customerName: `Kape ${n += 1}`, clientAccountId: String(client._id), paymentMethod: method, items: [{ productId: String(prod._id), name: 'Cp Crate', price: 1560, quantity: qty }] })).body.order;
  const r = await call('put', `/api/orders/${o._id}`, { status: 'Completed' }); expect(r.status, JSON.stringify(r.body)).toBe(200);
  return read(o);
};
beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'CpBoss', role: 'superadmin' }); await makeUser({ name: 'CpAdmin', role: 'admin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'CpBoss'); admin = await loginStaff(app, 'CpAdmin');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  await M('Inventory').create({ itemCode: 'CP-1', itemName: 'Cp Crate', stockQty: 100000, unit: 'pcs', unitCost: 10, unitMultiplier: 1, packSize: 1, businessType: 'log' });
  prod = (await call('post', '/api/products', { name: 'Cp Crate', category: 'X', basePrice: 1560, productCode: 'CP-1' })).body.product;
  client = await M('ClientAccount').create({ clientCode: 'CP-C', username: 'cpc', name: 'Kape Sinukuan', password: 'x', isActive: true });
}, 120000);
afterAll(async () => { await stop(); });

it('156,000 cash, 3,100 refunded: to 136,000 cash and 20,000 A/R, everywhere the same', async () => {
  const o = await sale(); expect(o.total).toBe(156000);
  const rf = await call('post', `/api/orders/${o._id}/partial-refund`, { items: [{ itemIndex: 0, qty: 1 }], reason: 'x', inventoryAction: 'None' });
  let refunded = rf.body.order?.refundedAmount;
  if (!refunded) { const alt = (await read(o)).refundedAmount; refunded = alt; }
  expect(refunded, JSON.stringify(rf.body)).toBe(1560);
  const b = await net();
  const pre = (await change(o, { ...parts(['Cash', 136000], ['Credit', 20000]), preview: true })).body;
  expect(pre).toMatchObject({ owedNow: 0, owed: 20000, move: 20000 });
  expect(diff(b, await net())).toEqual({});
  await ok(o, parts(['Cash', 136000], ['Credit', 20000]));
  expect(diff(b, await net())).toEqual({ 111000: -20000, 120000: 20000 });
  expect(await read(o)).toMatchObject({ paymentMethod: 'Split', total: 156000, refundedAmount: 1560, status: 'Completed' });
  expect((await read(o)).payments.map((p) => [p.method, p.amount])).toEqual([['Cash', 136000], ['Credit', 20000]]);
  expect(await onList(o)).toBe(20000);
  const st = (await call('get', `/api/clients/${client._id}/statement?start=2020-01-01&end=2099-01-01`)).body;
  expect(st.closingBalance).toBe(20000);
  expect(await M('AuditLog').countDocuments({ action: /PAYMENT_CHANGED/i })).toBe(1);
  // Collected, it leaves the list.
  const s = await call('post', `/api/orders/${o._id}/settle-ar`, { amount: 20000, paymentMethod: 'Cash on Hand', collectedBy: 'X', referenceNumber: 'OR-1', collectionDate: new Date().toISOString().slice(0, 10) });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  expect([await onList(o), (await read(o)).arSettled]).toEqual([0, true]);
  expect((await call('get', `/api/clients/${client._id}/statement?start=2020-01-01&end=2099-01-01`)).body.closingBalance).toBe(0);
});
it('paid partially and already right in the books: only the label changes, nothing is posted', async () => {
  const o = (await call('post', '/api/orders', { customerName: 'Pp', paymentMethod: 'Cash', items: [{ productId: String(prod._id), name: 'Cp Crate', price: 1560, quantity: 10 }] })).body.order;
  await call('post', `/api/orders/${o._id}/partial-fulfill`, { fulfill: [{ index: 0, qty: 10 }], paymentMode: 'amount', payments: [{ method: 'Cash', amount: 10000 }] });
  await M('Order').updateOne({ _id: o._id }, { $set: { paymentMethod: 'Cash', payments: [], arPaidAmount: 0 } });
  const b = await net();
  expect(await ok(o, parts(['Cash', 10000], ['Credit', 5600]))).toMatchObject({ move: 0, owed: 5600 });
  expect(diff(b, await net())).toEqual({});
  expect(await onList(o)).toBe(5600);
});
it('can be changed again, and back to cash, and the books follow exactly', async () => {
  const o = await sale(10); const b = await net();
  await ok(o, parts(['Cash', 5600], ['Credit', 10000]));
  await ok(o, parts(['Cash', 600], ['Bank Transfer', 5000], ['Credit', 10000]));
  expect(diff(b, await net())).toEqual({ 111000: -15000, 120000: 15000 });
  expect(await onList(o)).toBe(15000);
  await ok(o, parts(['Credit', 15600]));
  expect([(await read(o)).paymentMethod, await onList(o)]).toEqual(['Credit', 15600]);
  await ok(o, parts(['Cash', 15600]));
  expect(diff(b, await net())).toEqual({});
  expect([(await read(o)).paymentMethod, await onList(o)]).toEqual(['Cash', 0]);
});
it('from credit to part cash', async () => {
  const o = await sale(10, 'Credit'); const b = await net();
  expect(await onList(o)).toBe(15600);
  await ok(o, parts(['Cash', 5600], ['Credit', 10000]));
  expect(diff(b, await net())).toEqual({ 111000: 5600, 120000: -5600 });
  expect(await onList(o)).toBe(10000);
});
it('a void or refund after it gives everything back', async () => {
  const was = await net();
  const o = await sale(10); await ok(o, parts(['Cash', 5600], ['Credit', 10000]));
  expect((await call('post', `/api/orders/${o._id}/void`, { reason: 'Restock' })).status).toBe(200);
  expect(diff(was, await net())).toEqual({});
  const p = await sale(10); await ok(p, parts(['Cash', 5600], ['Credit', 10000]));
  const r = await call('post', `/api/orders/${p._id}/refund`, { reason: 'x', refundAmount: 15600, inventoryAction: 'Restock' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const d = diff(was, await net());
  expect([d['111000'] || 0, d['120000'] || 0, d['410000'] || 0]).toEqual([0, 0, 0]);
});
describe('refuses', () => {
  it('what does not add up, has no reason, or is not a payment', async () => {
    const o = await sale(10); const b = await net();
    for (const bad of [parts(['Cash', 15599]), parts(['Cash', 15601]), parts(), parts(['Split', 15600]), parts(['Cash', -1], ['Credit', 15601]), parts(['Check', 15600]), { ...parts(['Credit', 15600]), reason: ' ' }, { payments: 'x', reason: 'y' }, { reason: 'y', payments: [{ method: { $ne: 1 }, amount: { $gt: 0 } }] }]) expect((await change(o, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(diff(b, await net())).toEqual({});
  });
  it('anyone but the superadmin', async () => {
    const o = await sale(1);
    expect([(await change(o, parts(['Credit', 1560]), admin)).status, (await call('get', url(o), undefined, admin)).status]).toEqual([403, 403]);
  });
  it('collected, voided, backdated, complimentary, or with an exchange or deposit', async () => {
    for (const x of [{ arSettled: true }, { arPayments: [{ amount: 1, paymentMethod: 'Cash' }] }, { status: 'Voided' }, { status: 'Preparing' }, { isComplimentary: true }, { refundHistory: [{ reference: 'E', amount: 5, reason: 'EXCHANGE: x' }] }, { reservationDeposits: [{ amount: 5 }] }, { refundedAmount: 50 }, { total: 99 }]) {
      const o = await sale(1); await M('Order').updateOne({ _id: o._id }, { $set: x });
      expect((await change(o, parts(['Credit', 1560]))).status, JSON.stringify(x)).toBe(409);
    }
  });
  it('credit with nobody named, and a closed month', async () => {
    const o = await sale(1); await M('Order').updateOne({ _id: o._id }, { $set: { customerName: 'Walk-in' } });
    expect((await change(o, parts(['Credit', 1560]))).status).toBe(400);
    const p = await sale(1); const d = new Date(Date.now() + 8 * 3600000);
    await M('ClosedPeriod').create({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, closedBy: 'x' });
    expect((await change(p, parts(['Credit', 1560]))).status).toBe(423);
    await M('ClosedPeriod').deleteMany({});
  });
  it('two at once: one change, never two entries', async () => {
    const o = await sale(10); const b = await net();
    const rs = await Promise.all([change(o, parts(['Cash', 5600], ['Credit', 10000])), change(o, parts(['Cash', 600], ['Credit', 15000]))]);
    expect(rs.some((r) => r.status === 200)).toBe(true);
    const owed = await onList(o);
    expect(diff(b, await net())).toEqual({ 111000: -owed, 120000: owed });
  });
});
it('a backdated sale: On Account to GCash and Credit, the books moved account by account', async () => {
  const r = await call('post', '/api/admin/backdate-sale', { date: '2026-11-10', customerName: 'Bd Kape', clientId: String(client._id), paymentMethod: 'On Account', items: [{ productId: String(prod._id), name: 'Cp Crate', price: 1000, quantity: 3 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const o = await M('Order').findOne({ customerName: /bd kape/i, isBackdated: true }).lean();
  const b = await net();
  await ok(o, parts(['GCash', 1000], ['Credit', 2000]));
  const d = diff(b, await net());
  expect(d['120000']).toBe(-1000);
  expect(Object.values(d).reduce((t, v) => t + v, 0)).toBeCloseTo(0, 2);
  expect(Object.keys(d).length).toBe(2);
  expect((await read(o)).payments.map((p) => [p.method, p.amount])).toEqual([['GCash', 1000], ['Credit', 2000]]);
});

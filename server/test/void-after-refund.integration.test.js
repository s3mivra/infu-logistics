// Refund part of an order, then void it: together they undo the sale once -
// every account back to zero, every unit of stock back once.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok, inv, prod;
const M = (n) => mongoose.model(n);
const call = (m, p, b) => request(app)[m](p).set('Authorization', `Bearer ${tok}`).send(b);

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'VrBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'VrBoss');
  // Wait for every model's collection and indexes: one still being built right
  // after boot fails a transaction with "catalog changes".
  await Promise.all(mongoose.modelNames().map((n) => M(n).init()));
  for (const n of mongoose.modelNames()) await M(n).createCollection().catch(() => {});
  inv = await M('Inventory').create({ itemCode: 'VR-1', itemName: 'Vr Widget', stockQty: 1000, unit: 'pcs', unitCost: 40, displayUnit: 'pcs', unitMultiplier: 1, packSize: 1, businessType: 'log' });
  prod = (await call('post', '/api/products', { name: 'Vr Widget', category: 'X', basePrice: 100 })).body.product;
}, 120000);
afterAll(async () => { await stop(); });

const stock = async () => (await M('Inventory').findById(inv._id).lean()).stockQty;
// The books now, so a test sees only what it moved.
const books = async () => {
  const t = {};
  for (const je of await M('JournalEntry').find({}).lean()) for (const l of je.lines) t[l.accountCode] = (t[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0);
  return t;
};
const moved = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])]
  .map((k) => [k, Math.round(((b[k] || 0) - (a[k] || 0)) * 100) / 100]).filter(([, v]) => v !== 0));
const sell = async (extra = {}) => {
  const r = await call('post', '/api/orders', { customerName: 'Vr Buyer', paymentMethod: 'Cash', items: [{ productId: prod._id, name: 'Vr Widget', price: 100, quantity: 10 }], ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const done = await call('put', `/api/orders/${r.body.order._id}`, { status: 'Completed' });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return M('Order').findById(r.body.order._id).lean();
};
const refund = async (o, qty, inventoryAction = 'Restock') => {
  const r = await call('post', `/api/orders/${o._id}/partial-refund`, { items: [{ itemIndex: 0, qty }], reason: 'wrong', inventoryAction });
  expect(r.body.success, JSON.stringify(r.body)).toBe(true);
};
const doVoid = (o, reason = 'Restock') => call('post', `/api/orders/${o._id}/void`, { reason });

describe('void after a partial refund', () => {
  it.each([
    ['cash', {}],
    ['on credit', { paymentMethod: 'Credit' }],
    ['with a discount', { discountPercent: 10, discountType: 'Promo' }],
    ['split', { paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 600 }, { method: 'GCash', amount: 400, reference: 'R1' }] }],
  ])('%s: undoes the sale exactly once', async (_, extra) => {
    const [b0, s0] = [await books(), await stock()];
    const o = await sell(extra);
    if (extra.payments) expect(o.payments).toHaveLength(2);
    if (extra.discountPercent) expect(o.total).toBe(900);
    await refund(o, 3); await refund(o, 2);
    const v = await doVoid(o);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(moved(b0, await books())).toEqual({});
    expect(await stock()).toBe(s0);
  });

  it('gives back only the stock the refunds did not, spoiled or left as it was', async () => {
    const s0 = await stock();
    const a = await sell(); await refund(a, 4, 'Spoilage'); await doVoid(a);
    expect(await stock()).toBe(s0 - 4);
    const b = await sell(); await refund(b, 4, 'None'); await doVoid(b);
    expect(await stock()).toBe(s0 - 8);
  });

  it('can be un-voided: the refund still stands, and only it', async () => {
    const b0 = await books();
    const o = await sell(); await refund(o, 4);
    const after = moved(b0, await books());
    await doVoid(o);
    expect((await call('post', `/api/orders/${o._id}/unvoid`, {})).status).toBe(200);
    expect(moved(b0, await books())).toEqual(after);
  });

  it('refuses when the earlier refund cannot be found in the books', async () => {
    const o = await sell(); await refund(o, 4);
    await M('Order').updateOne({ _id: o._id }, { $set: { 'refundHistory.0.reference': 'GONE' } });
    const [b, s] = [await books(), await stock()];
    const v = await doVoid(o);
    expect(v.status).toBe(409);
    expect(moved(b, await books())).toEqual({});
    expect(await stock()).toBe(s);
  });

  it('an order never refunded voids as before', async () => {
    const [b0, s0] = [await books(), await stock()];
    expect((await doVoid(await sell())).status).toBe(200);
    expect(moved(b0, await books())).toEqual({});
    expect(await stock()).toBe(s0);
  });
});

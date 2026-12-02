// Re-pricing a completed sale on credit to another tier.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok, admin, prod; const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const net = async () => { const t = {}; for (const e of await M('JournalEntry').find({}).lean()) for (const l of e.lines) t[l.accountCode] = Math.round(((t[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0)) * 100) / 100; return t; };
const diff = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, Math.round(((b[k] || 0) - (a[k] || 0)) * 100) / 100]).filter(([, v]) => v));
const sale = async (method) => {
  const o = (await call('post', '/api/orders', { customerName: 'Tier Kape', paymentMethod: method, items: [{ productId: String(prod._id), name: 'Tp Crate', price: 1000, quantity: 3 }] })).body.order;
  const r = await call('put', `/api/orders/${o._id}`, { status: 'Completed' }); expect(r.status, JSON.stringify(r.body)).toBe(200);
  return o;
};
const url = (o) => `/api/orders/${o._id}/change-prices`;
beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'TpBoss', role: 'superadmin' }); await makeUser({ name: 'TpAdmin', role: 'admin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'TpBoss'); admin = await loginStaff(app, 'TpAdmin');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  await M('Inventory').create({ itemCode: 'TP-1', itemName: 'Tp Crate', stockQty: 1000, unit: 'pcs', unitCost: 10, unitMultiplier: 1, packSize: 1, businessType: 'log' });
  prod = (await call('post', '/api/products', { name: 'Tp Crate', category: 'X', basePrice: 1000, productCode: 'TP-1' })).body.product;
}, 120000);
afterAll(async () => { await stop(); });

it('an On Account sale re-priced lower: what is owed and sales come down by the difference', async () => {
  const o = await sale('On Account');
  const pre = (await call('post', url(o), { prices: [900], preview: true })).body;
  expect(pre).toMatchObject({ success: true, total: 2700, goods: -300, owed: 2700 });
  expect((await call('post', url(o), { prices: [900], reason: 'x' }, admin)).status).toBe(403);
  expect((await call('post', url(o), { prices: [900] })).status).toBe(400);
  const b = await net();
  const r = await call('post', url(o), { prices: [900], tier: 'Wholesale', reason: 'wrong tier' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const d = diff(b, await net());
  expect(d['120000']).toBe(-300);
  expect(Object.values(d).reduce((t, v) => t + v, 0)).toBeCloseTo(0, 2);
  const now = await M('Order').findById(o._id).lean();
  expect([now.total, now.items[0].price, now.priceTier]).toEqual([2700, 900, 'Wholesale']);
  const ar = (await call('get', '/api/finance/ar-outstanding')).body.orders.find((x) => x._id === String(o._id));
  expect(ar?.balance).toBe(2700);
});
it('a cash sale is refused until its payment is on credit', async () => {
  const o = await sale('Cash');
  const r = await call('post', url(o), { prices: [900], preview: true });
  expect(r.status).toBe(409);
  expect(r.body.error).toMatch(/Change payment/);
});
it('a backdated sale paid by GCash: prices changed per product, the difference to the GCash account', async () => {
  const r0 = await call('post', '/api/admin/backdate-sale', { date: '2026-11-10', customerName: 'Bd Gcash', paymentMethod: 'GCash', items: [{ productId: String(prod._id), name: 'Tp Crate', price: 1000, quantity: 2 }, { name: 'Loose Item', price: 50, quantity: 4 }] });
  expect(r0.status, JSON.stringify(r0.body)).toBe(200);
  const o = await M('Order').findOne({ customerName: /bd gcash/i, isBackdated: true }).lean();
  const b = await net();
  const r = await call('post', url(o), { prices: [1100, 50], reason: 'price was 1100' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const d = diff(b, await net());
  expect(d['120000']).toBeUndefined();
  expect(Object.values(d).filter((v) => v > 0)).toEqual([200]);
  expect(Object.values(d).reduce((t, v) => t + v, 0)).toBeCloseTo(0, 2);
  expect((await M('Order').findById(o._id).lean()).total).toBe(Number(o.total) + 200);
});

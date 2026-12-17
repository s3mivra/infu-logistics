// A paid order is on the reports the day it is paid - before its goods are
// handed over - and handing them over later does not count it twice or move
// it to another day. Sent unpaid, or called off before it is given, it is not.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let ctx, app, tok, product;
const auth = (m, p) => request(app)[m](p).set('Authorization', `Bearer ${tok}`);
const M = (n) => mongoose.model(n);
const today = () => new Date().toISOString().slice(0, 10);
const summary = async () => (await auth('get', `/api/reports/sales-summary?start=${today()}&end=${today()}`)).body;
const onReport = async (num) => (await summary()).rows.filter((r) => r.orderNumber === num);

beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'PaidBoss', role: 'superadmin' });
  tok = await loginStaff(app, 'PaidBoss');
  await M('Category').create({ name: 'Goods', department: 'Logistics' });
  product = await M('Product').create({ name: 'Crate', category: 'Goods', basePrice: 250, productCode: 'CRATE' });
  await auth('post', '/api/inventory').send({ itemName: 'Crate', unit: 'pcs', displayUnit: 'pcs', unitMultiplier: 1, stockQty: 100, unitCost: 150, creditAccount: '111000' });
}, 120000);
afterAll(async () => { await ctx.stop(); });

const place = async (who) => (await auth('post', '/api/orders').send({
  table: 'Pickup', paymentMethod: 'Cash', customerName: who,
  items: [{ productId: String(product._id), name: 'Crate', price: 250, quantity: 2 }],
})).body.order;

describe('paid orders are sales from the day they are paid', () => {
  it('Pay & send: on the report at once, once, and still once after hand-over', async () => {
    const o = await place('Ana Reyes');
    expect(await onReport(o.orderNumber)).toHaveLength(0);
    expect((await auth('put', `/api/orders/${o._id}`).send({ status: 'Preparing', paymentMethod: 'Cash' })).status).toBe(200);
    const sent = await M('Order').findById(o._id).lean();
    expect(sent.soldAt).toBeTruthy();
    expect(await onReport(o.orderNumber)).toHaveLength(1);
    expect((await auth('put', `/api/orders/${o._id}`).send({ status: 'Completed' })).status).toBe(200);
    const done = await M('Order').findById(o._id).lean();
    expect(done.status).toBe('Completed');
    expect(String(done.soldAt)).toBe(String(sent.soldAt));
    expect(await onReport(o.orderNumber)).toHaveLength(1);
  });

  it('sent unpaid (collect later) waits for completion as before', async () => {
    const o = await place('Ben Cruz');
    await auth('put', `/api/orders/${o._id}`).send({ status: 'Preparing', paymentMethod: 'Credit' });
    expect((await M('Order').findById(o._id).lean()).soldAt).toBeFalsy();
    expect(await onReport(o.orderNumber)).toHaveLength(0);
  });

  it('paid, then called off before hand-over: off the report', async () => {
    const o = await place('Cora Lim');
    await auth('put', `/api/orders/${o._id}`).send({ status: 'Preparing', paymentMethod: 'Cash' });
    expect(await onReport(o.orderNumber)).toHaveLength(1);
    await auth('put', `/api/orders/${o._id}`).send({ status: 'Cancelled' });
    expect(await onReport(o.orderNumber)).toHaveLength(0);
  });
});

// Merging the same customer recorded twice.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let ctx, app, owner, cashier;
const M = (n) => mongoose.model(n);
beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'MergeOwner', role: 'superadmin' });
  await makeUser({ name: 'MergeStaff', role: 'admin' });
  owner = await loginStaff(app, 'MergeOwner');
  cashier = await loginStaff(app, 'MergeStaff');
}, 120000);
afterAll(async () => { await ctx.stop(); });

const as = (tok, m, p) => request(app)[m](p).set('Authorization', `Bearer ${tok}`);

describe('merging two client accounts', () => {
  it('moves the sales and credit to the account kept, and switches the other off', async () => {
    const dup = await M('ClientAccount').create({ clientCode: 'CUS-1000-A0686', username: '_pos_a0686', password: 'x', name: 'THE COFFEE LAB RESTAURANT AND', source: 'pos', creditBalance: 500, phone: '09170000000' });
    const keep = await M('ClientAccount').create({ clientCode: 'CUS-1000-A0630', username: '_pos_a0630', password: 'x', name: 'THE COFFEE LAB RESTAURANT AND LOUNGE CORPORATION' });
    const sale = (n, extra) => ({ businessType: 'log', orderNumber: n, status: 'Completed', paymentMethod: 'On Account', total: 1000, subtotal: 1000, items: [], ...extra });
    await M('Order').create([
      sale('MG-1', { clientAccountId: String(dup._id), customerName: dup.name }),
      sale('MG-2', { customerName: 'The Coffee Lab Restaurant And' }),   // walk-in sale under the old name
      sale('MG-3', { clientAccountId: String(keep._id), customerName: keep.name }),
    ]);

    expect((await as(cashier, 'post', `/api/clients/${dup._id}/merge-into/${keep._id}`)).status).toBe(403);
    const r = await as(owner, 'post', `/api/clients/${dup._id}/merge-into/${keep._id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.moved).toMatchObject({ sales: 2, creditBalance: 500 });

    const orders = await M('Order').find({ orderNumber: /^MG-/ }).lean();
    expect(orders.every((o) => o.clientAccountId === String(keep._id))).toBe(true);
    expect(new Set(orders.map((o) => o.customerName))).toEqual(new Set([keep.name]));
    const k = await M('ClientAccount').findById(keep._id).lean();
    expect(k).toMatchObject({ creditBalance: 500, phone: '09170000000' });
    const d = await M('ClientAccount').findById(dup._id).lean();
    expect(d).toMatchObject({ isActive: false, creditBalance: 0 });
    expect(String(d.mergedInto)).toBe(String(keep._id));

    // The merged one is gone from the client list, and cannot be merged again.
    const list = await as(owner, 'get', '/api/clients/summary');
    expect(list.body.clients.some((c) => String(c._id) === String(dup._id))).toBe(false);
    expect((await as(owner, 'post', `/api/clients/${dup._id}/merge-into/${keep._id}`)).status).toBe(409);
  });

  it('the login follows whoever has one: a portal account merged into a till-only record keeps signing in', async () => {
    const withLogin = await M('ClientAccount').create({ clientCode: 'CUS-1000-L1', username: 'fabrika', password: 'hashed', name: 'FABRIKA PORTAL', source: 'portal' });
    const noLogin = await M('ClientAccount').create({ clientCode: 'CUS-1000-L2', username: '_pos_l2', password: 'x', name: 'FABRIKA DINING', source: 'pos' });
    const r = await as(owner, 'post', `/api/clients/${withLogin._id}/merge-into/${noLogin._id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const k = await M('ClientAccount').findById(noLogin._id).lean();
    expect(k).toMatchObject({ username: 'fabrika', password: 'hashed', source: 'portal' });
    const d = await M('ClientAccount').findById(withLogin._id).lean();
    expect(d.username).not.toBe('fabrika');
    expect(d.source).toBe('pos');
  });

  it('finds every Walk-in copy of a client and merges them all at once', async () => {
    const real = await M('ClientAccount').create({ clientCode: 'CUS-1000-W1', username: 'dearme2', password: 'h', name: 'DEAR YOU', source: 'portal' });
    const copy = await M('ClientAccount').create({ clientCode: 'CUS-1000-W2', username: '_pos_w2', password: 'x', name: 'Dear  You', source: 'pos' });
    const alone = await M('ClientAccount').create({ clientCode: 'CUS-1000-W3', username: '_pos_w3', password: 'x', name: 'ONLY WALKIN', source: 'pos' });
    await M('Order').create({ businessType: 'log', orderNumber: 'WD-1', status: 'Completed', paymentMethod: 'Credit', total: 500, subtotal: 500, items: [], clientAccountId: String(copy._id), customerName: copy.name });
    expect((await as(cashier, 'get', '/api/clients/walk-in-duplicates')).status).toBe(403);
    const list = await as(owner, 'get', '/api/clients/walk-in-duplicates');
    const mine = list.body.pairs.filter((p) => p.from._id === String(copy._id));
    expect(mine).toHaveLength(1);
    expect(mine[0].into._id).toBe(String(real._id));
    expect(list.body.pairs.some((p) => p.from._id === String(alone._id))).toBe(false);
    const r = await as(owner, 'post', '/api/clients/walk-in-duplicates/merge');
    expect(r.body.success).toBe(true);
    expect(r.body.merged.some((p) => p.from._id === String(copy._id))).toBe(true);
    expect((await M('Order').findOne({ orderNumber: 'WD-1' }).lean()).clientAccountId).toBe(String(real._id));
    expect((await M('ClientAccount').findById(copy._id).lean()).isActive).toBe(false);
    expect((await M('ClientAccount').findById(real._id).lean()).username).toBe('dearme2');
  });
});

// A product a person removed goes live again by itself at the next delivery of
// its stock - but not straight away if it was hidden while it still had stock.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { restoreRestockedProducts } from '../lib/autoRestore.js';

let ctx, app, tok;
const auth = (m, p) => request(app)[m](p).set('Authorization', `Bearer ${tok}`);
const M = (n) => mongoose.model(n);
const linked = async (p, code) => M('Inventory').findOne({ itemCode: code || p.productCode });
const check = () => restoreRestockedProducts({ Product: M('Product'), Inventory: M('Inventory'), resolveLinkedInventory: linked });
const live = async (id) => (await M('Product').findById(id).lean()).isAvailable;

beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'RestockBoss', role: 'superadmin' });
  tok = await loginStaff(app, 'RestockBoss');
}, 120000);
afterAll(async () => { await ctx.stop(); });

const setup = async (code, stock) => {
  const p = await M('Product').create({ name: 'Item ' + code, category: 'Goods', basePrice: 100, productCode: code });
  await M('Inventory').create({ itemName: 'ITEM ' + code, itemCode: code, unit: 'pcs', displayUnit: 'pcs', unitMultiplier: 1, stockQty: stock, unitCost: 50, businessType: 'log' });
  return p;
};

describe('removed products come back on restock', () => {
  it('a product removed while out of stock goes live when stock arrives', async () => {
    const p = await setup('RS1', 0);
    expect((await auth('patch', `/api/products/${p._id}/availability`).send({ isAvailable: false })).status).toBe(200);
    expect(await check()).toEqual([]);
    expect(await live(p._id)).toBe(false);
    await M('Inventory').updateOne({ itemCode: 'RS1' }, { $set: { stockQty: 20 } });
    expect(await check()).toEqual(['ITEM RS1']);
    expect(await live(p._id)).toBe(true);
  });

  it('a product hidden while it still had stock stays hidden until more comes in', async () => {
    const p = await setup('RS2', 10);
    await auth('patch', `/api/products/${p._id}/availability`).send({ isAvailable: false });
    expect(await check()).toEqual([]);
    await M('Inventory').updateOne({ itemCode: 'RS2' }, { $set: { stockQty: 6 } });
    expect(await check()).toEqual([]);
    expect(await live(p._id)).toBe(false);
    await M('Inventory').updateOne({ itemCode: 'RS2' }, { $set: { stockQty: 30 } });
    expect(await check()).toEqual(['ITEM RS2']);
  });

  it('putting it back by hand ends the watch; an archived product never returns', async () => {
    const p = await setup('RS3', 0);
    await auth('patch', `/api/products/${p._id}/availability`).send({ isAvailable: false });
    await auth('patch', `/api/products/${p._id}/availability`).send({ isAvailable: true });
    expect((await M('Product').findById(p._id).lean()).restoreOnRestock).toBe(false);
    const q = await setup('RS4', 0);
    await auth('patch', `/api/products/${q._id}/availability`).send({ isAvailable: false });
    await M('Product').updateOne({ _id: q._id }, { $set: { isArchived: true } });
    await M('Inventory').updateOne({ itemCode: 'RS4' }, { $set: { stockQty: 9 } });
    expect(await check()).toEqual([]);
  });
});

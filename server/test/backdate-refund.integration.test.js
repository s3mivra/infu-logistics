// A backdated sale on a client's account: its items belong to a department this
// business has, and refunding one takes it off what the client owes - never off
// what we owe suppliers ("On Account" is routed to payables for a purchase).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { businessDateStr } from '../lib/businessTime.js';

let app, stop, tok;
const M = (n) => mongoose.model(n);
const post = (p, b) => request(app).post(p).set('Authorization', `Bearer ${tok}`).send(b);

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'BrBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'BrBoss');
  // Wait for every model's collection and indexes: one still being built right
  // after boot fails a transaction with "catalog changes".
  await Promise.all(mongoose.modelNames().map((n) => M(n).init()));
  for (const n of mongoose.modelNames()) await M(n).createCollection().catch(() => {});
}, 120000);
afterAll(async () => { await stop(); });

let n = 0;
const sale = async (paymentMethod = 'On Account', extra = {}) => {
  const date = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const r = await post('/api/admin/backdate-sale', { date, paymentMethod, customerName: `Kynd ${n += 1}`,
    items: [{ name: 'Syrup', price: 100, quantity: 5 }, { name: 'Powder', price: 250, quantity: 2 }], ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return M('Order').findOne({ isBackdated: true }).sort({ _id: -1 }).lean();
};
const creditsOf = async (rx) => (await M('JournalEntry').findOne({ description: rx }).sort({ _id: -1 }).lean()).lines.filter((l) => l.credit > 0);

it('lists its items under Logistics', async () => {
  expect((await sale()).items.map((i) => i.department)).toEqual(['Logistics', 'Logistics']);
});

it('refunding one product comes off Accounts Receivable', async () => {
  const o = await sale();
  const r = await post(`/api/orders/${o._id}/partial-refund`, { items: [{ itemIndex: 1, qty: 2 }], reason: 'wrong', inventoryAction: 'None' });
  expect(r.body, JSON.stringify(r.body)).toMatchObject({ success: true, refundAmount: 500 });
  expect(await creditsOf(/Partial refund/)).toMatchObject([{ accountCode: '120000', credit: 500 }]);
});

it('so does refunding the whole order', async () => {
  const o = await sale();
  const r = await post(`/api/orders/${o._id}/refund`, { reason: 'wrong', refundAmount: 1000, inventoryAction: 'None' });
  expect(r.body.success, JSON.stringify(r.body)).toBe(true);
  expect(await creditsOf(/^Refund for order/)).toMatchObject([{ accountCode: '120000', credit: 1000 }]);
});

// ── voiding on a closed day ─────────────────────────────────────────────────
it('a backdated sale can be voided though its day is locked; a till sale of that day cannot', async () => {
  const o = await sale('GCash');
  const key = businessDateStr(o.createdAt);
  await M('EODRecord').collection.updateOne({ dateString: key }, { $set: { dateString: key, status: 'LOCKED' } }, { upsert: true });
  const r = await post(`/api/orders/${o._id}/void`, { reason: 'Restock' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const live = await sale('GCash');
  await M('Order').collection.updateOne({ _id: live._id }, { $set: { isBackdated: false } });
  expect((await post(`/api/orders/${live._id}/void`, { reason: 'Restock' })).status).toBe(403);
  await M('EODRecord').collection.deleteMany({});
});
it('not while a payment is collected on it', async () => {
  const o = await sale(); const n0 = await M('JournalEntry').countDocuments();
  await M('Order').updateOne({ _id: o._id }, { $push: { arPayments: { amount: 5, paymentMethod: 'Cash' } } });
  expect((await post(`/api/orders/${o._id}/void`, { reason: 'Restock' })).status).toBe(409);
  expect(await M('JournalEntry').countDocuments()).toBe(n0);
});

// ── paid straight into an account ────────────────────────────────────────────
const refund = (o, body) => post(`/api/orders/${o._id}/partial-refund`, { reason: 'wrong', inventoryAction: 'None', ...body });
const saleEntry = (o) => M('JournalEntry').findOne({ description: { $regex: `^Backdated sale: ${o.orderNumber}` } }).lean();
const net = async (rx) => {
  const t = {};
  for (const je of await M('JournalEntry').find({ $or: [{ description: rx }, { reference: rx }] }).lean()) for (const l of je.lines) t[l.accountCode] = Math.round(((t[l.accountCode] || 0) + l.debit - l.credit) * 100) / 100;
  return t;
};

it.each(['Cash', 'GCash', 'Bank Transfer'])('a %s sale is refunded out of the account it went into', async (method) => {
  const o = await sale(method);
  const landed = (await saleEntry(o)).lines.find((l) => l.debit > 0);
  expect((await refund(o, { items: [{ itemIndex: 1, qty: 2 }] })).body.refundAmount).toBe(500);
  expect(await creditsOf(new RegExp(`Partial refund for order ${o.orderNumber}`))).toMatchObject([{ accountCode: landed.accountCode, credit: 500 }]);
});

it('a GCash sale voids out of the e-wallet, not the receivable', async () => {
  const o = await sale('GCash');
  const landed = (await saleEntry(o)).lines.find((l) => l.debit > 0);
  const r = await post(`/api/orders/${o._id}/void`, { reason: 'Restock' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const je = await M('JournalEntry').findOne({ reference: `VOID-${o.orderNumber}` }).lean();
  expect(je.lines.find((l) => l.accountCode === landed.accountCode).credit).toBe(1000);
  expect(je.lines.some((l) => l.accountCode === '120000')).toBe(false);
});

it('a split sale takes down what is owed first, then the part that was paid', async () => {
  const o = await sale('Split', { payments: [{ method: 'GCash', amount: 600 }, { method: 'On Account', amount: 400 }] });
  const wallet = (await saleEntry(o)).lines.find((l) => l.debit === 600).accountCode;
  await refund(o, { items: [{ itemIndex: 1, qty: 2 }] });   // 500: 400 was owed, 100 was paid
  const c = await creditsOf(new RegExp(`Partial refund for order ${o.orderNumber}`));
  expect(c.map((l) => [l.accountCode, l.credit])).toEqual([['120000', 400], [wallet, 100]]);
});

// ── stock ────────────────────────────────────────────────────────────────────
describe('a sale that took no stock', () => {
  let inv, prod, lines;
  beforeAll(async () => {
    inv = await M('Inventory').create({ itemName: 'Bd Widget', itemCode: 'BD-1', stockQty: 50, unit: 'pcs', unitCost: 40, unitMultiplier: 1, packSize: 1 });
    prod = await M('Product').create({ name: 'Bd Widget', productCode: 'BD-1', category: 'X', basePrice: 100, baseRecipe: [{ invId: inv._id, name: 'Bd Widget', qty: 1, unit: 'pcs' }] });
    lines = [{ productId: String(prod._id), productCode: 'BD-1', name: 'Bd Widget', price: 100, quantity: 10 }];
  });
  const stock = async () => (await M('Inventory').findById(inv._id).lean()).stockQty;
  // Its cost is booked just after the sale answers.
  const costed = async () => {
    const o = await sale('Cash', { items: lines });
    for (let i = 0; i < 50 && !((await M('Order').findById(o._id).lean()).costPosted > 0); i++) await new Promise((r) => setTimeout(r, 100));
    const fresh = await M('Order').findById(o._id).lean();
    expect(fresh.costPosted).toBe(400);
    return fresh;
  };
  const held = async (o) => (await M('Order').findById(o._id).lean()).costPosted;

  it('gets none put back by a partial refund; its cost goes back to waiting for a count', async () => {
    const before = await stock(); const o = await costed();
    expect((await refund(o, { items: [{ itemIndex: 0, qty: 4 }], inventoryAction: 'Restock' })).body.success).toBe(true);
    expect(await stock()).toBe(before);
    expect(await net(new RegExp(`Partial refund for order ${o.orderNumber}`))).toMatchObject({ 139000: 160, 510000: -160 });
    expect(await held(o)).toBe(240);
    // The rest, spoiled: the loss is an expense.
    await refund(o, { items: [{ itemIndex: 0, qty: 6 }], inventoryAction: 'Spoilage' });
    expect(await net(new RegExp(`Partial refund for order ${o.orderNumber}`))).toMatchObject({ 139000: 160, 535000: 240, 510000: -400 });
    expect(await held(o)).toBe(0);
    expect(await stock()).toBe(before);
  });
  it('nor by a whole refund, an exchange return or a void', async () => {
    const before = await stock();
    const a = await costed();
    expect((await post(`/api/orders/${a._id}/refund`, { reason: 'x', refundAmount: 1000, inventoryAction: 'Restock' })).body.success).toBe(true);
    expect(await net(new RegExp(`Refund for order ${a.orderNumber}`))).toMatchObject({ 139000: 400, 510000: -400 });
    const b = await costed();
    const ex = await post(`/api/orders/${b._id}/exchange`, { returnItems: [{ itemIndex: 0, qty: 2 }], newItems: [{ productId: String(prod._id), quantity: 1 }], reason: 'x', inventoryAction: 'Restock' });
    expect(ex.status, JSON.stringify(ex.body)).toBe(200);
    expect(await stock()).toBe(before - 1);       // only the replacement left
    const c = await costed();
    expect((await post(`/api/orders/${c._id}/void`, { reason: 'Restock' })).status).toBe(200);
    expect(await stock()).toBe(before - 1);
  });
  it('refund part then void: the books come back to where they were, and no stock moves', async () => {
    const before = await stock();
    for (const action of ['Restock', 'None']) {
      const b0 = await net(/./);
      const o = await costed();
      await refund(o, { items: [{ itemIndex: 0, qty: 4 }], inventoryAction: action });
      const r = await post(`/api/orders/${o._id}/void`, { reason: 'Restock' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const b1 = await net(/./);
      const moved = Object.fromEntries(Object.keys(b1).map((k) => [k, Math.round((b1[k] - (b0[k] || 0)) * 100) / 100]).filter(([, v]) => v));
      // "No change" to stock leaves the refunded goods, and their cost, gone.
      expect(moved).toEqual(action === 'Restock' ? {} : { 139000: -160, 510000: 160 });
      expect(await held(o)).toBe(action === 'Restock' ? 0 : 160);
    }
    expect(await stock()).toBe(before);
  });
  it('but one that did take stock still gets it back', async () => {
    const before = await stock();
    const o = await sale('Cash', { items: lines, affectInventory: true });
    expect(await stock()).toBe(before - 10);
    await refund(o, { items: [{ itemIndex: 0, qty: 4 }], inventoryAction: 'Restock' });
    expect(await stock()).toBe(before - 6);
  });
});

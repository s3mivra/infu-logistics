// A client orders no more than there is, whatever their screen says.
import { it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, staff, client; const M = (x) => mongoose.model(x); const prod = {}; const inv = {};
const call = (m, p, b, t) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const order = (lines, t = client, x = {}) => call('post', '/api/orders', { table: 'Client Order', paymentMethod: 'Cash', customerName: 'Cs', items: lines.map(([k, quantity]) => ({ productId: String(prod[k]._id), name: prod[k].name, price: 100, quantity, selectedAddOns: [] })), ...x }, t);
const seen = async (k, t = client) => (await call('get', '/api/products', undefined, t)).body.products.find((p) => p._id === String(prod[k]._id));
const item = async (k, stockQty, x = {}) => { inv[k] = await M('Inventory').create({ itemCode: `CS-${k}`, itemName: `Cs ${k}`, stockQty, unit: 'pcs', unitCost: 1, unitMultiplier: 1, packSize: 1, businessType: 'log', ...x }); };
const product = async (k, x = {}) => { prod[k] = await M('Product').create({ productCode: `CS-${k}`, name: `Cs ${k}`, category: 'X', basePrice: 100, businessType: 'log', ...x }); };

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'CsBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  staff = await loginStaff(app, 'CsBoss');
  const c = await M('ClientAccount').create({ clientCode: 'CS-C', username: 'csc', name: 'Cs Client', password: 'x', isActive: true, paymentMethod: 'Cash' });
  client = jwt.sign({ _id: String(c._id), clientId: String(c._id), username: 'csc', name: c.name, role: 'client', aud: 'client', paymentMethod: 'Cash' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  await item('ZERO', 0); await product('ZERO'); await item('FOUR', 4); await product('FOUR');
  await item('NEG', -3); await product('NEG'); await item('HELD', 5, { reservedQty: 3 }); await product('HELD');
  await item('KG', 10000, { unit: 'g', unitMultiplier: 1000 }); await product('KG', { baseRecipe: [{ invId: inv.KG._id, name: 'Cs KG', qty: 3000, unit: 'g' }] });
  await product('KG2', { baseRecipe: [{ invId: inv.KG._id, name: 'Cs KG', qty: 1000, unit: 'g' }] });
}, 120000);
afterAll(async () => { await stop(); });
beforeEach(() => M('Order').deleteMany({}));

it('zero (or below) cannot be ordered', async () => {
  for (const k of ['ZERO', 'NEG']) {
    const r = await order([[k, 1]]);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatch(/out of stock/i);
    expect(r.body.stockLimits).toMatchObject([{ productId: String(prod[k]._id), asked: 1, max: 0 }]);
    expect(await seen(k)).toMatchObject({ stockAvailable: false, maxOrder: 0 });
  }
  expect(await M('Order').countDocuments({ placedByClient: true })).toBe(0);
});
it('4 left: 5 is refused and told 4; 4 goes through', async () => {
  expect((await seen('FOUR')).maxOrder).toBe(4);
  const r = await order([['FOUR', 5]]);
  expect([r.status, r.body.stockLimits[0].max]).toEqual([409, 4]);
  expect(r.body.error).toMatch(/only 4 left/i);
  expect((await order([['FOUR', 2], ['FOUR', 3]])).body.stockLimits[0]).toMatchObject({ asked: 3, max: 2 });   // the same one on two lines
  const ok = await order([['FOUR', 4]]);
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
});
it('what is held for others is not for sale', async () => {
  expect((await seen('HELD')).maxOrder).toBe(2);
  expect((await order([['HELD', 3]])).status).toBe(409);
  expect((await order([['HELD', 2]])).status).toBe(200);
  await M('Inventory').updateOne({ _id: inv.HELD._id }, { $set: { reservedQty: 5 } });
  expect(await seen('HELD')).toMatchObject({ stockAvailable: false, maxOrder: 0 });
});
it('counts through the recipe, and products sharing one stock item share what is left', async () => {
  expect([(await seen('KG')).maxOrder, (await seen('KG2')).maxOrder]).toEqual([3, 10]);
  expect((await order([['KG', 4]])).body.stockLimits[0].max).toBe(3);
  expect((await order([['KG', 3], ['KG2', 2]])).body.stockLimits).toMatchObject([{ productId: String(prod.KG2._id), max: 1 }]);
  expect((await order([['KG', 3], ['KG2', 1]])).status).toBe(200);
});
it('the till is not limited by this, and is not sent the number', async () => {
  expect((await order([['ZERO', 2]], staff)).status).toBe(200);
  expect((await seen('FOUR', staff)).maxOrder).toBeUndefined();
});
it('a size, or a name they changed, does not get round it', async () => {
  const r = await call('post', '/api/orders', { table: 'Client Order', paymentMethod: 'Cash', items: [{ productId: String(prod.ZERO._id), name: 'Cs FOUR (Large)', productCode: 'CS-FOUR', price: 100, quantity: 1, selectedAddOns: [] }] }, client);
  expect(r.status, JSON.stringify(r.body)).toBe(409);
});

// ── open orders count ──────────────────────────────────────────────────────
const open = (k, quantity, o = {}) => M('Order').create({ businessType: 'log', orderNumber: `OP-${Math.random()}`, customerName: 'Op', status: 'Pending', paymentMethod: 'Cash', total: 1, items: [{ productId: prod[k]._id, name: prod[k].name, price: 1, quantity }], ...o });
const left = async (k) => (await seen(k)).maxOrder;
it('placed and not paid: counted for a day, and let go when cancelled', async () => {
  expect((await order([['FOUR', 3]])).status).toBe(200);
  expect(await left('FOUR')).toBe(1);
  expect((await order([['FOUR', 2]])).body.stockLimits[0].max).toBe(1);
  expect((await order([['FOUR', 1]])).status).toBe(200);
  expect(await seen('FOUR')).toMatchObject({ maxOrder: 0, stockAvailable: false });
  const all = await M('Order').find({}).lean();
  await M('Order').updateOne({ _id: all[0]._id }, { $set: { status: 'Cancelled' } });
  expect(await left('FOUR')).toBe(3);
  await M('Order').collection.updateOne({ _id: all[1]._id }, { $set: { createdAt: new Date(Date.now() - 25 * 3600000) } });
  expect(await left('FOUR')).toBe(4);
});
it.each([['Preparing', 1], ['Ready', 1], ['Out for Delivery', 1], ['Awaiting Pickup', 1], ['Partially Delivered', 1], ['Completed', 4], ['Cancelled', 4], ['Voided', 4], ['Refunded', 4], ['Parked', 4], ['Reserved', 4]])('%s on credit, a week old: %i left', async (status, n) => {
  await open('FOUR', 3, { status, paymentMethod: 'Credit', createdAt: new Date(Date.now() - 7 * 86400000) });
  expect(await left('FOUR')).toBe(n);
});
it('partly delivered: only what is still to come', async () => {
  await M('Order').create({ businessType: 'log', orderNumber: 'OP-PF', status: 'Partially Fulfilled', total: 1, items: [{ productId: prod.FOUR._id, name: prod.FOUR.name, price: 1, quantity: 5, fulfilledQty: 4 }] });
  expect(await left('FOUR')).toBe(3);
});
it('what an order already holds is not counted twice; a short hold counts the rest', async () => {
  const o = await open('FOUR', 3, { status: 'Preparing' });
  const r = await M('Reservation').create({ businessType: 'log', reservationNumber: 'RSV-CS', orderId: o._id, orderNumber: o.orderNumber, status: 'Open', items: [{ invId: inv.FOUR._id, itemName: 'x', qty: 3, releasedQty: 0 }] });
  await M('Inventory').updateOne({ _id: inv.FOUR._id }, { $set: { reservedQty: 3 } });
  expect(await left('FOUR')).toBe(1);
  await M('Reservation').updateOne({ _id: r._id }, { $set: { 'items.0.qty': 2 } });
  await M('Inventory').updateOne({ _id: inv.FOUR._id }, { $set: { reservedQty: 2 } });
  expect(await left('FOUR')).toBe(1);
  await M('Reservation').deleteMany({}); await M('Inventory').updateOne({ _id: inv.FOUR._id }, { $set: { reservedQty: 0 } });
});
it('counts through recipes, shared between products', async () => {
  await open('KG', 2);
  expect([await left('KG'), await left('KG2')]).toEqual([1, 4]);
});
it('twenty clients at the same moment never get more than there is', async () => {
  const toks = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const c = await M('ClientAccount').create({ clientCode: `CS-T${i}`, username: `cst${i}`, name: `Cs T${i}`, password: 'x', isActive: true, paymentMethod: 'Cash' });
    return jwt.sign({ _id: String(c._id), clientId: String(c._id), username: c.username, name: c.name, role: 'client', aud: 'client', paymentMethod: 'Cash' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  }));
  const rs = await Promise.all(toks.map((t, i) => order([['FOUR', 1]], t, { orderNotes: `n${i}` })));
  expect(await M('Order').countDocuments({})).toBe(4);
  expect(rs.filter((r) => r.status === 200)).toHaveLength(4);
  expect(rs.filter((r) => r.status === 409)).toHaveLength(16);
}, 60000);
it('the till can still sell what is promised', async () => {
  await open('FOUR', 4);
  expect((await order([['FOUR', 4]], staff)).status).toBe(200);
});

// ── the list of what is blocking it ────────────────────────────────────────
const promised = async (t = staff) => (await call('get', '/api/stock/promised', undefined, t)).body;
it('lists each open order by item, with how it stands, and agrees with what clients see', async () => {
  await open('FOUR', 1, { orderNumber: 'PS-1' });
  await open('FOUR', 1, { orderNumber: 'PS-2', status: 'Preparing', paymentMethod: 'Credit' });
  await open('FOUR', 1, { orderNumber: 'PS-3', status: 'Ready', paymentMethod: 'Cash' });
  await open('FOUR', 1, { orderNumber: 'PS-4', status: 'Completed' });
  await open('FOUR', 1, { orderNumber: 'PS-5', createdAt: new Date(Date.now() - 25 * 3600000) });
  await open('KG', 2, { orderNumber: 'PS-6', status: 'Preparing', paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 1 }, { method: 'Credit', amount: 1 }] });
  const { items } = await promised();
  const four = items.find((i) => i.invId === String(inv.FOUR._id));
  expect(four).toMatchObject({ stock: 4, promised: 3, unpaid: 1, sentUnpaid: 1, paid: 1, left: 1 });
  expect(four.left).toBe(await left('FOUR'));
  expect(four.orders.map((o) => [o.orderNumber, o.state, o.qty, !!o.freesAt]).sort()).toEqual([['PS-1', 'unpaid', 1, true], ['PS-2', 'sent unpaid', 1, false], ['PS-3', 'paid', 1, false]]);
  const kg = items.find((i) => i.invId === String(inv.KG._id));
  expect(kg.orders.map((o) => [o.orderNumber, o.state])).toEqual([['PS-6', 'sent unpaid']]);
});
it('changes nothing, is empty with no open orders, and is for staff only', async () => {
  expect((await promised()).items).toEqual([]);
  await open('FOUR', 2);
  const snap = async () => JSON.stringify([await M('Order').find({}).lean(), await M('Inventory').find({}).lean()]);
  const was = await snap(); await promised(); expect(await snap()).toBe(was);
  expect((await call('get', '/api/stock/promised', undefined, client)).status).toBe(403);
  expect((await request(app).get('/api/stock/promised')).status).toBe(401);
});

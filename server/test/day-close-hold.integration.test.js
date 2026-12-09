// Day close leaves sent orders alone, and a paid order that is sent holds its stock.
import { it, expect, beforeAll, afterAll, describe } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { closeDayOrders, putAwayFinished, AUTO_CLOSE_NAME } from '../lib/dayClose.js';
import { paidInFull, paidSome, holdsStock } from '../lib/orderHold.js';

let app, stop, tok, inv, prod; const M = (x) => mongoose.model(x);
const call = (m, p, b) => request(app)[m](p).set('Authorization', `Bearer ${tok}`).send(b);
beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'DcBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'DcBoss');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  inv = await M('Inventory').create({ itemCode: 'DC-1', itemName: 'Dc Can', stockQty: 37700, unit: 'g', unitCost: 1, unitMultiplier: 1000, packSize: 0.377, displayUnit: 'kg', businessType: 'log' });
  prod = (await call('post', '/api/products', { name: 'Dc Can', category: 'X', basePrice: 100, productCode: 'DC-1', baseRecipe: [{ invId: String(inv._id), name: 'Dc Can', qty: 377, packBase: 377, unit: 'g' }] })).body.product;
}, 120000);
afterAll(async () => { await stop(); });
const CAN = 377;
const place = async (qty = 2, extra = {}) => { const r = await call('post', '/api/orders', { customerName: 'Dc Buyer', paymentMethod: 'Cash', items: [{ productId: prod._id, name: 'Dc Can', price: 100, quantity: qty }], ...extra }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.order; };
const put = async (o, b) => { const r = await call('put', `/api/orders/${o._id}`, b); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const reserved = async () => (await M('Inventory').findById(inv._id).lean()).reservedQty || 0;
const holds = (o) => M('Reservation').find({ orderId: o._id }).lean();
// The hold follows the reply; give it a moment.
const settles = async (want) => { for (let i = 0; i < 60 && Math.abs((await reserved()) - want) > 1e-6; i++) await new Promise((r) => setTimeout(r, 50)); await new Promise((r) => setTimeout(r, 120)); expect(await reserved()).toBeCloseTo(want, 4); };

describe('closing the day', () => {
  it('keeps a waiting order with money on it, or with its stock held', async () => {
    const paid = await M('Order').create({ businessType: 'log', orderNumber: 'DK-PAID', status: 'Pending', items: [], total: 9, amountPaid: 4 });
    const dep = await M('Order').create({ businessType: 'log', orderNumber: 'DK-DEP', status: 'Pending', items: [], total: 9, reservationDeposits: [{ amount: 2 }] });
    const held = await M('Order').create({ businessType: 'log', orderNumber: 'DK-HELD', status: 'Pending', items: [], total: 9 });
    await M('Order').create({ businessType: 'log', orderNumber: 'DK-NONE', status: 'Pending', items: [], total: 9 });
    await M('Reservation').create({ businessType: 'log', reservationNumber: 'RSV-DK', orderId: held._id, status: 'Open', items: [], clientName: 'X' });
    await closeDayOrders(M('Order'), { by: AUTO_CLOSE_NAME });
    const now = Object.fromEntries((await M('Order').find({ orderNumber: /^DK-/ }).lean()).map((o) => [o.orderNumber.slice(3), [o.status, o.isArchived]]));
    expect(now).toEqual({ PAID: ['Pending', false], DEP: ['Pending', false], HELD: ['Pending', false], NONE: ['Cancelled', true] });
    expect([paid, dep].map((o) => holdsStock(o.toObject()))).toEqual([true, true]);
    await M('Order').deleteMany({ orderNumber: /^DK-/ }); await M('Reservation').deleteMany({ reservationNumber: 'RSV-DK' });
  });
  it('cancels only what was never paid or sent, archives what is done, carries the rest', async () => {
    const ST = ['Pending', 'Parked', 'Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered', 'Partially Fulfilled', 'Reserved', 'Completed', 'Cancelled', 'Voided', 'Refunded'];
    for (const s of ST) await M('Order').create({ businessType: 'log', orderNumber: `DC-${s}`, status: s, items: [], total: 1, isParked: s === 'Parked' });
    await closeDayOrders(M('Order'), { by: AUTO_CLOSE_NAME });
    const now = Object.fromEntries((await M('Order').find({ orderNumber: /^DC-/ }).lean()).map((o) => [o.orderNumber.slice(3), [o.status, o.isArchived, !!o.autoClosed]]));
    for (const s of ['Pending', 'Parked']) expect(now[s], s).toEqual(['Cancelled', true, true]);
    for (const s of ['Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered', 'Partially Fulfilled', 'Reserved']) expect(now[s], s).toEqual([s, false, false]);
    for (const s of ['Completed', 'Cancelled', 'Voided', 'Refunded']) expect(now[s], s).toEqual([s, true, false]);
    await M('Order').deleteMany({ orderNumber: /^DC-/ });
  });
  it('logistics at midnight: a pending order is never cancelled; only completed and cancelled are put away', async () => {
    for (const st of ['Pending', 'Parked', 'Preparing', 'Completed', 'Cancelled']) await M('Order').create({ businessType: 'log', orderNumber: `DL-${st}`, status: st, items: [], total: 1, isParked: st === 'Parked' });
    await closeDayOrders(M('Order'), { by: AUTO_CLOSE_NAME, keepPending: true });
    const now = Object.fromEntries((await M('Order').find({ orderNumber: /^DL-/ }).lean()).map((o) => [o.orderNumber.slice(3), [o.status, o.isArchived]]));
    expect(now).toEqual({ Pending: ['Pending', false], Parked: ['Parked', false], Preparing: ['Preparing', false], Completed: ['Completed', true], Cancelled: ['Cancelled', true] });
    await M('Order').deleteMany({ orderNumber: /^DL-/ });
  });
  it('through the app: a sent order carries over and is a sale on the day it is completed', async () => {
    const sent = await place(); await put(sent, { status: 'Preparing', paymentMethod: 'Cash' });
    const waiting = await place();
    expect((await call('post', '/api/orders/archive', {})).status).toBe(200);
    const [a, b] = await Promise.all([sent, waiting].map((o) => M('Order').findById(o._id).lean()));
    // Logistics: a pending order is not cancelled by closing the day.
    expect([a.status, a.isArchived, b.status, !!b.autoClosed, b.isArchived]).toEqual(['Preparing', false, 'Pending', false, false]);
    await call('delete', `/api/orders/${waiting._id}`).catch(() => {}); await M('Order').deleteOne({ _id: waiting._id });
    await put(sent, { status: 'Completed' });
    expect((await M('Order').findById(sent._id).lean()).completedAt).toBeTruthy();
    await settles(0);
  });
});

it('paid in full', () => {
  for (const m of ['Cash', 'GCash', 'Bank Transfer', 'Check', 'QR']) expect(paidInFull({ paymentMethod: m }), m).toBe(true);
  for (const m of ['Credit', 'On Account', 'Charge', 'Grab Delivery', 'Foodpanda', 'Split']) expect(paidInFull({ paymentMethod: m }), m).toBe(false);
  const split = (...ms) => ({ paymentMethod: 'Split', payments: ms.map((method) => ({ method, amount: 5 })) });
  expect([paidInFull(split('Cash', 'GCash')), paidInFull(split('Cash', 'Credit'))]).toEqual([true, false]);
  expect(paidInFull({ paymentMethod: 'Cash', isComplimentary: true })).toBe(false);
  expect([paidSome(split('Cash', 'Credit')), paidSome(split('Credit')), paidSome({ paymentMethod: 'Credit' }), paidSome({ paymentMethod: 'Credit', amountPaid: 50 })]).toEqual([true, false, false, true]);
});

describe('the hold', () => {
  it('starts at Pay & send - not before - and completing it takes the stock and lets it go', async () => {
    const o = await place(3); await settles(0);
    await put(o, { status: 'Preparing', paymentMethod: 'GCash' }); await settles(3 * CAN);
    const before = (await M('Inventory').findById(inv._id).lean()).stockQty;
    await put(o, { status: 'Ready' }); await settles(3 * CAN);
    await put(o, { status: 'Completed' }); await settles(0);
    expect((await M('Inventory').findById(inv._id).lean()).stockQty).toBeCloseTo(before - 3 * CAN, 4);
    expect((await holds(o)).map((h) => [h.status, h.auto, h.expiresAt])).toEqual([['Released', true, null]]);
  });
  it('a partly paid order (cash and credit) holds it too', async () => {
    const o = await place(2);
    await put(o, { status: 'Preparing', paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 120 }, { method: 'Credit', amount: 80 }] }); await settles(2 * CAN);
    await put(o, { status: 'Cancelled' }); await settles(0);
  });
  it.each(['Credit', 'On Account'])('an order sent on %s holds nothing', async (m) => {
    const o = await place(); await put(o, { status: 'Preparing', paymentMethod: m }); await settles(0);
    await put(o, { status: 'Cancelled' });
  });
  it('is let go when it is cancelled, sent back, or turned into credit', async () => {
    for (const b of [{ status: 'Cancelled' }, { status: 'Pending' }, { paymentMethod: 'Credit' }]) {
      const o = await place(2); await put(o, { status: 'Preparing', paymentMethod: 'Cash' }); await settles(2 * CAN);
      const r = await call('put', `/api/orders/${o._id}`, b);
      if (r.status === 200) await settles(0); else await put(o, { status: 'Cancelled' });
      await settles(0);
    }
  });
  it('follows a part delivery', async () => {
    const o = await place(5); await put(o, { status: 'Preparing', paymentMethod: 'Cash' }); await settles(5 * CAN);
    const r = await call('post', `/api/orders/${o._id}/partial-fulfill`, { fulfill: [{ index: 0, qty: 2 }], paymentMode: 'full', paymentMethod: 'Cash' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await settles(3 * CAN);
    expect((await call('post', `/api/orders/${o._id}/partial-fulfill`, { fulfill: [{ index: 0, qty: 3 }], paymentMode: 'full', paymentMethod: 'Cash' })).status).toBe(200);
    await settles(0);
  });
  it('nobody else can take what is held; the order it is for can', async () => {
    const left = (await M('Inventory').findById(inv._id).lean()).stockQty;
    const all = Math.floor(left / CAN);
    const a = await place(all); await put(a, { status: 'Preparing', paymentMethod: 'Cash' }); await settles(all * CAN);
    const b = await M('Order').create({ businessType: 'log', orderNumber: 'DC-B', status: 'Preparing', paymentMethod: 'Credit', customerName: 'B', items: [{ productId: prod._id, name: 'Dc Can', price: 100, quantity: 1 }], subtotal: 100, total: 100 });
    expect((await call('put', `/api/orders/${b._id}`, { status: 'Completed' })).status).not.toBe(200);
    await put(a, { status: 'Completed' }); await settles(0);
    await M('Inventory').updateOne({ _id: inv._id }, { $set: { stockQty: left } });
    await M('Order').deleteOne({ _id: b._id });
  });
  it('a short shelf never stops the payment: it holds what there is', async () => {
    await M('Inventory').updateOne({ _id: inv._id }, { $set: { stockQty: 3 * CAN } });
    const o = await M('Order').create({ businessType: 'log', orderNumber: 'DC-S', status: 'Pending', paymentMethod: 'Cash', customerName: 'S', items: [{ productId: prod._id, name: 'Dc Can', price: 100, quantity: 5 }], subtotal: 500, total: 500 });
    await put(o, { status: 'Preparing', paymentMethod: 'Cash' }); await settles(3 * CAN);
    expect((await holds(o))[0].note).toMatch(/Short: .*1131 of 1885/i);
    await put(o, { status: 'Cancelled' }); await settles(0);
    await M('Inventory').updateOne({ _id: inv._id }, { $set: { stockQty: 37700 } });
  });
  it('many changes at once never hold it twice', async () => {
    const o = await place(4);
    await put(o, { status: 'Preparing', paymentMethod: 'Cash' });
    await Promise.all(Array.from({ length: 6 }, (_, i) => call('put', `/api/orders/${o._id}`, { orderNotes: `n${i}` })));
    await settles(4 * CAN);
    expect((await holds(o)).filter((h) => h.status === 'Open')).toHaveLength(1);
    await put(o, { status: 'Cancelled' }); await settles(0);
  });
  it('a hold made by hand for the order is left to them', async () => {
    const c = await M('ClientAccount').create({ clientCode: 'DC-C', username: 'dcc', name: 'Dc Client', password: 'x', isActive: true });
    const o = await place(2, { clientId: String(c._id) });
    const r = await call('post', '/api/reservations', { orderId: o._id, clientId: String(c._id) });
    expect(r.status, JSON.stringify(r.body)).toBe(200); await settles(2 * CAN);
    await put(o, { status: 'Preparing', paymentMethod: 'Cash' }); await settles(2 * CAN);
    expect(await holds(o)).toHaveLength(1);
    await put(o, { status: 'Completed' }); await settles(0);
  });
  it('an order changed outside the app is caught by the sweep', async () => {
    const o = await place(2); await put(o, { status: 'Preparing', paymentMethod: 'Cash' }); await settles(2 * CAN);
    await M('Order').updateOne({ _id: o._id }, { $set: { status: 'Cancelled' } });
    expect((await call('get', '/api/reservations')).status).toBe(200);
    await settles(0);
  });
});

describe('catching up a missed midnight', () => {
  it('puts away finished orders from before today, leaves today\'s and open ones', async () => {
    const yesterday = new Date(Date.now() - 36 * 3600 * 1000);
    const old = await place(1); await M('Order').updateOne({ _id: old._id }, { $set: { status: 'Completed', completedAt: yesterday, isArchived: false } });
    const fresh = await place(1); await M('Order').updateOne({ _id: fresh._id }, { $set: { status: 'Completed', completedAt: new Date(), isArchived: false } });
    const open = await place(1); await M('Order').updateOne({ _id: open._id }, { $set: { status: 'Preparing', isArchived: false }, $currentDate: {} });
    await putAwayFinished(M('Order'), { before: new Date(Date.now() - 12 * 3600 * 1000) });
    const by = async (o) => (await M('Order').findById(o._id).lean()).isArchived;
    expect(await by(old)).toBe(true);
    expect(await by(fresh)).toBe(false);
    expect(await by(open)).toBe(false);
  });
});

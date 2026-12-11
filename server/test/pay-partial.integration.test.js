// Paying part of an order: what is owed must be on the A/R list, as the books have it.
import { it, expect, beforeAll, afterAll, describe } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok, admin, product, n = 0; const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const place = async (qty = 10) => (await call('post', '/api/orders', { customerName: `Kape ${n += 1}`, paymentMethod: 'Cash', items: [{ productId: String(product._id), name: 'Crate', price: 100, quantity: qty }] })).body.order;
const read = (o) => M('Order').findById(o._id).lean();
const onList = async (o) => (await call('get', '/api/finance/ar-outstanding')).body.orders.find((x) => x._id === String(o._id))?.balance ?? 0;
const inBooks = async (o) => { let t = 0; for (const e of await M('JournalEntry').find({ reference: (await read(o)).orderNumber }).lean()) for (const l of e.lines) if (l.accountCode === '120000') t += (l.debit || 0) - (l.credit || 0); return Math.round(t * 100) / 100; };
const batch = async (o, qty, b) => { const r = await call('post', `/api/orders/${o._id}/partial-fulfill`, { fulfill: [{ index: 0, qty }], ...b }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.order; };
const pay = (...p) => ({ paymentMode: 'amount', payments: p.map(([method, amount]) => ({ method, amount, reference: 'R1' })) });
const ties = async (o, owed) => { expect(await inBooks(o)).toBe(owed); expect(await onList(o)).toBe(owed); };

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'PpBoss', role: 'superadmin' }); await makeUser({ name: 'PpAdmin', role: 'admin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'PpBoss'); admin = await loginStaff(app, 'PpAdmin');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  await M('Category').create({ name: 'Goods', department: 'Logistics' });
  product = await M('Product').create({ productCode: 'PP-9', name: 'Crate', category: 'Goods', basePrice: 100 });
}, 120000);
afterAll(async () => { await stop(); });

it('sent to Preparing part paid: nothing booked until completed, then only the credit is owed', async () => {
  const o = await place();
  const r = await call('put', `/api/orders/${o._id}`, { status: 'Preparing', paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 600 }, { method: 'Credit', amount: 400 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await read(o)).status).toBe('Preparing');
  expect(await M('JournalEntry').countDocuments({ reference: o.orderNumber })).toBe(0);
  expect((await call('put', `/api/orders/${o._id}`, { status: 'Completed' })).status).toBe(200);
  await ties(o, 400);
  expect((await read(o)).paymentMethod).toBe('Split');
});
it('sent part paid, then cancelled: nothing is booked or owed', async () => {
  const o = await place();
  await call('put', `/api/orders/${o._id}`, { status: 'Preparing', paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 600 }, { method: 'Credit', amount: 400 }] });
  expect((await call('put', `/api/orders/${o._id}`, { status: 'Cancelled' })).status).toBe(200);
  expect([await inBooks(o), await onList(o)]).toEqual([0, 0]);
});

describe('delivered in batches', () => {
  it.each([
    ['short of the batch', [[10, pay(['Cash', 600])]], 400, 'Split'],
    ['split over two ways', [[10, pay(['Cash', 600], ['Bank Transfer', 400])]], 400, 'Split'],
    ['split with credit', [[10, pay(['Cash', 600], ['Credit', 100])]], 400, 'Split'],
    ['nothing paid', [[10, pay()]], 1000, 'Credit'],
    ['all credit, one way', [[10, { paymentMode: 'partial', paymentMethod: 'Credit' }]], 1000, 'Credit'],
    ['all cash', [[10, pay(['Cash', 1000])]], 0, 'Cash'],
    ['credit first, cash last', [[4, { paymentMode: 'partial', paymentMethod: 'Credit' }], [6, { paymentMode: 'partial', paymentMethod: 'Cash' }]], 400, 'Split'],
    ['cash first, transfer last', [[4, { paymentMode: 'partial', paymentMethod: 'Cash' }], [6, { paymentMode: 'partial', paymentMethod: 'Bank Transfer' }]], 600, 'Split'],
    ['prepaid in full by transfer', [[4, { paymentMode: 'full', paymentMethod: 'Bank Transfer' }], [6, { paymentMode: 'partial', paymentMethod: 'Cash' }]], 1000, null],
  ])('%s', async (_n, rounds, owed, method) => {
    const o = await place(); let last;
    for (const [q, b] of rounds) last = await batch(o, q, b);
    expect(last.status).toBe('Completed');
    await ties(o, owed);
    const saved = await read(o);
    if (method) expect(saved.paymentMethod).toBe(method);
    if (saved.payments.length) expect(saved.payments.reduce((t, p) => t + p.amount, 0)).toBeCloseTo(1000, 2);
  });
  it('the rest dropped: only what was delivered and not paid is owed', async () => {
    const o = await place(); await batch(o, 6, pay(['Cash', 200]));
    expect((await call('post', `/api/orders/${o._id}/drop-remaining`)).status).toBe(200);
    await ties(o, 400);
  });
  it('can then be collected, and leaves the list', async () => {
    const o = await place(); await batch(o, 10, pay(['Cash', 600]));
    const r = await call('post', `/api/orders/${o._id}/settle-ar`, { amount: 400, paymentMethod: 'Cash on Hand', collectedBy: 'X', referenceNumber: 'OR-1', collectionDate: new Date().toISOString().slice(0, 10) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect([await onList(o), (await read(o)).arSettled]).toEqual([0, true]);
  });
  it('void gives everything back', async () => {
    const net = async () => { const t = {}; for (const e of await M('JournalEntry').find({}).lean()) for (const l of e.lines) t[l.accountCode] = Math.round(((t[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0)) * 100) / 100; return Object.fromEntries(Object.entries(t).filter(([, v]) => v)); };
    const was = await net();
    const o = await place(); await batch(o, 10, pay(['Cash', 600]));
    const r = await call('post', `/api/orders/${o._id}/void`, { reason: 'Restock' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await net()).toEqual(was);
  });
});

describe('orders finished before this', () => {
  const old = async (b, method = 'Cash') => { const o = await place(); await batch(o, 10, b); await M('Order').updateOne({ _id: o._id }, { $set: { paymentMethod: method, payments: [], arPaidAmount: 0 }, $unset: { batchPaymentSet: 1 } }); return o; };
  const list = async (t) => call('get', '/api/finance/batch-receivables', undefined, t);
  const mine = async (o) => (await list()).body.rows.find((r) => r._id === String(o._id));
  it('finds one that became Cash, changes nothing by itself, and puts it right once', async () => {
    const o = await old(pay(['Cash', 900], ['GCash', 60]));
    expect([await onList(o), await inBooks(o)]).toEqual([0, 100]);
    expect(await mine(o)).toMatchObject({ shown: 0, owed: 100, parts: [{ method: 'Cash', amount: 900 }, { method: 'GCash', amount: 60 }, { method: 'Credit', amount: 40 }] });
    expect(await onList(o)).toBe(0);
    const entries = await M('JournalEntry').countDocuments();
    expect((await call('post', `/api/finance/batch-receivables/${o._id}`, {})).status).toBe(200);
    await ties(o, 100);
    expect(await M('JournalEntry').countDocuments()).toBe(entries);
    expect(await mine(o)).toBeUndefined();
    expect((await call('post', `/api/finance/batch-receivables/${o._id}`, {})).status).toBe(409);
  });
  it('finds one shown as owing too much', async () => {
    const o = await old(pay(['Bank Transfer', 600], ['Cash', 400]), 'Bank Transfer');
    expect(await mine(o)).toMatchObject({ shown: 1000, owed: 600 });
  });
  it('leaves out ones that match, or have been collected, refunded or voided; superadmin only', async () => {
    const ok = await old(pay(['Cash', 1000]));
    expect(await mine(ok)).toBeUndefined();
    for (const $set of [{ arSettled: true }, { refundedAmount: 5 }, { status: 'Voided' }, { arPayments: [{ amount: 1, paymentMethod: 'Cash' }] }]) { const o = await old(pay(['Cash', 900])); await M('Order').updateOne({ _id: o._id }, { $set }); expect(await mine(o), JSON.stringify($set)).toBeUndefined(); }
    expect((await list(admin)).status).toBe(403);
    expect((await call('post', `/api/finance/batch-receivables/${ok._id}`, {}, admin)).status).toBe(403);
  });
});

describe('Give partial on an order being prepared', () => {
  const cashIn = async (o) => { let t = 0; for (const e of await M('JournalEntry').find({ reference: (await read(o)).orderNumber }).lean()) for (const l of e.lines) if (l.accountCode === '111000') t += (l.debit || 0) - (l.credit || 0); return Math.round(t * 100) / 100; };
  it('paid in cash: 4 now, 6 later - 1,000 cash once, nothing owed', async () => {
    const o = await place(10);
    await call('put', `/api/orders/${o._id}`, { status: 'Preparing', paymentMethod: 'Cash' });
    expect((await batch(o, 4, { paymentMode: 'partial', paymentMethod: 'Cash' })).status).toBe('Partially Fulfilled');
    expect((await batch(o, 6, { paymentMode: 'partial', paymentMethod: 'Cash' })).status).toBe('Completed');
    expect(await cashIn(o)).toBe(1000);
    await ties(o, 0);
  });
  it('split cash and credit, as the button sends it', async () => {
    const o = await place(10);
    await call('put', `/api/orders/${o._id}`, { status: 'Preparing', paymentMethod: 'Split', payments: [{ method: 'Cash', amount: 600 }, { method: 'Credit', amount: 400 }] });
    const r = await call('post', `/api/orders/${o._id}/partial-fulfill`, { fulfill: [{ index: 0, qty: 4 }], paymentMode: 'partial', paymentMethod: 'Split' });
    expect(r.status).toBe(200);
    const r2 = await call('post', `/api/orders/${o._id}/partial-fulfill`, { fulfill: [{ index: 0, qty: 6 }], paymentMode: 'partial', paymentMethod: 'Split' });
    expect(r2.body.order.status).toBe('Completed');
    expect(await cashIn(o)).toBe(600);
    await ties(o, 400);
  });
});

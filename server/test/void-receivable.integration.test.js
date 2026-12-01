// Voiding a row from Accounts Receivable: what it does depends on what the row
// is, and it never leaves money, stock or a collection behind.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { businessDateStr } from '../lib/businessTime.js';

let app, stop, tok, clerk, inv, prod, n = 0;
const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const url = (o) => `/api/orders/${o._id}/void-receivable`;
const DAY = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'ArBoss', role: 'superadmin' });
  await makeUser({ name: 'ArClerk', role: 'cashier' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'ArBoss'); clerk = await loginStaff(app, 'ArClerk');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  inv = await M('Inventory').create({ itemCode: 'AV-1', itemName: 'Av Widget', stockQty: 500, unit: 'pcs', unitCost: 40, unitMultiplier: 1, packSize: 1, businessType: 'log' });
  prod = (await call('post', '/api/products', { name: 'Av Widget', category: 'X', basePrice: 100 })).body.product;
}, 120000);
afterAll(async () => { await stop(); });

const books = async () => {
  const t = {};
  for (const je of await M('JournalEntry').find({}).lean()) for (const l of je.lines) t[l.accountCode] = (t[l.accountCode] || 0) + (l.debit || 0) - (l.credit || 0);
  return t;
};
const moved = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, Math.round(((b[k] || 0) - (a[k] || 0)) * 100) / 100]).filter(([, v]) => v));
const stock = async () => (await M('Inventory').findById(inv._id).lean()).stockQty;
const listed = async (o) => (await call('get', '/api/finance/ar-outstanding')).body;
const isListed = async (o) => JSON.stringify(await listed(o)).includes(o.orderNumber);
const backdated = async (paymentMethod) => {
  const r = await call('post', '/api/admin/backdate-sale', { date: DAY, paymentMethod, customerName: `Memento ${n += 1}`, items: [{ name: 'Thing', price: 100, quantity: 5 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return M('Order').findOne({ isBackdated: true }).sort({ _id: -1 }).lean();
};
const live = async () => {
  const r = await call('post', '/api/orders', { customerName: `Live ${n += 1}`, paymentMethod: 'Credit', items: [{ productId: prod._id, name: 'Av Widget', price: 100, quantity: 5 }] });
  await call('put', `/api/orders/${r.body.order._id}`, { status: 'Completed' });
  return M('Order').findById(r.body.order._id).lean();
};
const opening = () => M('Order').create({ businessType: 'log', orderNumber: `2026-09-${1000 + (n += 1)}`, table: 'Opening balance', customerName: 'Memento Cafe', items: [], subtotal: 4700, total: 4700, status: 'Opening Balance', paymentMethod: 'Credit', isArchived: true, arSettled: false });

it('a credit sale: books and stock come back, the row goes, and the audit says why', async () => {
  const [b, s] = [await books(), await stock()];
  const o = await live();
  expect((await call('get', url(o))).body).toMatchObject({ kind: 'sale', stockBack: true });
  const r = await call('post', url(o), { reason: 'Duplicate of X' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(moved(b, await books())).toEqual({});
  expect(await stock()).toBe(s);
  expect(await isListed(o)).toBe(false);
  expect(await M('Order').findById(o._id).lean()).toMatchObject({ status: 'Voided', voidedBy: 'ArBoss' });
  expect(JSON.stringify(await M('AuditLog').find({ targetReference: String(o._id) }).lean())).toMatch(/Duplicate of X/);
});

it('a backdated sale on account reverses off A/R and touches no stock', async () => {
  const [b, s] = [await books(), await stock()];
  const o = await backdated('On Account');
  expect((await call('get', url(o))).body).toMatchObject({ kind: 'sale', stockBack: false });
  expect((await call('post', url(o), { reason: 'dup' })).status).toBe(200);
  expect(moved(b, await books())).toEqual({});
  expect(await stock()).toBe(s);
});

it('one already paid into the bank says so, and needs to be told the sale is a duplicate', async () => {
  const b = await books();
  const o = await backdated('Bank Transfer');
  const plan = (await call('get', url(o))).body;
  expect(plan.kind).toBe('paid');
  expect(plan.accounts[0]).toMatchObject({ amount: 500 });
  expect(plan.accounts[0].code).toMatch(/^11/);
  expect((await call('post', url(o), { reason: 'clear the list' })).body).toMatchObject({ success: false, needsConfirm: 'paid' });
  expect((await M('Order').findById(o._id).lean()).status).toBe('Completed');
  expect((await call('post', url(o), { reason: 'entered twice', confirmPaid: true })).status).toBe(200);
  expect(moved(b, await books())).toEqual({});
});

it('an opening balance is taken off the list with nothing posted, and can be put back', async () => {
  const o = await opening(); const b = await books();
  expect((await call('get', url(o))).body.kind).toBe('opening');
  expect((await call('post', url(o), { reason: 'dup' })).status).toBe(200);
  expect(moved(b, await books())).toEqual({});
  expect(await isListed(o)).toBe(false);
  expect((await call('post', `/api/orders/${o._id}/unvoid`, {})).status).toBe(200);
  expect((await M('Order').findById(o._id).lean()).status).toBe('Opening Balance');
  expect(moved(b, await books())).toEqual({});
});

it('points at the record it may be a duplicate of', async () => {
  const [a, b] = [await opening(), await opening()];
  expect((await call('get', url(a))).body.twins.map((t) => t.orderNumber)).toContain(b.orderNumber);
  const c = await M('Order').create({ businessType: 'log', orderNumber: 'ODD-1', customerName: 'A.(b) [c]', items: [], total: 9, status: 'Opening Balance', paymentMethod: 'Credit' });
  expect((await call('get', url(c))).status).toBe(200);   // a name with regex characters
});

it('refuses without a reason, the permission, or with money collected on it', async () => {
  const o = await live(); const b = await books();
  expect((await call('post', url(o), { reason: '  ' })).status).toBe(400);
  expect((await call('post', url(o), { reason: 'x' }, clerk)).status).toBe(403);
  expect((await call('get', url(o), undefined, clerk)).status).toBe(403);
  await M('Order').updateOne({ _id: o._id }, { $push: { arPayments: { amount: 100, paymentMethod: 'Cash' } }, $set: { arPaidAmount: 100 } });
  expect((await call('post', url(o), { reason: 'x' })).status).toBe(409);
  const p = await opening();
  await M('Order').updateOne({ _id: p._id }, { $push: { arPayments: { amount: 100, paymentMethod: 'Cash' } } });
  expect((await call('post', url(p), { reason: 'x' })).status).toBe(409);
  expect(moved(b, await books())).toEqual({});
});

it('is the superadmin\'s alone, as is voiding a past or backdated sale; the open day follows the permission', async () => {
  for (const role of ['admin', 'manager', 'cashier']) await makeUser({ name: `Ar_${role}`, role });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  for (const role of ['admin', 'manager', 'cashier']) {
    const t = await loginStaff(app, `Ar_${role}`);
    const today = await live(); const past = await live(); const back = await backdated('On Account'); const open = await opening();
    await M('Order').updateOne({ _id: past._id }, { $set: { isArchived: true } });
    const b = await books(); const s = await stock();
    for (const o of [today, past, back, open]) {
      expect((await call('get', url(o), undefined, t)).status, `${role} sees`).toBe(403);
      expect((await call('post', url(o), { reason: 'x', confirmPaid: true }, t)).status, `${role} A/R`).toBe(403);
    }
    for (const o of [past, back]) expect((await call('post', `/api/orders/${o._id}/void`, { reason: 'Restock' }, t)).status, `${role} past`).toBe(403);
    expect(moved(b, await books())).toEqual({});
    expect(await stock()).toBe(s);
    expect((await call('post', `/api/orders/${today._id}/void`, { reason: 'Restock' }, t)).status, `${role} today`).toBe(role === 'cashier' ? 403 : 200);
    // and the superadmin can
    for (const o of [past, back]) expect((await call('post', `/api/orders/${o._id}/void`, { reason: 'Restock' })).status).toBe(200);
  }
});

it('refunding or exchanging a past or backdated sale is the superadmin\'s alone; the open day follows the permission', async () => {
  const jobs = (o) => [
    ['refund', { reason: 'x', refundAmount: 500, inventoryAction: 'None' }],
    ['partial-refund', { items: [{ itemIndex: 0, qty: 1 }], reason: 'x', inventoryAction: 'Restock' }],
    ['exchange', { returnItems: [{ itemIndex: 0, qty: 1 }], newItems: [{ productId: prod._id, quantity: 1 }], reason: 'x', inventoryAction: 'Restock' }],
  ].map(([route, body]) => [`/api/orders/${o._id}/${route}`, body]);
  // A manager given the refund permission is still refused a past sale.
  await makeUser({ name: 'Ar_refunder', role: 'manager', permissions: ['orders.view', 'orders.manage', 'orders.refund', 'pos.use'] });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  await makeUser({ name: 'Ar_adminR', role: 'admin', permissions: ['orders.view', 'orders.manage', 'orders.refund', 'orders.delete', 'pos.use'] });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  for (const name of ['Ar_adminR', 'Ar_refunder', 'Ar_cashier']) {
    const t = await loginStaff(app, name);
    const past = await live(); const back = await backdated('On Account');
    await M('Order').updateOne({ _id: past._id }, { $set: { isArchived: true } });
    const b = await books(); const s = await stock();
    for (const o of [past, back]) for (const [u, body] of jobs(o)) {
      const r = await call('post', u, body, t);
      expect(r.status, `${name} ${u}`).toBe(403);
      if (name !== 'Ar_cashier') expect(r.body.error).toMatch(/superadmin/);
    }
    expect(moved(b, await books())).toEqual({});
    expect(await stock()).toBe(s);
    for (const [u, body] of jobs(await live()).slice(1)) expect((await call('post', u, body, t)).status, `${name} today ${u}`).toBe(name === 'Ar_cashier' ? 403 : 200);
    for (const [u, body] of jobs(past).slice(1)) expect((await call('post', u, body)).status, `superadmin ${u}`).toBe(200);
    expect((await call('post', ...jobs(back)[0])).status).toBe(200);
  }
  expect((await call('post', '/api/orders/not-an-id/refund', { reason: 'x' }, await loginStaff(app, 'Ar_admin'))).status).not.toBe(200);
});

it('a locked stock count stops one that took stock, not one that took none', async () => {
  const a = await live(); const b = await backdated('On Account');
  for (const o of [a, b]) await M('EODRecord').collection.updateOne({ dateString: businessDateStr(o.createdAt) }, { $set: { dateString: businessDateStr(o.createdAt), status: 'LOCKED' } }, { upsert: true });
  expect((await call('post', url(a), { reason: 'x' })).status).toBe(409);
  expect((await call('post', url(b), { reason: 'x' })).status).toBe(200);
  await M('EODRecord').collection.deleteMany({});
});

it('two people voiding it at once reverse it once', async () => {
  const b = await books(); const o = await backdated('On Account');
  // Different reasons, so it is not the same click answered twice.
  await Promise.all([1, 2].map((i) => call('post', url(o), { reason: `dup ${i}` })));
  expect(await M('JournalEntry').countDocuments({ reference: `VOID-${o.orderNumber}` })).toBe(1);
  expect(moved(b, await books())).toEqual({});
});

it('a closed month is refused', async () => {
  const o = await backdated('On Account');
  await M('ClosedPeriod').create({ year: new Date(o.createdAt).getFullYear(), month: new Date(o.createdAt).getMonth() + 1, closedBy: 'x' });
  expect((await call('post', url(o), { reason: 'x' })).status).toBe(409);
});

const voided = async (q = '') => (await call('get', `/api/finance/ar-voided?q=${encodeURIComponent(q)}`)).body;
it('the Voided list: a misclick of each kind is found there and put back exactly', async () => {
  await M('ClosedPeriod').deleteMany({});
  for (const make of [live, opening, () => backdated('On Account'), () => backdated('Bank Transfer')]) {
    const o = await make(); const [b, s, l] = [await books(), await stock(), await isListed(o)];
    for (let i = 0; i < 2; i++) {   // and again
      expect((await call('post', url(o), { reason: 'misclick', confirmPaid: true })).status).toBe(200);
      const num = (await M('Order').findById(o._id).lean()).orderNumber;
      const row = (await voided(num)).rows.find((r) => String(r._id) === String(o._id));
      expect(String(row.reason).toUpperCase()).toBe('MISCLICK');
      const r = await call('post', `/api/orders/${o._id}/unvoid`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(moved(b, await books())).toEqual({});
      expect(await stock()).toBe(s);
      expect(await isListed(o)).toBe(l);
      expect((await voided(num)).rows.some((x) => String(x._id) === String(o._id))).toBe(false);
    }
  }
});
it('a locked day does not trap the undo of a backdated sale; a closed period does', async () => {
  const o = await backdated('On Account'); const day = new Date((await M('Order').findById(o._id).lean()).createdAt.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  await M('EODRecord').updateOne({ dateString: day }, { $set: { dateString: day, status: 'LOCKED' } }, { upsert: true, strict: false });
  expect((await call('post', url(o), { reason: 'x' })).status).toBe(200);
  expect((await call('post', `/api/orders/${o._id}/unvoid`, {})).status).toBe(200);
  await M('EODRecord').deleteMany({ dateString: day });
  expect((await call('post', url(o), { reason: 'x' })).status).toBe(200);
  const at = (await M('Order').findById(o._id).lean()).createdAt;
  await M('ClosedPeriod').create({ businessType: 'log', year: at.getUTCFullYear(), month: at.getUTCMonth() + 1 });
  expect((await call('post', `/api/orders/${o._id}/unvoid`, {})).status).toBe(423);
  await M('ClosedPeriod').deleteMany({});
});
it('leaves out refunds and what a re-import replaced, and will not bring the latter back', async () => {
  const o = await M('Order').create({ businessType: 'log', orderNumber: 'REPL-1', customerName: 'R', items: [], total: 9, status: 'Voided', voidReason: 'Replaced by a re-import of T-9', paymentMethod: 'Credit' });
  await M('Order').create({ businessType: 'log', orderNumber: 'REPL-2', customerName: 'R', items: [], total: 9, status: 'Voided', voidReason: 'REFUND: x', paymentMethod: 'Credit' });
  expect((await voided('REPL-')).rows).toEqual([]);
  expect((await call('post', `/api/orders/${o._id}/unvoid`, {})).status).toBe(409);
});
it('is the superadmin\'s alone, and a search of any text is safe', async () => {
  expect((await call('get', '/api/finance/ar-voided', undefined, clerk)).status).toBe(403);
  expect((await voided('.*(')).success).toBe(true);
});
it('each A/R row says what it is, where it came from and whose account it is on', async () => {
  const c = await M('ClientAccount').create({ clientCode: 'AV-C', username: 'avc', name: 'Altezza', password: 'x', isActive: true });
  const mk = (orderNumber, o) => M('Order').create({ businessType: 'log', orderNumber, customerName: 'Altezza', status: 'Completed', paymentMethod: 'On Account', total: 10, items: [{ name: 'Syrup', quantity: 2, price: 5 }], ...o });
  await mk('RW-1', { isBackdated: true, importRef: 'T-77', orderNotes: 'Imported - T-77' });
  await mk('RW-2', { clientAccountId: String(c._id) }); await mk('RW-3', { isBackdated: true, clientId: String(c._id) });
  await mk('RW-4', { status: 'Opening Balance', items: [], clientId: String(new mongoose.Types.ObjectId()) });
  const rows = Object.fromEntries((await listed()).orders.map((o) => [o.orderNumber, o]));
  expect(['RW-1', 'RW-2', 'RW-3', 'RW-4'].map((n) => [rows[n].source, rows[n].account?.clientCode ?? null])).toEqual([['Imported', null], ['Till / portal', 'AV-C'], ['Backdated by hand', 'AV-C'], ['Opening balance', null]]);
  expect(rows['RW-1']).toMatchObject({ importRef: 'T-77', items: [{ quantity: 2, price: 5 }] });
});
it('the Voided list for printing has every match, with the account each is on', async () => {
  const c = await M('ClientAccount').create({ clientCode: 'AV-P', username: 'avp', name: 'Printed', password: 'x', isActive: true });
  await M('Order').insertMany(Array.from({ length: 30 }, (_, i) => ({ businessType: 'log', orderNumber: `PV-${i}`, customerName: 'Pv', items: [], total: 1, status: 'Voided', paymentMethod: 'Credit', voidReason: 'Removed from A/R: dup', ...(i ? {} : { clientAccountId: String(c._id) }) })));
  expect((await voided('PV-')).rows).toHaveLength(25);
  const all = (await call('get', '/api/finance/ar-voided?all=1&q=PV-')).body;
  expect([all.rows.length, all.total, all.pages]).toEqual([30, 30, 1]);
  expect(all.rows.map((r) => r.account?.clientCode || null).filter(Boolean)).toEqual(['AV-P']);
});

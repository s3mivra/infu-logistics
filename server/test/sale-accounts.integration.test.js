// Linking already imported sales to their client accounts.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';
import { groupUnlinked } from '../lib/unlinkedSales.js';

let app, stop, tok, admin, kynd, other; const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const list = async () => (await call('get', '/api/sales/unlinked')).body;
const post = (what, b, t) => call('post', `/api/sales/unlinked/${what}`, b, t);
const sale = (orderNumber, o = {}) => M('Order').create({ businessType: 'log', orderNumber, customerName: 'Kynd', status: 'Completed', isBackdated: true, paymentMethod: 'Credit', total: 500, subtotal: 500, items: [{ name: 'Milk', price: 250, quantity: 2 }], createdAt: new Date('2026-03-10T04:00:00Z'), ...o });
let a, b, c;
beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'SaBoss', role: 'superadmin' }); await makeUser({ name: 'SaAdmin', role: 'admin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'SaBoss'); admin = await loginStaff(app, 'SaAdmin');
  const cl = (clientCode, name, o = {}) => M('ClientAccount').create({ clientCode, username: clientCode, name, password: 'x', isActive: true, ...o });
  kynd = await cl('SA-1', 'Kynd', { creditLimit: 1000 }); other = await cl('SA-2', 'Other'); await cl('SA-3', 'Kynd Corp');
  await M('Settings').updateOne({ key: 'creditLimitMode' }, { $set: { value: 'per_client' } }, { upsert: true });
  [a, b, c] = [await sale('SA-A'), await sale('SA-B', { customerName: 'KYND.' }), await sale('SA-C', { paymentMethod: 'Cash', paidAtSale: true })];
  for (const [n, o] of [['SA-W', { customerName: 'Walk-in' }], ['SA-L', { clientAccountId: String(other._id) }], ['SA-N', { isBackdated: false }], ['SA-V', { status: 'Voided' }]]) await sale(n, o);
}, 120000);
afterAll(async () => { await stop(); });
const pick = (orders, client = kynd) => ({ clientId: String(client._id), orderIds: orders.map((o) => String(o._id)) });

it('groups them by name and suggests only an exact match', async () => {
  const g = (await list()).groups;
  expect(g).toHaveLength(1);
  expect(g[0]).toMatchObject({ total: 1500, owed: 1000, suggested: { _id: String(kynd._id) } });
  expect(g[0].near.map((n) => n.clientCode)).toEqual(['SA-3']);
  const two = groupUnlinked([{ customerName: 'Twin', total: 1, owed: 1 }], [{ _id: 1, name: 'Twin' }, { _id: 2, name: 'TWIN' }])[0];
  expect([two.suggested, two.sameName.length]).toEqual([null, 2]);
  expect(groupUnlinked([{ customerName: 'Kynd Inc', total: 1 }], [{ _id: 1, name: 'Kynd' }, { _id: 2, name: 'Kynd Inc', isActive: false }])[0]).toMatchObject({ suggested: null, near: [{ name: 'Kynd' }] });
});
it('is the superadmin\'s alone, and checks what it is given', async () => {
  expect((await call('get', '/api/sales/unlinked', undefined, admin)).status).toBe(403);
  for (const w of ['preview', 'apply', `undo/${a._id}`]) expect((await post(w, pick([a]), admin)).status, w).toBe(403);
  for (const bad of [{}, { clientId: String(kynd._id) }, { orderIds: [String(a._id)] }, { ...pick([a]), clientId: { $ne: 1 } }, { ...pick([a]), orderIds: [{ $ne: 1 }] }]) expect((await post('apply', bad)).status).toBe(400);
});
it('says what it does to the balance and the limit, and changes nothing until applied', async () => {
  await sale('SA-K', { clientAccountId: String(kynd._id), clientId: String(kynd._id), total: 300, createdAt: new Date('2026-03-01T04:00:00Z') });
  const snap = async () => JSON.stringify(await M('Order').find({}).sort({ _id: 1 }).lean());
  const before = await snap();
  expect((await post('preview', pick([a, b, c]))).body).toMatchObject({ before: 300, adds: 1000, after: 1300, limit: 1000, overLimit: true, count: 3 });
  expect((await post('preview', pick([c]))).body).toMatchObject({ adds: 0, after: 300, overLimit: false });
  expect(await snap()).toBe(before);
});
let batch;
it('links only what was ticked, and only the link', async () => {
  const was = await M('Order').findById(a._id).lean();
  const books = () => Promise.all([M('JournalEntry').countDocuments(), M('StockCard').countDocuments()]);
  const n = await books();
  const r = (await post('apply', pick([a, b]))).body;
  expect(r).toMatchObject({ success: true, linked: 2 }); batch = r.batchId;
  const now = await M('Order').findById(a._id).lean();
  const id = String(kynd._id);
  for (const k of ['updatedAt', '__v']) { delete was[k]; delete now[k]; }
  expect(now).toEqual({ ...was, clientId: id, clientAccountId: id, accountLinkBatch: batch });
  expect(await books()).toEqual(n);
  const l = await list();
  expect(l.groups[0].sales.map((s) => s.orderNumber)).toEqual(['SA-C']);
  expect(l.batches[0]).toMatchObject({ linked: 2, clientName: kynd.name });
  expect(await M('AuditLog').countDocuments({ action: /SALES_LINKED_TO_CLIENT/i })).toBe(1);
  expect((await post('apply', pick([a, c]))).status).toBe(409);   // one already has an account: none is linked
  expect((await M('Order').findById(c._id).lean()).clientAccountId || '').toBe('');
});
it('undo puts them back, but not one moved to another account since; and only once', async () => {
  await M('Order').updateOne({ _id: b._id }, { $set: { clientId: String(other._id), clientAccountId: String(other._id) } });
  expect((await post(`undo/${batch}`)).body).toMatchObject({ undone: 1, kept: 1 });
  expect((await M('Order').findById(a._id).lean()).clientAccountId).toBe('');
  expect((await M('Order').findById(b._id).lean()).clientAccountId).toBe(String(other._id));
  expect((await post(`undo/${batch}`)).status).toBe(404);
  expect((await post('undo/x')).status).toBe(404);
});
it('two people applying at once never link a sale twice', async () => {
  const rs = await Promise.all([post('apply', pick([a, c])), post('apply', pick([a, c], other))]);
  expect(rs.reduce((t, r) => t + (r.body.linked || 0), 0)).toBe(2);
});
it('from an A/R row: links any sale on nobody\'s account, never one that has one, and can be undone', async () => {
  const id = String(kynd._id);
  const ar = (o, client = kynd) => ({ ...pick([o], client), from: 'ar' });
  const gone = String(new mongoose.Types.ObjectId());
  const rows = [await sale('AR-1', { isBackdated: false }), await sale('AR-2', { status: 'Opening Balance', isBackdated: false, items: [] }), await sale('AR-3', { clientId: gone, clientAccountId: gone }), await sale('AR-4')];
  expect((await post('apply', pick([rows[0]]))).status).toBe(409);   // the review list is for imported ones only
  expect((await post('apply', ar(rows[0]), admin)).status).toBe(403);
  for (const o of rows) {
    const was = await M('Order').findById(o._id).lean();
    expect((await post('preview', ar(o))).body).toMatchObject({ adds: 500, count: 1 });
    const r = (await post('apply', ar(o))).body;
    expect(r.linked, o.orderNumber).toBe(1);
    const now = await M('Order').findById(o._id).lean();
    expect([now.clientId, now.clientAccountId, now.total, now.status]).toEqual([id, id, was.total, was.status]);
    expect((await post('apply', ar(o, other))).status).toBe(409);
  }
  const taken = await sale('AR-5', { clientId: String(other._id), clientAccountId: gone });
  const done = await sale('AR-6', { status: 'Voided' });
  for (const o of [taken, done]) expect((await post('apply', ar(o))).status).toBe(409);
  const last = (await list()).batches[0];
  expect((await post(`undo/${last._id}`)).body.undone).toBe(1);
  expect((await M('Order').findById(rows[3]._id).lean()).clientAccountId).toBe('');
});
it('moves an A/R row to another client, only the link, and undo puts it back exactly', async () => {
  const [k, t] = [String(kynd._id), String(other._id)];
  const mv = (what, o, to = t, from = k, who) => call('post', `/api/sales/move-account/${what}`, { orderId: String(o._id), clientId: to, fromId: from }, who);
  const ids = async (o) => { const x = await M('Order').findById(o._id).lean(); return [x.clientId || '', x.clientAccountId || '']; };
  const forms = [{ clientId: k, clientAccountId: k }, { clientId: k }, { clientAccountId: k }];
  for (const [i, f] of forms.entries()) {
    const o = await sale(`MV-${i}`, { isBackdated: false, ...f }); const was = await M('Order').findById(o._id).lean();
    const p = (await mv('preview', o)).body;
    expect(p).toMatchObject({ adds: 500, count: 1 }); expect(p.after).toBe(p.before + 500); expect(p.from.after).toBe(p.from.before - 500);
    expect(await M('Order').findById(o._id).lean()).toEqual(was);
    const r = (await mv('apply', o)).body;
    expect(r.success, JSON.stringify(r)).toBe(true);
    expect(await ids(o)).toEqual([t, t]);
    const now = await M('Order').findById(o._id).lean();
    for (const key of ['total', 'status', 'customerName', 'paymentMethod']) expect(now[key]).toEqual(was[key]);
    expect((await mv('apply', o)).status).toBe(409);          // from a client it is no longer with
    expect((await mv('apply', o, t, t)).status).toBe(400);    // to the one it is on
    expect((await post(`undo/${r.batchId}`)).body.undone).toBe(1);
    expect(await ids(o)).toEqual([f.clientId || '', f.clientAccountId || '']);
  }
  expect(await M('AuditLog').countDocuments({ action: /SALE_MOVED_TO_CLIENT/i })).toBe(3);
});
it('will not move one with money on it, settled, voided, or on nobody\'s account; and only the superadmin', async () => {
  const [k, t] = [String(kynd._id), String(other._id)]; const link = { clientId: k, clientAccountId: k };
  const mv = (o, who, b = {}) => call('post', '/api/sales/move-account/apply', { orderId: String(o._id), clientId: t, fromId: k, ...b }, who);
  for (const [i, x] of [{ arPaidAmount: 5, arPayments: [{ amount: 5, paymentMethod: 'Cash' }] }, { arSettled: true }, { status: 'Voided' }, { clientId: '', clientAccountId: '' }].entries()) {
    const o = await sale(`MN-${i}`, { ...link, ...x });
    expect((await mv(o)).status, JSON.stringify(x)).toBe(409);
    expect((await M('Order').findById(o._id).lean()).clientId || '').toBe(x.clientId ?? k);
  }
  const o = await sale('MN-9', link);
  expect((await mv(o, admin)).status).toBe(403);
  const shut = await M('ClientAccount').create({ clientCode: 'SA-X', username: 'sax', name: 'Shut', password: 'x', isActive: false });
  for (const b of [{ clientId: String(shut._id) }, { clientId: { $ne: 1 } }, { orderId: 'x' }, { fromId: undefined }]) expect((await mv(o, tok, b)).status).toBe(400);
  // Two at once: one wins, one batch.
  const third = await M('ClientAccount').create({ clientCode: 'SA-Y', username: 'say', name: 'Third', password: 'x', isActive: true });
  const rs = await Promise.all([mv(o), mv(o, tok, { clientId: String(third._id) })]);
  expect(rs.filter((r) => r.body.success)).toHaveLength(1);
  // Collected since the move: undo leaves it.
  await M('Order').updateOne({ _id: o._id }, { $push: { arPayments: { amount: 5, paymentMethod: 'Cash' } }, $set: { arPaidAmount: 5 } });
  const won = rs.find((r) => r.body.success).body.batchId;
  expect((await post(`undo/${won}`)).body).toMatchObject({ undone: 0, kept: 1 });
});
it('a sale linked here, then moved, then moved back, can still have the link undone', async () => {
  const o = await sale('MB-1');
  const first = (await post('apply', pick([o]))).body.batchId;
  const m = (await call('post', '/api/sales/move-account/apply', { orderId: String(o._id), clientId: String(other._id), fromId: String(kynd._id) })).body.batchId;
  expect((await post(`undo/${m}`)).body.undone).toBe(1);
  expect((await post(`undo/${first}`)).body.undone).toBe(1);
  expect((await M('Order').findById(o._id).lean()).clientAccountId).toBe('');
});
it('the statement of account names sales under the client\'s name on nobody\'s account, and drops them once linked', async () => {
  const z = await M('ClientAccount').create({ clientCode: 'SA-Z', username: 'saz', name: 'Zeta Cafe', password: 'x', isActive: true });
  const s1 = await sale('SA-Z1', { customerName: 'ZETA CAFE', isBackdated: false });
  await sale('SA-Z2', { customerName: 'Zeta Cafe Annex' });
  const soa = async () => (await call('get', `/api/clients/${z._id}/statement?start=2026-01-01&end=2099-01-01`)).body;
  const before = await soa();
  expect(before.unlinked.map((o) => [o.orderNumber, o.owed])).toEqual([['SA-Z1', 500]]);
  expect(before.closingBalance).toBe(0);
  expect((await post('apply', { clientId: String(z._id), orderIds: [String(s1._id)], from: 'ar' })).body.linked).toBe(1);
  const after = await soa();
  expect([after.unlinked.length, after.closingBalance]).toEqual([0, 500]);
});

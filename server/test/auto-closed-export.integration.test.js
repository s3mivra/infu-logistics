// Exporting auto-closed orders, and bringing them back as backdated sales.
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok, admin, client; const M = (x) => mongoose.model(x);
const call = (m, p, b, t = tok) => request(app)[m](p).set('Authorization', `Bearer ${t}`).send(b);
const get = (q = 'start=2026-03-01&end=2026-03-31', t) => call('get', `/api/orders/auto-closed?${q}`, undefined, t);
const order = (orderNumber, o = {}) => M('Order').create({ businessType: 'log', orderNumber, customerName: 'Farmero', status: 'Cancelled', cancelledBy: 'Midnight auto-close', paymentMethod: 'Credit', total: 500, subtotal: 500, items: [{ name: 'Milk', price: 250, quantity: 2 }], createdAt: new Date('2026-03-10T04:00:00Z'), isArchived: true, ...o });
const back = (o, extra = {}) => call('post', '/api/admin/backdate-sale', { date: o.day, customerName: o.customerName, clientId: String(client._id), paymentMethod: 'On Account', importRef: o.orderNumber, items: o.items.map((i) => ({ name: i.name, price: i.price, quantity: i.quantity })), ...extra });

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'AcBoss', role: 'superadmin' }); await makeUser({ name: 'AcAdmin', role: 'admin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'AcBoss'); admin = await loginStaff(app, 'AcAdmin');
  await Promise.all(mongoose.modelNames().map((x) => M(x).init()));
  for (const x of mongoose.modelNames()) await M(x).createCollection().catch(() => {});
  client = await M('ClientAccount').create({ clientCode: 'CUS-AC', username: 'ac', name: 'Farmero', password: 'x', isActive: true });
  await order('AC-OLD', { clientAccountId: String(client._id) });
  await order('AC-NEW', { cancelledBy: 'Someone', autoClosed: true, createdAt: new Date('2026-03-31T15:30:00Z') });
  await order('AC-STAFF', { cancelledBy: 'Maam Anne' });
  await order('AC-CLIENT', { cancelledBy: 'Farmero', cancelledByClient: true });
  await order('AC-LIVE', { status: 'Completed' });
  await order('AC-OUT', { createdAt: new Date('2026-04-01T04:00:00Z') });
  await order('AC-COMP', { isComplimentary: true });
}, 120000);
afterAll(async () => { await stop(); });

it('lists what the midnight close cancelled - past ones too - and nothing a person did', async () => {
  const r = (await get()).body;
  expect(r.orders.map((o) => [o.orderNumber, o.day, o.clientCode])).toEqual([['AC-OLD', '2026-03-10', 'CUS-AC'], ['AC-NEW', '2026-03-31', '']]);
});
it('is the superadmin\'s alone and needs a range', async () => {
  expect((await get(undefined, admin)).status).toBe(403);
  for (const q of ['', 'start=x&end=y', 'start=2026-03-31&end=2026-03-01']) expect((await get(q)).status).toBe(400);
});
it('brought back, it is on the client\'s account on its own day, leaves the export, and cannot come in twice', async () => {
  const o = (await get()).body.orders[0];
  const r = await back(o);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const sale = await M('Order').findOne({ importRef: 'AC-OLD', isBackdated: true }).lean();
  expect(sale).toMatchObject({ clientAccountId: String(client._id), total: 500, status: 'Completed' });
  expect(JSON.stringify((await call('get', `/api/clients/${client._id}/statement?start=2026-03-01&end=2026-03-31`)).body)).toContain(sale.orderNumber);
  const again = (await get()).body;
  expect([again.orders.map((x) => x.orderNumber), again.alreadyBack]).toEqual([['AC-NEW'], 1]);
  expect((await back(o)).status).toBe(409);
  // Voided since, the import still refuses it, so it is not offered again.
  await M('Order').updateOne({ _id: sale._id }, { $set: { status: 'Voided' } });
  expect((await back(o)).status).toBe(409);
  expect((await get()).body.orders.map((x) => x.orderNumber)).not.toContain('AC-OLD');
});
it('one waiting in the review queue keeps its client account', async () => {
  const item = { transNo: 'AC-Q', client: 'Farmero', clientId: String(client._id), date: '2026-03-12', items: [{ name: 'Milk', price: 250, quantity: 2 }] };
  expect((await call('post', '/api/admin/backdate-sale/queue', { items: [item, { ...item, transNo: 'AC-BAD', clientId: 'x' }] })).status).toBe(200);
  const [q, bad] = await Promise.all(['AC-Q', 'AC-BAD'].map((transNo) => mongoose.model('BackdateQueueItem').findOne({ transNo }).lean()));
  expect(bad.clientId).toBe('');
  const r = await call('post', `/api/admin/backdate-sale/queue/${q._id}/save`, { paymentMethod: 'On Account' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await M('Order').findOne({ importRef: 'AC-Q' }).lean()).clientAccountId).toBe(String(client._id));
});
it('marks one entered again for the same customer and amount, and says as what', async () => {
  await order('AC-AGAIN', { createdAt: new Date('2026-03-20T04:00:00Z'), customerName: 'Liblib Kapehan', total: 12090, cancelledBy: 'Midnight auto-close' });
  await order('AC-LATER', { status: 'Completed', isArchived: true, createdAt: new Date('2026-03-21T03:00:00Z'), customerName: 'LIBLIB KAPEHAN', total: 12090, cancelledBy: '' });
  await order('AC-SAMEDIFF', { createdAt: new Date('2026-03-22T04:00:00Z'), customerName: 'Liblib Kapehan', total: 500 });
  await order('AC-VOIDAGAIN', { createdAt: new Date('2026-03-25T04:00:00Z'), customerName: 'Other', total: 70 });
  await order('AC-VOIDED', { status: 'Voided', createdAt: new Date('2026-03-25T08:00:00Z'), customerName: 'Other', total: 70, cancelledBy: '' });
  await order('AC-OLDER', { status: 'Completed', createdAt: new Date('2026-03-01T04:00:00Z'), customerName: 'Third', total: 9, cancelledBy: '' });
  await order('AC-THIRD', { createdAt: new Date('2026-03-15T04:00:00Z'), customerName: 'Third', total: 9 });
  const r = (await get()).body;
  const mine = r.enteredAgain.filter((x) => x.orderNumber.startsWith('AC-') && x.orderNumber !== 'AC-OLD');
  expect(mine.map((x) => ({ ...x, customerName: x.customerName.toUpperCase() }))).toEqual([{ orderNumber: 'AC-AGAIN', customerName: 'LIBLIB KAPEHAN', total: 12090, as: 'AC-LATER', status: 'Completed' }]);
  const by = Object.fromEntries(r.orders.map((o) => [o.orderNumber, o.enteredAgainAs || '']));
  expect([by['AC-AGAIN'], by['AC-SAMEDIFF'], by['AC-VOIDAGAIN'], by['AC-THIRD']]).toEqual(['AC-LATER', '', '', '']);
});

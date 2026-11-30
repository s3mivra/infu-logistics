// A backdated sale on a client's account: its items belong to a department this
// business has, and refunding one takes it off what the client owes - never off
// what we owe suppliers ("On Account" is routed to payables for a purchase).
import { it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, tok;
const M = (n) => mongoose.model(n);
const post = (p, b) => request(app).post(p).set('Authorization', `Bearer ${tok}`).send(b);

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'log' }));
  await makeUser({ name: 'BrBoss', role: 'superadmin' });
  await M('User').updateMany({}, { $set: { tenantId: null } });
  tok = await loginStaff(app, 'BrBoss');
}, 120000);
afterAll(async () => { await stop(); });

let n = 0;
const sale = async (paymentMethod = 'On Account') => {
  const date = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const r = await post('/api/admin/backdate-sale', { date, paymentMethod, customerName: `Kynd ${n += 1}`,
    items: [{ name: 'Syrup', price: 100, quantity: 5 }, { name: 'Powder', price: 250, quantity: 2 }] });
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

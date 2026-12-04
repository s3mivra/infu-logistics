// The phone scanner: a staff screen pairs, the phone's link is checked, scans
// reach the staff screen, and an ended or made-up link is refused.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let ctx, app, staff;
beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'ScanOwner', role: 'superadmin' });
  staff = await loginStaff(app, 'ScanOwner');
}, 120000);
afterAll(async () => { await ctx.stop(); });

describe('phone scanner', () => {
  it('pairs, verifies the link, takes scans, and stops after unpairing', async () => {
    expect((await request(app).post('/api/scanner/pair').send({})).status).toBe(401);
    const p = await request(app).post('/api/scanner/pair').set('Authorization', `Bearer ${staff}`).send({});
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.token).toMatch(/^[a-f0-9]{48}$/);
    const v = await request(app).get(`/api/scanner/link/${p.body.token}`);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.pairedBy).toBeTruthy();
    const s = await request(app).post(`/api/scanner/link/${p.body.token}/scan`).send({ code: 'P10001' });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.code).toBe('P10001');
    expect((await mongoose.model('ScanSession').findById(p.body.id).lean()).scans).toBe(1);
    expect((await request(app).get(`/api/scanner/link/${'a'.repeat(48)}`)).status).toBe(404);
    // Tied to an order: each scan ticks a line off, on the server, for every screen.
    const o = await mongoose.model('Order').create({ orderNumber: 'ORD-SCAN-1', businessType: 'log', status: 'Preparing', total: 10, subtotal: 10, discount: 0,
      items: [{ name: 'MILK', productCode: 'P50013', price: 5, quantity: 2, itemStatus: 'Received' }] });
    expect((await request(app).post(`/api/scanner/${p.body.id}/order`).set('Authorization', `Bearer ${staff}`).send({ orderId: String(o._id) })).status).toBe(200);
    const a1 = await request(app).post(`/api/scanner/link/${p.body.token}/scan`).send({ code: 'p50013' });
    expect(a1.body.result).toMatchObject({ ok: true, done: false });
    await new Promise((r) => setTimeout(r, 10));
    const a2 = await request(app).post(`/api/scanner/link/${p.body.token}/scan`).send({ code: 'P50013' });
    expect(a2.body.result).toMatchObject({ ok: true, done: true });
    expect((await mongoose.model('Order').findById(o._id).lean()).items[0].itemStatus).toBe('Finished');
    expect((await mongoose.model('Order').findById(o._id).lean()).status).toBe('Ready');
    const a3 = await request(app).post(`/api/scanner/link/${p.body.token}/scan`).send({ code: 'P99999' });
    expect(a3.body.result.ok).toBe(false);
    const st = await request(app).get(`/api/pack-check/${o._id}`).set('Authorization', `Bearer ${staff}`);
    expect(st.body.counts).toEqual({ 0: 2 });
    expect(st.body.wrong).toHaveLength(1);
    const adj = await request(app).post(`/api/pack-check/${o._id}/adjust`).set('Authorization', `Bearer ${staff}`).send({ key: '0', delta: -1 });
    expect(adj.body.counts).toEqual({ 0: 1 });
    expect((await mongoose.model('Order').findById(o._id).lean()).items[0].itemStatus).toBe('Preparing');
    expect((await mongoose.model('Order').findById(o._id).lean()).status).toBe('Preparing');
    expect((await request(app).post(`/api/pack-check/${o._id}/adjust`).set('Authorization', `Bearer ${staff}`).send({ reset: true })).body.counts).toEqual({});
    // The phone lists open orders, picks one, and sees its lines and counts.
    const ol = await request(app).get(`/api/scanner/link/${p.body.token}/orders`);
    expect(ol.body.orders.map((x) => x.orderNumber)).toContain('ORD-SCAN-1');
    expect((await request(app).post(`/api/scanner/link/${p.body.token}/order`).send({ orderId: String(o._id) })).status).toBe(200);
    const ck = await request(app).get(`/api/scanner/link/${p.body.token}/check`);
    expect(ck.body.order).toMatchObject({ orderNumber: 'ORD-SCAN-1', lines: [{ name: 'MILK', qty: 2, scanned: 0 }] });
    expect((await request(app).post(`/api/scanner/${p.body.id}/end`).set('Authorization', `Bearer ${staff}`).send({})).status).toBe(200);
    expect((await request(app).post(`/api/scanner/link/${p.body.token}/scan`).send({ code: 'P10001' })).status).toBe(404);
  });
});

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
    expect((await request(app).post(`/api/scanner/${p.body.id}/end`).set('Authorization', `Bearer ${staff}`).send({})).status).toBe(200);
    expect((await request(app).post(`/api/scanner/link/${p.body.token}/scan`).send({ code: 'P10001' })).status).toBe(404);
  });
});

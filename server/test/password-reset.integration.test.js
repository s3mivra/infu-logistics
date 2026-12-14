// Forgot password by email: a one-time, 30-minute link to the email saved in
// Settings. Never for the superadmin; the answer never says whether an
// account exists.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, makeClient, loginStaff, loginClient } from './helpers/harness.js';
import { setMailTransportForTests } from '../lib/mailer.js';

let ctx, app, staffTok, bossTok;
const sent = [];
const as = (m, p, t) => request(app)[m](p).set('Authorization', `Bearer ${t}`);
const tokenFrom = (mail) => (String(mail.text).match(/reset=([a-f0-9]{64})/) || [])[1];

beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'ResetBoss', role: 'superadmin', password: 'boss-pass-1' });
  await makeUser({ name: 'ResetStaff', role: 'cashier', password: 'old-pass-1' });
  await mongoose.model('User').updateMany({}, { $set: { tenantId: null } });
  bossTok = await loginStaff(app, 'ResetBoss', 'boss-pass-1');
  staffTok = await loginStaff(app, 'ResetStaff', 'old-pass-1');
  setMailTransportForTests({ sendMail: async (m) => { sent.push(m); return {}; } });
}, 120000);
afterAll(async () => { setMailTransportForTests(null); await ctx.stop(); });
beforeEach(() => { sent.length = 0; });

describe('the email in Settings', () => {
  it('is saved, checked and kept unique', async () => {
    expect((await as('put', '/api/users/me/email', staffTok).send({ email: 'not-an-email' })).status).toBe(400);
    const ok = await as('put', '/api/users/me/email', staffTok).send({ email: 'Staff@Example.com' });
    expect(ok.body).toMatchObject({ success: true, email: 'staff@example.com' });
    expect((await as('put', '/api/users/me/email', bossTok).send({ email: 'staff@example.com' })).status).toBe(409);
    expect((await as('get', '/api/users/me/email', staffTok)).body).toMatchObject({ email: 'staff@example.com', canReset: true });
    expect((await as('get', '/api/users/me/email', bossTok)).body.canReset).toBe(false);
  });
});

describe('forgot password', () => {
  it('emails a link that sets a new password once', async () => {
    const r = await request(app).post('/api/auth/forgot-password').send({ name: 'resetstaff' });
    expect(r.body.success).toBe(true);
    expect(r.body.message).toContain('s***@example.com');
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('staff@example.com');
    const token = tokenFrom(sent[0]);
    expect(token).toBeTruthy();

    expect((await request(app).post('/api/auth/reset-password').send({ token, password: 'short' })).status).toBe(400);
    const done = await request(app).post('/api/auth/reset-password').send({ token, password: 'new-pass-22' });
    expect(done.body.success, JSON.stringify(done.body)).toBe(true);
    expect((await request(app).post('/api/auth/reset-password').send({ token, password: 'again-pass-3' })).status).toBe(400);   // used up

    const login = await request(app).post('/api/users/login').send({ name: 'ResetStaff', password: 'new-pass-22' });
    expect(login.body.success).toBe(true);
    const old = await request(app).post('/api/users/login').send({ name: 'ResetStaff', password: 'old-pass-1' });
    expect(old.body.success).toBe(false);
  });

  it('says the same and sends nothing for an unknown name or the superadmin', async () => {
    const a = await request(app).post('/api/auth/forgot-password').send({ name: 'nobody-here' });
    await as('put', '/api/users/me/email', bossTok).send({ email: 'boss@example.com' });
    const b = await request(app).post('/api/auth/forgot-password').send({ name: 'ResetBoss' });
    expect(a.body).toEqual(b.body);
    expect(a.body.success).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it('an expired link is refused', async () => {
    await request(app).post('/api/auth/forgot-password').send({ name: 'staff@example.com' });
    const token = tokenFrom(sent[0]);
    await mongoose.model('User').updateOne({ name: 'ResetStaff' }, { $set: { resetTokenExpires: new Date(Date.now() - 1000) } });
    const r = await request(app).post('/api/auth/reset-password').send({ token, password: 'later-pass-9' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/expired/);
  });
});

describe('clients', () => {
  it('get a link to the email from sign-up and can set a new password', async () => {
    await makeClient({ username: 'resetclient', password: 'client-old-1' });
    await mongoose.model('ClientAccount').updateOne({ username: 'resetclient' }, { $set: { email: 'buyer@shop.ph' } });
    const r = await request(app).post('/api/client-auth/forgot-password').send({ name: 'ResetClient' });
    expect(r.body.message).toContain('b***@shop.ph');
    expect(sent[0].to).toBe('buyer@shop.ph');
    expect(String(sent[0].text)).toContain('/client-login?reset=');
    const token = tokenFrom(sent[0]);
    expect((await request(app).post('/api/client-auth/reset-password').send({ token, password: 'client-new-22' })).body.success).toBe(true);
    expect(await loginClient(app, 'resetclient', 'client-new-22')).toBeTruthy();
    expect((await request(app).post('/api/client-auth/login').send({ username: 'resetclient', password: 'client-old-1' })).status).toBe(401);
  });
});

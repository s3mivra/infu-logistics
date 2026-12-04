// "Need help?" from the client portal: staff see it with the client's contact
// details until someone marks it handled.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, makeClient, loginStaff, loginClient } from './helpers/harness.js';

let ctx, app, staff, client;
beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'HelpOwner', role: 'superadmin' });
  await makeClient({ username: 'helpme' });
  await mongoose.model('ClientAccount').updateOne({ username: 'helpme' }, { $set: { name: 'Help Cafe', email: 'cafe@example.com', phone: '09171234567' } });
  staff = await loginStaff(app, 'HelpOwner');
  client = await loginClient(app, 'helpme');
}, 120000);
afterAll(async () => { await ctx.stop(); });

describe('help requests', () => {
  it('a client asks, staff see contact details, pressing again adds to the same request, and handling closes it', async () => {
    const r = await request(app).post('/api/client/help').set('Authorization', `Bearer ${client}`).send({ message: 'Wrong item delivered' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await request(app).post('/api/client/help').set('Authorization', `Bearer ${client}`).send({ message: 'Please call' });
    const l = await request(app).get('/api/help-requests').set('Authorization', `Bearer ${staff}`);
    expect(l.body.requests).toHaveLength(1);
    expect(l.body.requests[0]).toMatchObject({ clientName: 'HELP CAFE', email: 'cafe@example.com', phone: '09171234567', message: 'Wrong item delivered\nPlease call' });
    expect((await request(app).get('/api/client/help').set('Authorization', `Bearer ${client}`)).body.open).toBe(true);
    expect((await request(app).get('/api/help-requests').set('Authorization', `Bearer ${client}`)).status).not.toBe(200);
    const h = await request(app).post(`/api/help-requests/${l.body.requests[0]._id}/handle`).set('Authorization', `Bearer ${staff}`).send({});
    expect(h.status).toBe(200);
    expect((await request(app).get('/api/help-requests').set('Authorization', `Bearer ${staff}`)).body.requests).toHaveLength(0);
    expect((await request(app).post(`/api/help-requests/${l.body.requests[0]._id}/handle`).set('Authorization', `Bearer ${staff}`).send({})).status).toBe(409);
    const hist = await request(app).get('/api/help-requests/history?q=help&status=Handled').set('Authorization', `Bearer ${staff}`);
    expect(hist.body.requests).toHaveLength(1);
    expect(hist.body.requests[0]).toMatchObject({ status: 'Handled', handledBy: expect.any(String) });
    expect((await request(app).get('/api/help-requests/history?q=(').set('Authorization', `Bearer ${staff}`)).status).toBe(200);
  });
});

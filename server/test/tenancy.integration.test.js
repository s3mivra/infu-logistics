// Multi-tenancy Phase 1 integration tests - Tenant model, default-tenant seed +
// tenantId backfill, and superadmin /api/tenants CRUD. Phase 1 is additive and
// non-breaking, so these assert the foundation exists without changing query behavior.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let app, stop, superToken, cashierToken;

beforeAll(async () => {
  ({ app, stop } = await bootApp({ businessType: 'fb', jwtSecret: 'tenancy-test-secret-0123456789' }));
  await makeUser({ name: 'TenantBoss', role: 'superadmin', password: 'pw' });
  await makeUser({ name: 'TenantCashier', role: 'cashier', password: 'pw' });
  superToken = await loginStaff(app, 'TenantBoss', 'pw');
  cashierToken = await loginStaff(app, 'TenantCashier', 'pw');
}, 120000);

afterAll(async () => { await stop(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });

describe('default tenant seed + backfill', () => {
  it('seeds a "default" tenant on boot', async () => {
    const Tenant = mongoose.model('Tenant');
    const def = await Tenant.findOne({ slug: 'default' });
    expect(def).toBeTruthy();
    expect(def.businessType).toBe('fb');
  });
  it('backfills tenantId on new tenant-scoped docs (default)', async () => {
    const Product = mongoose.model('Product');
    const Tenant = mongoose.model('Tenant');
    const def = await Tenant.findOne({ slug: 'default' });
    // A legacy-style doc inserted without tenantId, then backfilled by re-running startup.
    const { insertedId } = await Product.collection.insertOne({ name: 'Legacy', basePrice: 1, businessType: 'fb' });
    const { runStartupTasks } = await import('../server.js');
    await runStartupTasks();
    const p = await Product.collection.findOne({ _id: insertedId });   // not by name: start-up may be putting names in capitals
    expect(String(p.tenantId)).toBe(String(def._id));
  });
});

describe('/api/tenants CRUD (superadmin only)', () => {
  it('cashier is forbidden', async () => {
    const res = await request(app).get('/api/tenants').set(auth(cashierToken));
    expect(res.status).toBe(403);
  });
  it('superadmin lists tenants (incl. default)', async () => {
    const res = await request(app).get('/api/tenants').set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.tenants.some(t => t.slug === 'default')).toBe(true);
  });
  it('creates, updates, and protects/deletes tenants', async () => {
    const create = await request(app).post('/api/tenants').set(auth(superToken))
      .send({ name: 'Branch Two', slug: 'branch-two', businessType: 'fb' });
    expect(create.status).toBe(200);
    const id = create.body.tenant._id;

    const dupe = await request(app).post('/api/tenants').set(auth(superToken))
      .send({ name: 'Dup', slug: 'branch-two' });
    expect(dupe.status).toBe(409);

    const bad = await request(app).post('/api/tenants').set(auth(superToken)).send({ name: 'X' });
    expect(bad.status).toBe(422); // missing slug

    const patch = await request(app).patch(`/api/tenants/${id}`).set(auth(superToken)).send({ isActive: false });
    expect(patch.status).toBe(200);
    expect(patch.body.tenant.isActive).toBe(false);

    const del = await request(app).delete(`/api/tenants/${id}`).set(auth(superToken));
    expect(del.status).toBe(200);
  });
  it('refuses to delete the default tenant', async () => {
    const Tenant = mongoose.model('Tenant');
    const def = await Tenant.findOne({ slug: 'default' });
    const res = await request(app).delete(`/api/tenants/${def._id}`).set(auth(superToken));
    expect(res.status).toBe(400);
  });
});

describe('Phase 2a - tenant identity in the access token', () => {
  it('staff access token carries the user tenantId after backfill', async () => {
    const Tenant = mongoose.model('Tenant');
    const def = await Tenant.findOne({ slug: 'default' });
    // Backfill stamps existing users (incl. TenantBoss) with the default tenant.
    const { runStartupTasks } = await import('../server.js');
    await runStartupTasks();
    const res = await request(app).post('/api/users/login').send({ name: 'TenantBoss', password: 'pw' });
    expect(res.status).toBe(200);
    const payload = JSON.parse(Buffer.from(res.body.token.split('.')[1], 'base64').toString());
    expect(String(payload.tenantId)).toBe(String(def._id));
  });

  it('a newly created user inherits the creator tenant', async () => {
    const Tenant = mongoose.model('Tenant');
    const User = mongoose.model('User');
    const def = await Tenant.findOne({ slug: 'default' });
    const { runStartupTasks } = await import('../server.js');
    await runStartupTasks(); // ensure the creator (TenantBoss) is stamped
    // Re-login to get a token that carries the now-backfilled tenantId.
    const fresh = (await request(app).post('/api/users/login').send({ name: 'TenantBoss', password: 'pw' })).body.token;
    const res = await request(app).post('/api/users').set(auth(fresh))
      .send({ name: 'InheritUser', password: 'secret1', role: 'cashier' });
    expect(res.status).toBe(200);
    const created = await User.findOne({ name: 'InheritUser' });
    expect(String(created.tenantId)).toBe(String(def._id));
  });
});

describe('Phase 2b - per-tenant read scoping: DISABLED (tenantScope is now a no-op)', () => {
  // Phase 2b's premise ("all current data lives on the default tenant, so this
  // is a no-op until >1 tenant exists") didn't hold in practice: the boot
  // migration backfills tenantId onto EXISTING users, but nothing stamps
  // tenantId onto newly-created Orders/Inventory/etc. going forward - those
  // default to null. Once the backfill has run, every staff token carries a
  // tenantId while every fresh order does not, so filtering reads by tenantId
  // silently hid all new data (this was the real-world root cause of "orders
  // not showing up"). Per this project's single-tenant-per-deployment
  // direction, tenantScope now always returns {} - this test asserts that,
  // instead of asserting isolation that no longer applies.
  it('tenant-scoped orders are visible to every staff token regardless of tenantId', async () => {
    const Tenant = mongoose.model('Tenant');
    const Order = mongoose.model('Order');
    const User = mongoose.model('User');
    const def = await Tenant.findOne({ slug: 'default' });
    const tB = await Tenant.create({ name: 'Scope Tenant B', slug: 'scope-b', businessType: 'fb' });

    await Order.create({ orderNumber: 'ORD-SA-1', businessType: 'fb', tenantId: def._id, status: 'Preparing' });
    await Order.create({ orderNumber: 'ORD-SB-1', businessType: 'fb', tenantId: tB._id, status: 'Preparing' });

    await makeUser({ name: 'ScopeA', role: 'cashier', password: 'pw' });
    await User.updateOne({ name: 'ScopeA' }, { $set: { tenantId: def._id } });
    const tokA = (await request(app).post('/api/users/login').send({ name: 'ScopeA', password: 'pw' })).body.token;

    await makeUser({ name: 'ScopeB', role: 'cashier', password: 'pw' });
    await User.updateOne({ name: 'ScopeB' }, { $set: { tenantId: tB._id } });
    const tokB = (await request(app).post('/api/users/login').send({ name: 'ScopeB', password: 'pw' })).body.token;

    // Both tokens see BOTH orders now - no tenant filtering.
    const aNums = (await request(app).get('/api/orders').set(auth(tokA))).body.orders.map(o => o.orderNumber);
    const bNums = (await request(app).get('/api/orders').set(auth(tokB))).body.orders.map(o => o.orderNumber);
    expect(aNums).toContain('ORD-SA-1');  expect(aNums).toContain('ORD-SB-1');
    expect(bNums).toContain('ORD-SA-1');  expect(bNums).toContain('ORD-SB-1');

    await makeUser({ name: 'LegacyNoTenant', role: 'cashier', password: 'pw' });
    const tokL = (await request(app).post('/api/users/login').send({ name: 'LegacyNoTenant', password: 'pw' })).body.token;
    const lNums = (await request(app).get('/api/orders').set(auth(tokL))).body.orders.map(o => o.orderNumber);
    expect(lNums).toContain('ORD-SA-1');  expect(lNums).toContain('ORD-SB-1');
  });

  // Regression for the actual production bug: a real order created through the
  // API (tenantId defaults to null, same as every live order) must be visible
  // to a staff member whose token carries a backfilled tenantId.
  it('regression: a freshly-created order (tenantId null) is visible to a staff token with a backfilled tenantId', async () => {
    const Tenant = mongoose.model('Tenant');
    const User = mongoose.model('User');
    const def = await Tenant.findOne({ slug: 'default' });

    await makeUser({ name: 'BackfilledCashier', role: 'cashier', password: 'pw' });
    await User.updateOne({ name: 'BackfilledCashier' }, { $set: { tenantId: def._id } });
    const tok = (await request(app).post('/api/users/login').send({ name: 'BackfilledCashier', password: 'pw' })).body.token;

    // A real product: a line with nothing behind it is refused for a cashier
    // (only pricing.approve may ring up an off-menu price).
    const regProd = await mongoose.model('Product').create({ name: 'Regression Item', category: 'X', basePrice: 10 });
    const create = await request(app).post('/api/orders').set(auth(tok))
      .send({ items: [{ productId: String(regProd._id), name: 'Regression Item', price: 10, quantity: 1 }], table: 'Takeout', paymentMethod: 'Cash' });
    expect(create.status).toBe(200);

    const list = await request(app).get('/api/orders').set(auth(tok));
    expect(list.body.orders.map(o => o.orderNumber)).toContain(create.body.order.orderNumber);
  });
});

// ── TENANCY HEALTH REPORT ────────────────────────────────────────────────────
// The report and the re-backfill used to name four collections by hand while
// two dozen schemas carry `businessType`, so most mis-stamps were invisible and
// the "Run Re-Backfill" button could not clear what the screen did show. Both
// now derive their model list from the Mongoose registry. These tests seed real
// defects and assert on the behaviour that matters before it is ever pointed at
// production data: what gets counted, what gets stamped, and what is left alone.
describe('tenancy health report', () => {
  // Docs are inserted through .collection so Mongoose defaults do not quietly
  // stamp businessType for us - a defect the report cannot see is not a test.
  const insertRaw = async (model, doc) => mongoose.model(model).collection.insertOne(doc);

  it('scans every collection carrying businessType, not a hardcoded four', async () => {
    const res = await request(app).get('/api/admin/tenancy-report').set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    // The regression this replaces: 4 collections reported as "every doc".
    expect(res.body.scannedCollections).toBeGreaterThan(4);
    expect(res.body.rows.length).toBe(res.body.scannedCollections);
    const scanned = res.body.rows.map(r => r.collection);
    // Collections that were invisible to the old hand-written list.
    for (const name of ['Bill', 'PurchaseOrder', 'StockTransfer']) {
      expect(scanned).toContain(name);
    }
    expect(res.body.currentBusinessType).toBe('fb');
  });

  it('excludes Tenant, whose businessType describes the tenant rather than stamping ownership', async () => {
    const Tenant = mongoose.model('Tenant');
    // A logistics tenant listed on an fb server is correct data. If Tenant were
    // scanned this row would be reported as a mis-stamp forever, and no
    // re-backfill could ever clear it.
    await Tenant.create({ name: 'Partner Logistics', slug: 'partner-log', businessType: 'log' });
    const res = await request(app).get('/api/admin/tenancy-report').set(auth(superToken));
    expect(res.body.rows.map(r => r.collection)).not.toContain('Tenant');
  });

  it('counts unstamped docs as missing and other-deployment docs as wrong', async () => {
    await insertRaw('Bill', { supplierName: 'Unstamped Co', total: 100 });
    await insertRaw('Bill', { supplierName: 'Wrong Tenant Co', total: 100, businessType: 'log' });

    const res = await request(app).get('/api/admin/tenancy-report').set(auth(superToken));
    const bill = res.body.rows.find(r => r.collection === 'Bill');
    expect(bill.missingBusinessType).toBeGreaterThanOrEqual(1);
    expect(bill.otherBusinessType).toBeGreaterThanOrEqual(1);

    expect(res.body.isClean).toBe(false);
    // Flagged is what the UI shows by default, so it must carry the defect.
    expect(res.body.flagged.map(r => r.collection)).toContain('Bill');
    // ...and must never carry a clean collection.
    for (const r of res.body.flagged) {
      expect(r.missingBusinessType + r.otherBusinessType).toBeGreaterThan(0);
    }
  });

  it('re-backfill stamps missing docs but never overwrites a different business type', async () => {
    const Bill = mongoose.model('Bill');
    const run = await request(app).post('/api/admin/tenancy-rebackfill').set(auth(superToken)).send({});
    expect(run.status).toBe(200);
    expect(run.body.success).toBe(true);
    expect(run.body.totalStamped).toBeGreaterThanOrEqual(1);
    expect(run.body.stamped.Bill).toBeGreaterThanOrEqual(1);

    // The previously unstamped doc now carries this deployment's type...
    const fixed = await Bill.collection.findOne({ supplierName: 'Unstamped Co' });
    expect(fixed.businessType).toBe('fb');
    // ...while the foreign-stamped doc is untouched. Overwriting it would be a
    // guess about which deployment the record belongs to, so the report keeps
    // reporting it and a human decides.
    const untouched = await Bill.collection.findOne({ supplierName: 'Wrong Tenant Co' });
    expect(untouched.businessType).toBe('log');

    const after = await request(app).get('/api/admin/tenancy-report').set(auth(superToken));
    const bill = after.body.rows.find(r => r.collection === 'Bill');
    expect(bill.missingBusinessType).toBe(0);
    expect(bill.otherBusinessType).toBeGreaterThanOrEqual(1);
  });

  it('is superadmin-only', async () => {
    const res = await request(app).get('/api/admin/tenancy-report').set(auth(cashierToken));
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

// ── EXPORT SCOPING vs SCHEMA ─────────────────────────────────────────────────
// data-export.js scopes a fixed list of models by `{ businessType }`. If a model
// on that list has no such field in its schema, Mongoose (strictQuery off by
// default in v9) passes the filter straight to MongoDB, it matches nothing, and
// the export returns zero rows while still reporting success - which is how the
// Purchase Orders export came to silently omit every PO.
describe('export scoping matches the schema', () => {
  it('every model data-export scopes by businessType actually declares it', () => {
    // Mirrors the SCOPED set in features/data-export.js.
    const SCOPED = ['Inventory', 'Product', 'Order', 'Category', 'Bill', 'CheckVoucher', 'Advance', 'PurchaseOrder', 'FixedAsset'];
    const missing = SCOPED.filter(name => !mongoose.model(name).schema.path('businessType'));
    expect(missing, `these models are filtered by businessType but do not have the field, so their export returns nothing: ${missing.join(', ')}`).toEqual([]);
  });

  it('regression: the Purchase Orders export returns the POs that exist', async () => {
    const PurchaseOrder = mongoose.model('PurchaseOrder');
    await PurchaseOrder.create({ poNumber: 'PO-EXPORT-1', supplier: 'Export Probe', status: 'Ordered', lines: [] });
    const res = await request(app).get('/api/export/purchaseOrders').set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    // The bug was zero rows alongside success:true.
    expect(res.body.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body.rows)).toContain('PO-EXPORT-1');
  });
});

// Tier-scoped quantity breaks - the counterpart to Product.clientBulkBreaks
// (one named client) and Product.bulkBreaks (any buyer): "anyone tagged into
// the Kape Sinukuan Price tier who orders 20+ of this product pays ₱550 each."
// Lives on the PriceTier itself (productBulkBreaks), so every client in that
// tier gets it, not just one.
import { businessDateStr } from '../lib/businessTime.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { bootApp, makeUser, loginStaff } from './helpers/harness.js';

let ctx, app, superTok, staffTok, _cat;
const auth = (m, p, t) => request(app)[m](p).set('Authorization', `Bearer ${t}`);

beforeAll(async () => {
  ctx = await bootApp({ businessType: 'log' });
  app = ctx.app;
  await makeUser({ name: 'tbbSuper', role: 'superadmin' });
  await makeUser({ name: 'tbbStaff', role: 'staff' });
  await makeUser({ name: 'tbbMgr', role: 'manager' });
  superTok = await loginStaff(app, 'tbbSuper');
  staffTok = await loginStaff(app, 'tbbStaff');
  _cat = await mongoose.model('Category').create({ name: 'TbbCat', department: 'Logistics' });
}, 120000);

afterAll(async () => { await ctx.stop(); });

async function tierWithBreak({ tierName, flatPrice, minQty, breakPrice }) {
  const tier = await mongoose.model('PriceTier').create({
    name: tierName, pricingMode: 'per_product', percent: 0,
  });
  const client = await mongoose.model('ClientAccount').create({
    clientCode: `TBB-${tierName}`, username: `tbb_${tierName.toLowerCase()}`, name: `TBB ${tierName}`,
    password: 'x', paymentMethod: 'Cash', isActive: true, segments: [tierName],
  });
  const prod = await mongoose.model('Product').create({
    name: `TBB Product ${tierName}`, category: 'TbbCat', basePrice: 1000,
  });
  const prices = flatPrice != null ? [{ productId: prod._id, price: flatPrice }] : [];
  const bulkBreaks = minQty != null ? [{ productId: prod._id, minQty, price: breakPrice }] : [];
  await auth('put', `/api/price-tiers/${tier._id}/products`, superTok).send({ prices, bulkBreaks });
  return { tier, client, prod };
}

describe('PUT /api/price-tiers/:id/products with bulkBreaks', () => {
  it('stores breaks independently of the flat price list', async () => {
    const { tier } = await tierWithBreak({ tierName: 'TierA', flatPrice: 900, minQty: 20, breakPrice: 700 });
    const saved = await mongoose.model('PriceTier').findById(tier._id).lean();
    expect(saved.productPrices).toHaveLength(1);
    expect(saved.productBulkBreaks).toHaveLength(1);
    expect(saved.productBulkBreaks[0].minQty).toBe(20);
    expect(saved.productBulkBreaks[0].price).toBe(700);
  });

  it('omitting bulkBreaks from the request leaves existing breaks untouched', async () => {
    const { tier, prod } = await tierWithBreak({ tierName: 'TierB', flatPrice: 900, minQty: 20, breakPrice: 700 });
    // A plain flat-price-only save, as most edits will be.
    await auth('put', `/api/price-tiers/${tier._id}/products`, superTok)
      .send({ prices: [{ productId: prod._id, price: 850 }] });
    const saved = await mongoose.model('PriceTier').findById(tier._id).lean();
    expect(saved.productPrices[0].price).toBe(850);
    expect(saved.productBulkBreaks).toHaveLength(1); // still there
  });

  it('regression: adding a break via bulkBreaks-only (no prices key) must NOT wipe the existing flat price', async () => {
    // This is exactly what the Pricing Control UI's "append" button sends -
    // saveTierBulkBreaks() only ever includes `bulkBreaks` in the body, never
    // `prices`. Before the fix, `prices` defaulted to [] whenever it was
    // omitted (unlike `bulkBreaks`, which stayed untouched when omitted), so
    // a break-only save silently cleared every flat price this tier had.
    const { tier, prod } = await tierWithBreak({ tierName: 'TierBulkOnly', flatPrice: 780, minQty: null, breakPrice: null });
    const saved0 = await mongoose.model('PriceTier').findById(tier._id).lean();
    expect(saved0.productPrices).toHaveLength(1);
    expect(saved0.productPrices[0].price).toBe(780);

    // Add a quantity break the way the UI actually does it - bulkBreaks only.
    const res = await auth('put', `/api/price-tiers/${tier._id}/products`, superTok)
      .send({ bulkBreaks: [{ productId: prod._id, minQty: 20, price: 550 }] });
    expect(res.status).toBe(200);

    const saved = await mongoose.model('PriceTier').findById(tier._id).lean();
    expect(saved.productPrices).toHaveLength(1);        // flat price still there
    expect(saved.productPrices[0].price).toBe(780);       // unchanged
    expect(saved.productBulkBreaks).toHaveLength(1);
    expect(saved.productBulkBreaks[0].minQty).toBe(20);
    expect(saved.productBulkBreaks[0].price).toBe(550);
  });

  it('rejects a break with a non-positive minQty or a negative price', async () => {
    const tier = await mongoose.model('PriceTier').create({ name: 'TierC', pricingMode: 'per_product' });
    const prod = await mongoose.model('Product').create({ name: 'TBB Reject Product', category: 'TbbCat', basePrice: 100 });
    const res = await auth('put', `/api/price-tiers/${tier._id}/products`, superTok)
      .send({ bulkBreaks: [{ productId: prod._id, minQty: 0, price: 90 }, { productId: prod._id, minQty: 10, price: -5 }] });
    expect(res.status).toBe(200);
    const saved = await mongoose.model('PriceTier').findById(tier._id).lean();
    expect(saved.productBulkBreaks).toHaveLength(0); // both rows silently dropped, not stored
  });
});

describe('GET /api/price-tiers/pricing-table', () => {
  it('exposes bulkBreaks per tier, and the flat "prices" map never reflects one (no cart quantity yet)', async () => {
    const { prod } = await tierWithBreak({ tierName: 'TierD', flatPrice: 900, minQty: 20, breakPrice: 700 });
    const res = await auth('get', '/api/price-tiers/pricing-table', superTok);
    const tierRow = res.body.tiers.find(t => t.name === 'TierD');
    expect(tierRow.prices[String(prod._id)]).toBe(900);            // the flat rate, not the break
    expect(tierRow.bulkBreaks).toEqual([{ productId: String(prod._id), minQty: 20, price: 700 }]);
  });
});

describe('order-time resolution: the break only applies once the tier AND the quantity both qualify', () => {
  it('a buyer in the tier who orders enough gets the break price, not the flat one', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierE', flatPrice: 900, minQty: 20, breakPrice: 700 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 20 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    expect(res.status).toBe(200);
    // 20 * 700 = 14000, not 20 * 900 = 18000.
    expect(res.body.order.total).toBeCloseTo(14000, 2);
  });

  it('below the quantity threshold, the tier\'s flat rate applies instead', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierF', flatPrice: 900, minQty: 20, breakPrice: 700 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 5 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    expect(res.status).toBe(200);
    // 5 * 900 = 4500, the flat tier rate - the break needs 20+.
    expect(res.body.order.total).toBeCloseTo(4500, 2);
  });

  it('a buyer NOT in the tier never sees the break, even at the qualifying quantity', async () => {
    const { prod } = await tierWithBreak({ tierName: 'TierG', flatPrice: 900, minQty: 20, breakPrice: 700 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 20 }],
      table: 'Takeout', paymentMethod: 'Cash', // no clientAccountId at all
    });
    expect(res.status).toBe(200);
    // Full list price - nobody outside the tier gets either rate.
    expect(res.body.order.total).toBeCloseTo(20000, 2);
  });

  it('a break with no flat tier price still applies once quantity qualifies', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierH', flatPrice: null, minQty: 15, breakPrice: 800 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 15 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    expect(res.status).toBe(200);
    expect(res.body.order.total).toBeCloseTo(12000, 2); // 15 * 800
  });

  it('the better of the tier flat rate and the qualifying break wins, never stacked', async () => {
    // Flat rate (900) happens to already beat the break (950) at this quantity -
    // the buyer should get 900, not some combination of the two.
    const { client, prod } = await tierWithBreak({ tierName: 'TierI', flatPrice: 900, minQty: 20, breakPrice: 950 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 25 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    expect(res.status).toBe(200);
    expect(res.body.order.total).toBeCloseTo(22500, 2); // 25 * 900, the better rate
  });
});

// A tier priced ABOVE list (list ₱1000, this tier ₱1150) used to fall back to
// list, because tier pricing only ever worked as a discount. It is now the
// buyer's unit price, with no negative "discount".
describe('a tier priced above the list price', () => {
  it('the POS is shown the tier price for that client', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierUp1', flatPrice: 1150 });
    const r = await auth('get', `/api/products?onBehalfClientId=${client._id}`, staffTok);
    const p = r.body.products.find(x => String(x._id) === String(prod._id));
    expect(p.buyerUnitPrice).toBe(1150);
    expect(p.effectiveDiscountPercent).toBe(0);
  });

  it('a POS sale to that client is charged the tier price, with no discount', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierUp2', flatPrice: 1150 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1150, quantity: 2 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order.total).toBeCloseTo(2300, 2);
    expect(res.body.order.items[0].discountPercent || 0).toBe(0);
  });

  it('the client ordering for themselves is charged it too, whatever the page sent', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierUp3', flatPrice: 1150 });
    const bcrypt = (await import('bcrypt')).default;
    await mongoose.model('ClientAccount').updateOne({ _id: client._id }, { $set: { password: await bcrypt.hash('pw', 4) } });
    const login = await request(app).post('/api/client-auth/login').send({ username: client.username, password: 'pw' });
    const ctok = login.body.token || login.body.accessToken;
    expect(ctok, JSON.stringify(login.body)).toBeTruthy();
    const res = await request(app).post('/api/orders').set('Authorization', `Bearer ${ctok}`).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 1 }],
      table: 'Pickup', paymentMethod: 'Cash',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order.total).toBeCloseTo(1150, 2);
  });

  it('a buyer not in the tier still pays list', async () => {
    const { prod } = await tierWithBreak({ tierName: 'TierUp4', flatPrice: 1150 });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 1 }],
      table: 'Takeout', paymentMethod: 'Cash',
    });
    expect(res.body.order.total).toBeCloseTo(1000, 2);
  });
});

// ₱1400 on a ₱1800 list is 22.2222% off - applied back to list that is
// ₱1399.9964 a unit, so a line of several came out a few centavos off. The
// set price is now charged exactly.
describe('a tier price below list is charged exactly', () => {
  it('no stray centavos', async () => {
    const tier = await mongoose.model('PriceTier').create({ name: 'TierExact', pricingMode: 'per_product', percent: 0 });
    const client = await mongoose.model('ClientAccount').create({
      clientCode: 'TBB-EXACT', username: 'tbb_exact', name: 'TBB EXACT', password: 'x', paymentMethod: 'Cash', isActive: true, segments: ['TierExact'],
    });
    const prod = await mongoose.model('Product').create({ name: 'TBB Exact Product', category: 'TbbCat', basePrice: 1800 });
    await auth('put', `/api/price-tiers/${tier._id}/products`, superTok).send({ prices: [{ productId: prod._id, price: 1400 }] });
    const res = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1800, quantity: 7 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order.total).toBe(9800);
    expect(res.body.order.items[0].price).toBe(1400);
    expect(res.body.order.items[0].productDiscountPercent || 0).toBe(0);
  });
});

describe('amending a tier-priced order', () => {
  it('a changed quantity keeps the exact tier price', async () => {
    const tier = await mongoose.model('PriceTier').create({ name: 'TierAmend', pricingMode: 'per_product', percent: 0 });
    const client = await mongoose.model('ClientAccount').create({
      clientCode: 'TBB-AMEND', username: 'tbb_amend', name: 'TBB AMEND', password: 'x', paymentMethod: 'Cash', isActive: true, segments: ['TierAmend'],
    });
    const prod = await mongoose.model('Product').create({ name: 'TBB Amend Product', category: 'TbbCat', basePrice: 1800 });
    await auth('put', `/api/price-tiers/${tier._id}/products`, superTok).send({ prices: [{ productId: prod._id, price: 1400 }] });
    const placed = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1400, quantity: 2 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    const mgrTok = await loginStaff(app, 'tbbMgr');
    const r = await auth('post', `/api/orders/${placed.body.order._id}/amend`, mgrTok).send({ changes: [{ index: 0, quantity: 7 }], reason: 'more' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const o = await mongoose.model('Order').findById(placed.body.order._id).lean();
    expect(o.items[0].price).toBe(1400);
    expect(o.items[0].productDiscountPercent || 0).toBe(0);
    expect(o.total).toBe(9800);
  });
});

describe('who may change tier prices', () => {
  it('someone who may approve price changes can set tier prices and the percent, not rename', async () => {
    await makeUser({ name: 'tbbPricer', role: 'staff', permissions: ['orders.view', 'products.view', 'pricing.approve'] });
    const t = await loginStaff(app, 'tbbPricer');
    const tier = await mongoose.model('PriceTier').create({ name: 'TierPerm', pricingMode: 'per_product', percent: 0 });
    const prod = await mongoose.model('Product').create({ name: 'TBB Perm Product', category: 'TbbCat', basePrice: 500 });
    const r1 = await auth('put', `/api/price-tiers/${tier._id}/products`, t).send({ prices: [{ productId: prod._id, price: 450 }] });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect((await auth('put', `/api/price-tiers/${tier._id}`, t).send({ percent: 10 })).status).toBe(200);
    expect((await auth('put', `/api/price-tiers/${tier._id}`, t).send({ name: 'Renamed' })).status).toBe(403);
    expect((await mongoose.model('PriceTier').findById(tier._id).lean()).name).toBe('TierPerm');
  });

  it('without that permission, no', async () => {
    const tier = await mongoose.model('PriceTier').create({ name: 'TierPerm2', pricingMode: 'per_product', percent: 0 });
    expect((await auth('put', `/api/price-tiers/${tier._id}/products`, staffTok).send({ prices: [] })).status).toBe(403);
  });
});

describe('the daily sales report shows SRP beside the price after discount', () => {
  it('a tier client: SRP and its tier price; a regular sale: both the SRP', async () => {
    const { client, prod } = await tierWithBreak({ tierName: 'TierRpt', flatPrice: 900 });
    const tierSale = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 900, quantity: 2 }],
      table: 'Takeout', paymentMethod: 'Cash', clientAccountId: String(client._id),
    });
    const plainSale = await auth('post', '/api/orders', staffTok).send({
      items: [{ productId: String(prod._id), name: prod.name, price: 1000, quantity: 1 }],
      table: 'Takeout', paymentMethod: 'Cash',
    });
    for (const o of [tierSale, plainSale]) await auth('put', `/api/orders/${o.body.order._id}`, superTok).send({ status: 'Completed' });

    const today = businessDateStr();
    const r = await auth('get', `/api/reports/sales-line-items?start=${today}&end=${today}`, superTok);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const tierRow = r.body.rows.find(x => x.orderNumber === tierSale.body.order.orderNumber);
    const plainRow = r.body.rows.find(x => x.orderNumber === plainSale.body.order.orderNumber);
    expect(tierRow).toMatchObject({ srp: 1000, unitAfterDiscount: 900, netSales: 1800 });
    expect(plainRow).toMatchObject({ srp: 1000, unitAfterDiscount: 1000, netSales: 1000 });
  });
});

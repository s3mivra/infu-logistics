// What a client may order from the portal: no more than is on the shelf and not held
// for someone else. Staff orders too (logistics), except an offline sale sent late.
import { wantedStock, paidInFull } from './orderHold.js';

// Sent: promised, until completed or cancelled. Placed and not paid: for a day.
export const PROMISED = ['Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered', 'Partially Fulfilled'];
export const UNPAID_HOURS = 24;

export const freeStock = (inv) => Math.max(0, (Number(inv?.stockQty) || 0) - (Number(inv?.reservedQty) || 0));
export const maxUnits = (free, per) => (per > 0 ? Math.max(0, Math.floor(free / per + 1e-9)) : Infinity);

// Line by line: how many of each can be had, lines sharing a stock item taking from
// the same pile in order. Returns only the lines that ask for too many.
export async function overStock(items, lookups, taken = new Map()) {
  const left = new Map(); const over = [];
  for (const [index, it] of items.entries()) {
    const qty = Number(it.quantity) || 0;
    const need = new Map();
    for (const w of await wantedStock({ items: [{ ...it, quantity: 1, fulfilledQty: 0 }] }, lookups)) {
      const id = String(w.invId);
      need.set(id, (need.get(id) || 0) + w.qty);
      if (!left.has(id)) left.set(id, Math.max(0, freeStock(await lookups.inventoryOf(id)) - (taken.get(id) || 0)));
    }
    const max = Math.min(qty, ...[...need].map(([id, per]) => maxUnits(left.get(id), per)));
    for (const [id, per] of need) left.set(id, left.get(id) - per * max);
    if (max < qty) over.push({ index, productId: String(it.productId || ''), name: it.name || 'this item', asked: qty, max });
  }
  return over;
}
// What open orders still need of each stock item: what an order already holds is in
// reservedQty, so only the rest of it is counted. Map of inventory id to quantity.
export async function committedStock({ mongoose, scope, unitsPerSale, excludeId = null, now = Date.now(), lines = null }) {
  const M = (n) => mongoose.model(n);
  const orders = await M('Order').find({ ...scope, isArchived: { $ne: true }, isParked: { $ne: true }, ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    $or: [{ status: { $in: PROMISED } }, { status: 'Pending', createdAt: { $gte: new Date(now - UNPAID_HOURS * 3600000) } }] }, lines ? { items: 1, orderNumber: 1, billingNumber: 1, customerName: 1, status: 1, createdAt: 1, paymentMethod: 1, payments: 1, isComplimentary: 1, placedByClient: 1, total: 1 } : { items: 1 }).lean();
  const taken = new Map();
  if (!orders.length) return taken;
  const ids = [...new Set(orders.flatMap((o) => (o.items || []).flatMap((i) => [i.productId, ...(i.comboItems || []).map((c) => c.productId)])).map((v) => String(v || '')).filter((v) => mongoose.isValidObjectId(v)))];
  const [products, inventory, holds] = await Promise.all([
    M('Product').find({ _id: { $in: ids } }).lean(),
    M('Inventory').find(scope, { itemCode: 1, itemName: 1, unitMultiplier: 1, packSize: 1, unit: 1, displayUnit: 1 }).lean(),
    M('Reservation').find({ orderId: { $in: orders.map((o) => o._id) }, status: 'Open' }, { orderId: 1, items: 1 }).lean(),
  ]);
  const key = (s) => String(s || '').trim().toLowerCase();
  const product = new Map(products.map((p) => [String(p._id), p]));
  const byId = new Map(inventory.map((i) => [String(i._id), i]));
  const byCode = new Map(inventory.filter((i) => i.itemCode).map((i) => [i.itemCode, i]));
  const byName = new Map(inventory.filter((i) => i.itemName).map((i) => [key(i.itemName), i]));
  const lookups = { productOf: (id) => product.get(String(id)) || null, inventoryOf: (id) => byId.get(String(id)) || null,
    linkedOf: (p, code) => byCode.get(p.productCode) || byCode.get(code) || byName.get(key(p.name)) || null, unitsPerSale };
  for (const o of orders) {
    const need = new Map();
    for (const w of await wantedStock(o, lookups)) need.set(String(w.invId), (need.get(String(w.invId)) || 0) + w.qty);
    for (const h of holds) if (String(h.orderId) === String(o._id)) for (const l of h.items || []) {
      const id = String(l.invId);
      if (need.has(id)) need.set(id, need.get(id) - Math.max(0, (Number(l.qty) || 0) - (Number(l.releasedQty) || 0)));
    }
    for (const [id, qty] of need) if (qty > 1e-9) { taken.set(id, (taken.get(id) || 0) + qty); lines?.push({ invId: id, qty, order: o }); }
  }
  return taken;
}
// How an open order stands: not paid yet, sent without being fully paid, or paid.
export const payState = (o) => (o.status === 'Pending' ? 'unpaid' : o.isComplimentary || paidInFull(o) ? 'paid' : 'sent unpaid');

// One client order at a time between reading the stock and being saved, so two at
// the same moment cannot both have the last one. Let go however the request ends.
let queue = Promise.resolve();
export async function oneAtATime(res, limitMs = 15000) {
  const before = queue;
  let release;
  queue = new Promise((r) => { release = r; });
  const timer = setTimeout(release, limitMs); timer.unref?.();
  const done = () => { clearTimeout(timer); release(); };
  res.on('finish', done); res.on('close', done);
  await before;
}
export const overStockMessage = (over) => over.map((o) => (o.max > 0 ? `${o.name}: only ${o.max} left` : `${o.name}: out of stock`)).join('. ') + '.';

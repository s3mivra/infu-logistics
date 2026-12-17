// What counts as a sale in the reports, and the day it belongs to.
//
// An order is a sale once it is PAID - not only once the goods are handed
// over. A paid order still waiting to be given (its stock held for it, see
// lib/orderHold.js) is on that day's reports already; handing the goods over
// later does not move it to another day. `soldAt` is stamped when an order is
// sent paid in full (features/orders.js) and is that day.
//
// Orders without soldAt (paid on completion, or from before soldAt existed)
// keep their completed date, then their created date, exactly as before.
export const WAITING_STATUSES = ['Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered', 'Partially Fulfilled'];

// Mongo condition: Completed, or paid and sent but not given yet.
export const SOLD = Object.freeze({
  $and: [{ $or: [
    { status: 'Completed' },
    { status: { $in: WAITING_STATUSES }, soldAt: { $ne: null }, isArchived: { $ne: true } },
  ] }],
});
// A copy to spread into a query, so pushes onto its $and never touch SOLD.
export const soldMatch = () => ({ $and: [...SOLD.$and] });

export const saleWhen = (from, to) => {
  const r = {};
  if (from) r.$gte = from;
  if (to) r.$lte = to;
  return { $or: [{ soldAt: r }, { soldAt: null, completedAt: r }, { soldAt: null, completedAt: null, createdAt: r }] };
};
export const SALE_DATE_EXPR = { $ifNull: ['$soldAt', { $ifNull: ['$completedAt', '$createdAt'] }] };
export const saleDateOf = (o) => o?.soldAt || o?.completedAt || o?.createdAt;

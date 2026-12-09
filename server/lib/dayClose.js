// Closing the day's orders - the midnight auto-close and the manual one.
//
// Only what was never paid or sent is cancelled: tickets still Pending, and
// parked tabs. An order that was sent (Pay & send, start prep) is being prepared
// or is on its way: it stays open and carries over, like a reservation, and is a
// sale on the day it is completed.
import { releaseCancelledOrderNumbers } from './orderNumbers.js';
import { moneyIn } from './orderHold.js';

export const CLOSES = ['Pending', 'Parked'];
export const CARRIES_OVER = ['Reserved', 'Partially Fulfilled', 'Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered'];
// The name the midnight close has always signed with; older ones are told by it.
export const AUTO_CLOSE_NAME = 'Midnight auto-close';

// keepPending (logistics, at midnight): nothing is cancelled - a pending order
// waits for its client, however many days that takes. Only what is finished
// (completed or cancelled) is put away.
export async function closeDayOrders(Order, { by, onError = () => {}, keepPending = false }) {
  // Kept, not cancelled: an order with money on it (paid or part paid, a down
  // payment) and one whose stock is held for the client.
  const M = Order.db?.models || {};
  const held = M.Reservation ? new Set((await M.Reservation.distinct('orderId', { status: 'Open', orderId: { $ne: null } })).map(String)) : new Set();
  const waiting = await Order.find({ status: { $in: CLOSES }, isArchived: false }, { _id: 1, amountPaid: 1, arPayments: 1, reservationDeposits: 1 }).lean();
  const ids = keepPending ? [] : waiting.filter((o) => !held.has(String(o._id)) && !moneyIn(o)).map((o) => o._id);
  const kept = waiting.filter((o) => !ids.includes(o._id)).map((o) => o._id);
  // Only those still waiting: one sent in the meantime is left alone.
  await Order.updateMany({ _id: { $in: ids }, status: { $in: CLOSES } }, { $set: { status: 'Cancelled', isParked: false, cancelledBy: by, cancelledAt: new Date(), autoClosed: true } });
  // The latest numbers among them go back for tomorrow's first orders.
  try { await releaseCancelledOrderNumbers(ids); } catch (err) { onError(err); }
  await Order.updateMany({ isArchived: false, status: { $nin: CARRIES_OVER }, _id: { $nin: kept } }, { $set: { isArchived: true, isParked: false } });
  return ids.length;
}

// Catch-up: the midnight close runs off a timer, so a server asleep or
// restarting at midnight never closed that day. Finished orders (completed,
// cancelled, voided, refunded) from before today are put away here, the same
// as midnight would have. Nothing is cancelled; open and sent orders stay.
export async function putAwayFinished(Order, { before }) {
  const r = await Order.updateMany({ isArchived: false, status: { $nin: [...CARRIES_OVER, ...CLOSES] },
    $or: [{ completedAt: { $lt: before } }, { completedAt: null, updatedAt: { $lt: before } }] }, { $set: { isArchived: true, isParked: false } });
  return r.modifiedCount || 0;
}

// Closing the day's orders - the midnight auto-close and the manual one.
//
// Only what was never paid or sent is cancelled: tickets still Pending, and
// parked tabs. An order that was sent (Pay & send, start prep) is being prepared
// or is on its way: it stays open and carries over, like a reservation, and is a
// sale on the day it is completed.
import { releaseCancelledOrderNumbers } from './orderNumbers.js';

export const CLOSES = ['Pending', 'Parked'];
export const CARRIES_OVER = ['Reserved', 'Partially Fulfilled', 'Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered'];
// The name the midnight close has always signed with; older ones are told by it.
export const AUTO_CLOSE_NAME = 'Midnight auto-close';

export async function closeDayOrders(Order, { by, onError = () => {} }) {
  const ids = (await Order.find({ status: { $in: CLOSES }, isArchived: false }, { _id: 1 }).lean()).map((o) => o._id);
  // Only those still waiting: one sent in the meantime is left alone.
  await Order.updateMany({ _id: { $in: ids }, status: { $in: CLOSES } }, { $set: { status: 'Cancelled', isParked: false, cancelledBy: by, cancelledAt: new Date(), autoClosed: true } });
  // The latest numbers among them go back for tomorrow's first orders.
  try { await releaseCancelledOrderNumbers(ids); } catch (err) { onError(err); }
  await Order.updateMany({ isArchived: false, status: { $nin: CARRIES_OVER } }, { $set: { isArchived: true, isParked: false } });
  return ids.length;
}

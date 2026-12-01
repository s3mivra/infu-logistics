import { dateStr } from '../../shared/businessDay.js';

// The list of open orders keeping stock from clients, as filtered on screen.
export const STATES = { unpaid: 'Not paid yet', 'sent unpaid': 'Sent, not fully paid', paid: 'Sent, paid' };

export function promisedShown(items = [], { q = '', show = 'unpaid' } = {}) {
  const want = String(q).trim().toUpperCase();
  return items.flatMap((i) => {
    const named = !want || `${i.itemName} ${i.itemCode}`.toUpperCase().includes(want);
    const orders = i.orders.filter((o) => (show === 'all' || (show === 'unpaid' ? o.state !== 'paid' : o.state === show))
      && (named || `${o.orderNumber} ${o.billingNumber} ${o.customerName}`.toUpperCase().includes(want)));
    return orders.length ? [{ ...i, orders, shown: Math.round(orders.reduce((t, o) => t + o.qty, 0) * 100) / 100 }] : [];
  });
}

const SHOWING = { unpaid: 'all unpaid orders', 'sent unpaid': 'orders sent and not fully paid', all: 'all open orders, paid too' };
// What is on screen as Excel sheets. An order is on a row for each item it blocks, so
// its total is not added up there: the Orders sheet has each order once.
export function promisedSheets(rows, { q = '', show = 'unpaid' } = {}, today, now = Date.now()) {
  const note = `Only ${SHOWING[show] || show}${String(q).trim() ? `, search "${String(q).trim()}"` : ''}`;
  const days = (o) => Math.max(0, Math.floor((now - new Date(o.createdAt).getTime()) / 86400000));
  const of = (i, s) => Math.round(i.orders.filter((o) => o.state === s).reduce((t, o) => t + o.qty, 0) * 100) / 100;
  const orders = new Map();
  for (const i of rows) for (const o of i.orders) {
    const key = String(o._id ?? o.orderNumber);
    if (!orders.has(key)) orders.set(key, { o, items: [] });
    orders.get(key).items.push(`${o.qty} x ${i.itemName}`);
  }
  const about = (o) => [o.orderNumber, o.billingNumber || '', o.customerName || '', o.byClient ? 'Yes' : '', STATES[o.state] || o.state, o.status || '', o.createdAt ? dateStr(o.createdAt) : '', days(o), o.freesAt ? dateStr(o.freesAt) : '', o.paymentMethod || ''];
  const ABOUT = ['Order', 'Billing no.', 'Customer', 'Client order', 'Payment status', 'Order status', 'Placed', 'Days', 'Let go by', 'Payment'];
  return [
    ['By item', [['Orders blocking stock', today], [note], [],
      ['Item', 'Code', 'In stock', 'Reserved', 'Promised to open orders', 'Clients can order', 'Shown here', 'Not paid yet', 'Sent, not fully paid', 'Sent, paid', 'Orders shown'],
      ...rows.map((i) => [i.itemName, i.itemCode || '', i.stock, i.held, i.promised, i.left, i.shown, of(i, 'unpaid'), of(i, 'sent unpaid'), of(i, 'paid'), i.orders.length])]],
    ['Item and order', [['Each item each order is blocking', today], [note], [], ['Item', 'Code', 'Quantity', ...ABOUT],
      ...rows.flatMap((i) => i.orders.map((o) => [i.itemName, i.itemCode || '', o.qty, ...about(o)]))]],
    ['Orders', [['Each order once, oldest first', today], [note], [], [...ABOUT, 'Order total', 'Blocking'],
      ...[...orders.values()].sort((a, b) => new Date(a.o.createdAt) - new Date(b.o.createdAt)).map(({ o, items }) => [...about(o), Number(o.total) || 0, items.join(', ').slice(0, 30000)])]],
  ];
}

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

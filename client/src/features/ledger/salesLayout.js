// What the Sales screen lays out: which payment columns have anything in them,
// and the A/R collections grouped by customer.

// Payment channels, in the order they are shown. A column with nothing in it in
// the rows shown is left out, so a range that is all cash and credit reads as
// two columns, not six.
export const channelsShown = (rows = [], totals, channels) => {
  const has = (c) => rows.some((r) => Math.abs(Number(c.of(r)) || 0) > 0.004) || (totals && Math.abs(Number(c.of(totals)) || 0) > 0.004);
  const shown = channels.filter(has);
  return shown.length ? shown : channels.slice(0, 1);
};

// One group per customer, biggest first, each with its payments newest first.
export function groupCollections(collections = [], q = '') {
  const needle = String(q || '').trim().toLowerCase();
  const by = new Map();
  for (const c of collections) {
    if (needle && ![c.customerName, c.orderNumber, c.reference, c.checkNumber, c.method].some((v) => String(v || '').toLowerCase().includes(needle))) continue;
    const key = String(c.customerName || 'Walk-in');
    const g = by.get(key) || { customer: key, count: 0, amount: 0, onHand: 0, payments: [], methods: new Set() };
    g.count += 1;
    g.amount = Math.round((g.amount + (Number(c.amount) || 0)) * 100) / 100;
    if (c.undeposited) g.onHand = Math.round((g.onHand + (Number(c.amount) || 0)) * 100) / 100;
    if (c.method) g.methods.add(c.method);
    g.payments.push(c);
    by.set(key, g);
  }
  return [...by.values()]
    .map((g) => ({ ...g, methods: [...g.methods], payments: g.payments.sort((a, b) => new Date(b.date) - new Date(a.date)) }))
    .sort((a, b) => b.amount - a.amount || a.customer.localeCompare(b.customer));
}

// Totals of what is shown, by method.
export function collectionSums(groups = []) {
  const methods = {};
  let total = 0; let onHand = 0; let count = 0;
  for (const g of groups) {
    total += g.amount; onHand += g.onHand; count += g.count;
    for (const p of g.payments) methods[p.method || 'Other'] = Math.round(((methods[p.method || 'Other'] || 0) + (Number(p.amount) || 0)) * 100) / 100;
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  return { total: r2(total), onHand: r2(onHand), count, methods: Object.entries(methods).sort((a, b) => b[1] - a[1]) };
}

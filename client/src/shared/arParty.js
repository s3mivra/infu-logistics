// Who an A/R row is owed by: the account it is on, else the name on the sale.
// A row on nobody's account is kept apart from an account of the same name.
export function arParty(o) {
  if (o.account?._id) return { key: `id:${o.account._id}`, name: o.account.name || o.customerName || 'Client', linked: true };
  const name = (o.customerName || 'Walk-in').trim();
  return { key: `name:${name.toUpperCase()}`, name, linked: o.account === undefined };
}
export function arParties(orders = []) {
  const m = new Map();
  for (const o of orders) {
    const p = arParty(o);
    const row = m.get(p.key) || { ...p, count: 0, due: 0 };
    row.count += 1; row.due += Number(o.balance ?? o.total) || 0;
    m.set(p.key, row);
  }
  return [...m.values()].sort((a, b) => b.due - a.due);
}

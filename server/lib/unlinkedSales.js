// Which client account an imported sale with none may belong to. Suggests only the
// one active client of exactly that name; near names are shown, never chosen.
import { isAnonymousCustomerName } from './customerName.js';

export const nameKey = (s) => String(s || '').toUpperCase().normalize('NFKD').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const FILLER = new Set(['THE', 'INC', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'LLC', 'OPC', 'ENTERPRISES', 'TRADING']);
const looseKey = (s) => nameKey(s).split(' ').filter((w) => !FILLER.has(w)).join('');

export function groupUnlinked(sales, clients) {
  const groups = new Map();
  for (const s of sales) {
    const key = nameKey(s.customerName);
    if (!key || isAnonymousCustomerName(s.customerName)) continue;
    if (!groups.has(key)) groups.set(key, { key, name: s.customerName, sales: [], total: 0, owed: 0 });
    const g = groups.get(key);
    g.sales.push(s); g.total += Number(s.total) || 0; g.owed += s.owed || 0;
  }
  const active = clients.filter((c) => c.isActive !== false);
  const view = (c) => ({ _id: String(c._id), name: c.name, clientCode: c.clientCode || '' });
  return [...groups.values()].map((g) => {
    const exact = active.filter((c) => nameKey(c.name) === g.key);
    const loose = looseKey(g.name);
    const near = active.filter((c) => !exact.includes(c) && loose && looseKey(c.name) === loose);
    return { ...g, total: Math.round(g.total * 100) / 100, owed: Math.round(g.owed * 100) / 100,
      suggested: exact.length === 1 ? view(exact[0]) : null, sameName: exact.length > 1 ? exact.map(view) : [], near: near.slice(0, 5).map(view) };
  }).sort((a, b) => b.owed - a.owed || b.total - a.total);
}

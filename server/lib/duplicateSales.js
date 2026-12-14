// Sales that may be in twice: entered at the till and again by import, imported
// twice under different numbers, or carried in and imported. Pure - it decides
// nothing and changes nothing; a person looks at each one.
//
//   certain   the same reference; or the same customer, items, total and day
//   likely    the same customer and items, total within 1 peso, up to 3 days apart
//   possible  the same customer and total up to 7 days apart, items differing or
//             missing; or the same but for a near name (CORP / INC.)
//   regular   looks like the above, but it is how that customer always orders
import { businessDateStr } from './businessTime.js';
import { roundMoney } from './money.js';

const DAY = 86400000;
const r2 = (n) => roundMoney(n);
export const nameKey = (s) => String(s || '').toUpperCase().normalize('NFKD').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /\b(CORP|CORPORATION|INC|INCORPORATED|CO|COMPANY|OPC|LTD|LLC|ENTERPRISES?|TRADING)\b/g;
export const nearKey = (s) => nameKey(s).replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();
export const isWalkIn = (s) => /^(WALK ?IN( BACKDATED)?|GUEST|CUSTOMER|N A|NONE)?$/.test(nameKey(s));
const itemsKey = (o) => (o.items || []).filter((i) => Number(i.quantity) > 0)
  .map((i) => `${nameKey(i.name)}x${r2(i.quantity)}`).sort().join('|');
const refKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isRef = (k) => k.length >= 4 && /\d/.test(k);

// Every reference a sale answers to: its number, what it was imported under, and
// its billing number. A number freed by a cancel ends in -X and is not it.
const refsOf = (o) => [...new Set([o.orderNumber, o.importRef, o.billingNumber].map(refKey).filter(isRef))];

export function findDuplicateSales(orders, { dismissed = new Set() } = {}) {
  const sales = orders.map((o) => {
    const date = new Date(o.completedAt || o.createdAt);
    return { o, id: String(o._id), date, day: businessDateStr(date), total: r2(o.total), items: itemsKey(o), name: nameKey(o.customerName), near: nearKey(o.customerName), walkIn: isWalkIn(o.customerName) && !o.client, who: o.client ? `c:${o.client}` : `n:${nameKey(o.customerName)}` };
  }).filter((s) => s.total > 0).sort((a, b) => a.date - b.date);
  const apart = (a, b) => Math.abs(Date.parse(a.day) - Date.parse(b.day)) / DAY;
  const pairKey = (a, b) => [a.id, b.id].sort().join('|');
  // The same account, or the same name when at least one has no account.
  const same = (a, b) => a.who === b.who || ((!a.o.client || !b.o.client) && a.name === b.name && a.name !== '');

  const links = new Map();   // pairKey -> { a, b, level, why }
  const RANK = { certain: 0, likely: 1, possible: 2 };
  const link = (a, b, level, why) => {
    const k = pairKey(a, b);
    if (a.id === b.id || dismissed.has(k)) return;
    if (!links.has(k) || RANK[level] < RANK[links.get(k).level]) links.set(k, { a, b, level, why });
  };

  const byRef = new Map();
  for (const s of sales) for (const k of refsOf(s.o)) {
    for (const t of byRef.get(k) || []) link(t, s, 'certain', 'Same reference');
    byRef.set(k, [...(byRef.get(k) || []), s]);
  }

  // Only sales of about the same amount can match: compare within a peso bucket.
  const bucket = new Map();
  for (const s of sales) { const k = Math.floor(s.total); if (!bucket.has(k)) bucket.set(k, []); bucket.get(k).push(s); }
  const compare = (a, b) => {
    const days = apart(a, b); const diff = Math.abs(a.total - b.total);
    if (days > 7 || diff > 1) return;
    const items = a.items && a.items === b.items;
    if (a.walkIn || b.walkIn) {
      if (a.walkIn && b.walkIn && items && diff < 0.01 && Math.abs(a.date - b.date) <= 10 * 60000) link(a, b, 'likely', 'Same items and total within minutes, no customer name');
      return;
    }
    if (same(a, b)) {
      if (items && days === 0 && diff < 0.01) link(a, b, 'certain', 'Same customer, items, total and day');
      else if (items && days <= 3) link(a, b, 'likely', `Same customer and items, ${days ? `${days} day${days === 1 ? '' : 's'} apart` : 'same day'}`);
      else if (diff < 0.01) link(a, b, 'possible', items ? `Same customer, items and total, ${days} days apart` : 'Same customer and total, items differ or are missing');
    } else if (a.near && a.near === b.near && diff < 0.01) link(a, b, 'possible', `Near name: ${a.o.customerName} / ${b.o.customerName}`);
  };
  for (const [k, list] of bucket) {
    const next = bucket.get(k + 1) || [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) compare(list[i], list[j]);
      for (const b of next) compare(list[i], b);
    }
  }

  // A standing order: the same items and total on three or more separate days.
  const days = new Map();
  for (const s of sales) if (s.items && !s.walkIn) { const k = `${s.who}#${s.items}#${s.total}`; if (!days.has(k)) days.set(k, new Set()); days.get(k).add(s.day); }
  const regular = (l) => l.why !== 'Same reference' && l.a.day !== l.b.day && l.a.items === l.b.items
    && (days.get(`${l.a.who}#${l.a.items}#${l.a.total}`)?.size || 0) >= 3;

  // Certain and likely ones that share a sale are one group: three copies are two
  // too many, not three pairs.
  const all = [...links.values()];
  const strong = all.filter((l) => l.level !== 'possible' && !regular(l));
  const parent = new Map();
  const root = (x) => { while (parent.has(x) && parent.get(x) !== x) x = parent.get(x); return x; };
  for (const l of strong) { const [a, b] = [root(l.a.id), root(l.b.id)]; if (!parent.has(a)) parent.set(a, a); if (!parent.has(b)) parent.set(b, b); parent.set(b, a); }
  const groups = new Map();
  for (const l of strong) { const k = root(l.a.id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); }
  // Keep the one with money collected, then the one that took stock, then the
  // first entered. A suggestion only.
  const weight = (s) => [(s.o.arPayments || []).length ? 0 : 1, (s.o.stockMoves || []).length ? 0 : 1, s.o.enteredAt ? new Date(s.o.enteredAt).getTime() : s.date.getTime()];
  const better = (a, b) => { const [x, y] = [weight(a), weight(b)]; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return a.id < b.id ? -1 : 1; };
  const build = (ls) => {
    const members = [...new Map(ls.flatMap((l) => [[l.a.id, l.a], [l.b.id, l.b]])).values()].sort(better);
    const sure = new Set(ls.filter((l) => l.level === 'certain').flatMap((l) => [l.a.id, l.b.id]));
    const level = ls.every((l) => l.level === 'possible') ? 'possible' : members.every((m) => sure.has(m.id)) ? 'certain' : 'likely';
    return { level, why: [...new Set(ls.map((l) => l.why))].join('; '), keep: members[0].id, sales: members.map((m) => ({ ...m.o, _id: m.id, day: m.day })), extra: r2(members.slice(1).reduce((t, m) => t + m.total, 0)), pairs: ls.map((l) => pairKey(l.a, l.b)) };
  };
  const inGroup = new Set(strong.flatMap((l) => [l.a.id, l.b.id]));
  const out = [...groups.values()].map(build);
  for (const l of all.filter((x) => x.level === 'possible' && !regular(x))) if (!(inGroup.has(l.a.id) && inGroup.has(l.b.id))) out.push(build([l]));
  const reg = all.filter(regular).map((l) => ({ ...build([l]), level: 'regular' }));
  out.sort((a, b) => RANK[a.level] - RANK[b.level] || b.extra - a.extra);

  // A sale counts once per level, however many groups it is in.
  const totals = {};
  for (const level of ['certain', 'likely', 'possible']) {
    const extras = new Map();
    for (const g of out.filter((x) => x.level === level)) for (const s of g.sales) if (s._id !== g.keep) extras.set(s._id, s);
    const list = [...extras.values()];
    totals[level] = { groups: out.filter((g) => g.level === level).length, sales: list.length, amount: r2(list.reduce((t, s) => t + r2(s.total), 0)), owed: r2(list.reduce((t, s) => t + r2(s.owed), 0)) };
  }
  return { checked: sales.length, groups: out, regular: reg, totals };
}

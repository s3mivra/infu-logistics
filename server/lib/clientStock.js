// What a client may order from the portal: no more than is on the shelf and not held
// for someone else. Staff are not limited by this - the till has its own setting.
import { wantedStock } from './orderHold.js';

export const freeStock = (inv) => Math.max(0, (Number(inv?.stockQty) || 0) - (Number(inv?.reservedQty) || 0));
export const maxUnits = (free, per) => (per > 0 ? Math.max(0, Math.floor(free / per + 1e-9)) : Infinity);

// Line by line: how many of each can be had, lines sharing a stock item taking from
// the same pile in order. Returns only the lines that ask for too many.
export async function overStock(items, lookups) {
  const left = new Map(); const over = [];
  for (const it of items) {
    const qty = Number(it.quantity) || 0;
    const need = new Map();
    for (const w of await wantedStock({ items: [{ ...it, quantity: 1, fulfilledQty: 0 }] }, lookups)) {
      const id = String(w.invId);
      need.set(id, (need.get(id) || 0) + w.qty);
      if (!left.has(id)) left.set(id, freeStock(await lookups.inventoryOf(id)));
    }
    const max = Math.min(qty, ...[...need].map(([id, per]) => maxUnits(left.get(id), per)));
    for (const [id, per] of need) left.set(id, left.get(id) - per * max);
    if (max < qty) over.push({ productId: String(it.productId || ''), name: it.name || 'this item', asked: qty, max });
  }
  return over;
}
export const overStockMessage = (over) => over.map((o) => (o.max > 0 ? `${o.name}: only ${o.max} left` : `${o.name}: out of stock`)).join('. ') + '.';

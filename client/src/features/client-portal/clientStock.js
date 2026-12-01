// How many of a product a client may order. The server decides again when it is placed.
export const maxOf = (p) => (!p || p.isAvailable === false || p.stockAvailable === false ? 0 : Number.isFinite(p.maxOrder) ? Math.max(0, p.maxOrder) : Infinity);

// The cart cut down to what there is. Same cart back when nothing needs to change.
export function clampCart(cart, products) {
  if (!products.length) return { cart, notes: [] };   // not loaded yet
  const byId = new Map(products.map((p) => [String(p._id), p])); const notes = [];
  const next = cart.map((i) => {
    const max = maxOf(byId.get(String(i.productId)));
    if (i.quantity <= max) return i;
    notes.push(max > 0 ? `Only ${max} of ${i.name} left` : `${i.name} is out of stock and was taken out of your cart`);
    return { ...i, quantity: max };
  }).filter((i) => i.quantity > 0);
  return notes.length ? { cart: next, notes } : { cart, notes };
}
// The limits a refused order came back with.
export const applyLimits = (products, limits = []) => products.map((p) => {
  const l = limits.find((x) => x.productId === String(p._id));
  return l ? { ...p, maxOrder: l.max, ...(l.max > 0 ? {} : { stockAvailable: false }) } : p;
});

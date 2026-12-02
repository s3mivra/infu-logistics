// How many of a product a client may order. The server decides again when it is placed.
export const maxOf = (p) => (!p || p.isAvailable === false || p.stockAvailable === false ? 0 : Number.isFinite(p.maxOrder) ? Math.max(0, p.maxOrder) : Infinity);

// The cart cut down to what there is. Same cart back when nothing needs to change.
// Something out of stock stays in the cart at 0 (so the client sees it and can add
// it back when it returns); only a product no longer sold leaves the cart.
export function clampCart(cart, products) {
  if (!products.length) return { cart, notes: [] };   // not loaded yet
  const byId = new Map(products.map((p) => [String(p._id), p])); const notes = [];
  const next = cart.map((i) => {
    const p = byId.get(String(i.productId));
    if (!p) { notes.push(`${i.name} is no longer sold and was taken out of your cart`); return null; }
    const max = maxOf(p);
    if (i.quantity <= max) return i;
    notes.push(max > 0 ? `Only ${max} of ${i.name} available - your cart now has ${max}` : `${i.name} is out of stock right now - it stays in your cart at 0 and will not be ordered`);
    return { ...i, quantity: max };
  }).filter(Boolean);
  return notes.length ? { cart: next, notes } : { cart, notes };
}
// The limits a refused order came back with.
export const applyLimits = (products, limits = []) => products.map((p) => {
  const l = limits.find((x) => x.productId === String(p._id));
  return l ? { ...p, maxOrder: l.max, ...(l.max > 0 ? {} : { stockAvailable: false }) } : p;
});
// The lines that are actually ordered: anything at 0 is left out.
export const orderable = (cart) => cart.filter((i) => i.quantity > 0);

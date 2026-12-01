// What stock a paid order that was sent should hold. Pure but for the lookups
// handed in.
const CREDIT = new Set(['On Account', 'Credit', 'Charge', 'A/R', 'Grab Delivery', 'Foodpanda']);
const ACTIVE = new Set(['Preparing', 'Ready', 'Out for Delivery', 'Awaiting Pickup', 'Partially Delivered', 'Partially Fulfilled']);

// Paid in full: a tender that is money now, and for a split every part of it.
export function paidInFull(order) {
  if (!order || order.isComplimentary) return false;
  const parts = (order.payments || []).filter((p) => Number(p.amount) > 0);
  if (parts.length) return parts.every((p) => !CREDIT.has(p.method));
  return order.paymentMethod !== 'Split' && !CREDIT.has(order.paymentMethod || 'Cash');
}
export const holdsStock = (order) => !!order?.sentAt && !order.isArchived && ACTIVE.has(order.status) && paidInFull(order);

// The stock the rest of the order will take, as completing it would: the recipe
// (the size's when it has one), or the product's own stock item.
export async function wantedStock(order, { productOf, inventoryOf, linkedOf, unitsPerSale }) {
  const out = [];
  const take = async (line, qty) => {
    if (!(qty > 0)) return;
    const product = await productOf(line.productId);
    let recipe = product?.baseRecipe || [];
    const size = line.sizeName || (String(line.name || '').match(/\(([^)]+)\)$/) || [])[1];
    const sized = size && (product?.sizes || []).find((s) => String(s.name).toUpperCase() === String(size).toUpperCase());
    if (sized?.recipe?.length) recipe = sized.recipe;
    const used = recipe.filter((r) => r.invId && !r.nonStock && Number(r.qty) > 0);
    if (used.length) { for (const r of used) { const inv = await inventoryOf(r.invId); if (inv) out.push({ invId: inv._id, itemName: inv.itemName, qty: Number(r.qty) * qty }); } return; }
    const inv = product ? await linkedOf(product, line.productCode) : null;
    if (inv) out.push({ invId: inv._id, itemName: inv.itemName, qty: unitsPerSale(product, inv) * qty });
  };
  for (const it of order.items || []) {
    const left = Math.max(0, (Number(it.quantity) || 0) - (Number(it.fulfilledQty) || 0));
    if (it.isCombo && (it.comboItems || []).length) for (const c of it.comboItems) await take(c, left * (Number(c.quantity) || 1));
    else await take(it, left);
  }
  return out;
}

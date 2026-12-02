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
// Paid at least in part: money came in now, all of it or some (a split with a
// credit part, or a down payment). Only an order on credit alone pays nothing.
export function paidSome(order) {
  if (!order || order.isComplimentary) return false;
  if (paidInFull(order)) return true;
  if ((order.payments || []).some((p) => Number(p.amount) > 0 && !CREDIT.has(p.method))) return true;
  return moneyIn(order);
}
// Money actually taken on it so far: collections, A/R payments, a down payment.
export const moneyIn = (order) => Number(order?.amountPaid) > 0 || (order?.arPayments || []).some((p) => Number(p.amount) > 0)
  || (order?.reservationDeposits || []).some((d) => Number(d.amount) > 0);
// Sent and paid at least in part; or not sent yet but money already taken on it.
export const holdsStock = (order) => !!order && !order.isArchived && !order.isComplimentary
  && ((!!order.sentAt && ACTIVE.has(order.status) && paidSome(order)) || (['Pending', 'Reserved'].includes(order.status) && moneyIn(order)));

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

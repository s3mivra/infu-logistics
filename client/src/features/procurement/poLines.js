// What the purchase order's tap-to-add list offers. Pure, so it can be tested.
const key = (v) => String(v || '').trim().toUpperCase();

const entryFor = (supplier, inv) => {
  const all = supplier?.catalog || [];
  const mine = all.filter((c) => c.invId && String(c.invId) === String(inv._id));
  const list = mine.length ? mine : all.filter((c) => !c.invId
    && ((c.itemCode && key(c.itemCode) === key(inv.itemCode)) || key(c.itemName) === key(inv.itemName)));
  // Their price for the pack we stock, if they sell more than one size.
  return list.find((c) => (c.packSize || null) === (Number(inv.packSize) > 0 ? Number(inv.packSize) : null)) || list[0] || null;
};

// A line's unit, pack and cost for a stock item: the supplier's own price when
// they have one, else what the item costs us now. Costs are per PACK - that is
// how an order counts - so a price and its pack size always come together.
export function prefillFor(inv, supplier, { packInfo, effectiveDisplay, isLog }) {
  const entry = entryFor(supplier, inv);
  const ownPack = Number(inv.packSize) > 0 ? Number(inv.packSize) : '';
  const unit = inv.displayUnit || inv.unit || '';
  if (entry && Number(entry.unitCost) > 0) {
    return { unit: entry.unit || unit, packSize: Number(entry.packSize) > 0 ? Number(entry.packSize) : ownPack, unitCost: Number(entry.unitCost), fromSupplier: true };
  }
  let unitCost = inv.unitCost ?? '';
  if (inv.unitCost != null) {
    if ((isLog || ownPack) && packInfo) unitCost = +(packInfo(inv).cost).toFixed(4);
    else if (effectiveDisplay) unitCost = +(inv.unitCost * (effectiveDisplay(inv).mult || 1)).toFixed(4);
  }
  return { unit, packSize: ownPack, unitCost, fromSupplier: false };
}

// How many PACKS a suggested line orders, and what one costs. The report counts
// a café item in kg / L and a logistics item in whole packs already; an order
// counts packs, and receiving multiplies by the pack size - so 4 L of a 2 L
// bottle is 2. The cost is one pack's, never the line's estimate spread over a
// rounded-up quantity, which came out short.
export function suggestedPacks(l, inv, { effectiveDisplay, isLog }) {
  const shown = Number(l.suggestedOrder) || 0;
  if (!inv) return { orderedQty: shown, unitCost: l.unitCost ?? '' };
  const mult = effectiveDisplay?.(inv)?.mult || 1;
  const packSize = Number(inv.packSize) > 0 ? Number(inv.packSize) : 1;
  const need = Number(l.needBase) > 0 ? Number(l.needBase) : shown * mult;
  const orderedQty = isLog || packSize === 1 ? shown : Math.ceil(need / (packSize * mult) - 1e-9);
  return { orderedQty, unitCost: inv.unitCost != null ? +(inv.unitCost * packSize * mult).toFixed(4) : '' };
}

// A supplier's products: their price list, then whatever else we have bought
// from them before. Each is a stock item, or a name we do not stock yet.
export function supplierProducts(supplier, inventory) {
  if (!supplier) return [];
  const byId = new Map(inventory.map((i) => [String(i._id), i]));
  const byCode = new Map(inventory.filter((i) => i.itemCode).map((i) => [key(i.itemCode), i]));
  const byName = new Map(inventory.map((i) => [key(i.itemName), i]));
  const out = new Map();
  for (const c of [...(supplier.catalog || []), ...(supplier.purchaseHistory || [])]) {
    const inv = (c.invId && byId.get(String(c.invId))) || byCode.get(key(c.itemCode)) || byName.get(key(c.itemName)) || null;
    const id = inv ? `inv:${inv._id}` : `name:${key(c.itemName)}`;
    if (key(c.itemName) && !out.has(id)) out.set(id, { id, inv, entry: c, name: inv?.itemName || c.itemName });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const lineId = (l) => (l.invId ? `inv:${l.invId}` : `name:${key(l.itemName)}`);
export const isBlankLine = (l) => (l.purchaseType || 'inventory') === 'inventory' && !l.invId
  && !String(l.itemName || '').trim() && !l.orderedQty && !l.unitCost;

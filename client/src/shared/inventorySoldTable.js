// The Inventory Sold PDF's table, in the same units and at the same SRP as the
// Inventory tab's report. Pure, so what prints can be tested.
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// SRP of one base unit. In log the stock item IS the catalog product, so its
// price is the product's, per pc (one pack); otherwise the item's own SRP.
export function srpPerBase(item, { products, isLog, itemDisplay, effectiveDisplay }) {
  if (!isLog) return (Number(item.srp) || 0) / (effectiveDisplay(item).mult || 1);
  const pack = itemDisplay(item).packBase || 1;
  const p = (products || []).find((x) => !x.isArchived && Number(x.basePrice) > 0 && (() => {
    const lines = (x.baseRecipe || []).filter((l) => !l?.nonStock && l?.invId);
    return lines.length === 1 && String(lines[0].invId) === String(item._id);
  })());
  return (p ? Number(p.basePrice) : Number(item.srp) || 0) / pack;
}

export function inventorySoldTable(rows, inventory, opts) {
  const { isLog, itemDisplay, effectiveDisplay, money } = opts;
  const byId = new Map((inventory || []).map((i) => [String(i._id), i]));
  const num = opts.number || ((n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 3 }));
  let cost = 0; let srp = 0; let noSrpCost = 0;
  const body = rows.map((r) => {
    const item = byId.get(String(r.invId));
    const u = !item ? { mult: 1, unit: r.unit } : isLog ? { mult: itemDisplay(item).packBase || 1, unit: 'pcs' } : effectiveDisplay(item);
    const each = item ? srpPerBase(item, opts) : 0;
    const srpTotal = r2(each * r.qty);
    cost += r.cost; srp += srpTotal;
    if (!each) noSrpCost += r.cost;
    return [r.itemCode || '', r.itemName + (r.estimatedQty > 0 ? ' *' : ''), u.unit || '', num(r.qty / u.mult),
      r.stockQty == null ? '-' : num(r.stockQty / u.mult),
      money(r.qty > 0 ? (r.cost / r.qty) * u.mult : 0), each ? money(each * u.mult) : '-', money(r.cost), each ? money(srpTotal) : '-', each ? money(srpTotal - r.cost) : '-'];
  });
  cost = r2(cost); srp = r2(srp); noSrpCost = r2(noSrpCost);
  return {
    head: [['Code', 'Item Name', 'Unit', 'Sold', 'Stock Now', 'Unit Cost', 'SRP', 'Cost Total', 'SRP Total', 'Margin']],
    body, cost, srp, noSrpCost,
    // An item with no SRP (a raw material) has no margin to count.
    margin: r2(srp - (cost - noSrpCost)),
    estimated: rows.some((r) => r.estimatedQty > 0),
  };
}

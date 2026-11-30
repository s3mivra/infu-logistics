// What a supplier charges, kept from what is ordered from them.
//
// A PO line marked saveCost (its product was picked on the PO, or its cost was
// typed there) writes its price per pack to that supplier's price list: a
// product they had is re-priced, a new one is added. The next PO pre-fills it.
//
// The stock item's own unitCost is NOT touched. That is the weighted average
// the books carry the stock at, and receiving the goods is what moves it.
//
// The price kept is the one before discounts - a one-off discount is not what
// they charge.
const key = (v) => String(v || '').trim().toUpperCase();

export async function rememberSupplierCosts({ Supplier, supplierId, lines, tenant = {} }) {
  const wanted = (lines || []).filter((l) => l.saveCost && (l.purchaseType || 'inventory') === 'inventory'
    && String(l.itemName || '').trim() && Number(l.listUnitCost ?? l.unitCost) > 0);
  if (!supplierId || !wanted.length) return [];
  const supplier = await Supplier.findOne({ _id: supplierId, ...tenant });
  if (!supplier) return [];
  const changes = [];
  for (const l of wanted) {
    const price = Math.round(Number(l.listUnitCost ?? l.unitCost) * 100) / 100;
    const pack = Number(l.packSize) > 0 ? Number(l.packSize) : null;
    const same = supplier.catalog.filter((c) => (l.invId && c.invId ? String(c.invId) === String(l.invId)
      : (l.itemCode && c.itemCode ? key(c.itemCode) === key(l.itemCode) : key(c.itemName) === key(l.itemName))));
    // The same product in another pack size is a different price.
    const entry = same.find((c) => (c.packSize || null) === pack) || same.find((c) => !c.packSize || !pack);
    if (!entry) {
      supplier.catalog.push({ invId: l.invId || null, itemName: l.itemName, itemCode: l.itemCode || '', unit: l.unit || '', packSize: pack, unitCost: price });
      changes.push({ item: l.itemName, from: null, to: price });
      continue;
    }
    if (l.invId && !entry.invId) entry.invId = l.invId;
    if (Math.abs((Number(entry.unitCost) || 0) - price) < 0.005) continue;
    changes.push({ item: l.itemName, from: entry.unitCost, to: price });
    entry.unitCost = price;
  }
  if (supplier.isModified()) await supplier.save();
  return changes;
}

// The stock behind a range of sales: how much of each item they used, and what
// it cost. Pure, so it can be tested.
//
// A sale that recorded what it took (stockMoves) is read from that, at the cost
// it left at. One that did not - a backdated sale entered without reducing
// stock - is worked out from its products (their recipe, or the stock item of
// the same code or name) at what the item costs now, and counted as estimated.
// What was refunded or exchanged away is left out.
const key = (v) => String(v || '').trim().toUpperCase();
const bare = (name) => String(name || '').replace(/\s*\([^)]*\)\s*$/, '');
const hit = (n, values) => values.some((v) => String(v || '').toLowerCase().includes(n));

export function inventorySold({ orders, products, inventory, unitsPerSale, search = '' }) {
  const invById = new Map(inventory.map((i) => [String(i._id), i]));
  const invByCode = new Map(inventory.filter((i) => i.itemCode).map((i) => [key(i.itemCode), i]));
  const invByName = new Map(inventory.map((i) => [key(i.itemName), i]));
  const prodById = new Map(products.map((p) => [String(p._id), p]));
  const prodByCode = new Map(products.filter((p) => p.productCode).map((p) => [key(p.productCode), p]));
  const prodByName = new Map(products.map((p) => [key(p.name), p]));
  const n = String(search || '').trim().toLowerCase();

  const items = new Map();
  const unmatched = new Map();
  const add = (inv, id, qty, unitCost, estimated) => {
    if (!(qty > 0)) return;
    const k = inv ? String(inv._id) : String(id);
    const row = items.get(k) || { invId: k, itemName: inv?.itemName || 'Deleted item', itemCode: inv?.itemCode || '', unit: inv?.unit || '', qty: 0, cost: 0, estimatedQty: 0 };
    row.qty += qty; row.cost += qty * (Number(unitCost) || 0);
    if (estimated) row.estimatedQty += qty;
    items.set(k, row);
  };
  const productOf = (it) => prodById.get(String(it.productId || '')) || prodByCode.get(key(it.productCode)) || prodByName.get(key(it.name)) || prodByName.get(key(bare(it.name))) || null;
  // What one of it takes, from its recipe or its own stock item; [] when neither is known.
  const uses = (it) => {
    const product = productOf(it);
    let recipe = product?.baseRecipe || [];
    const size = it.sizeName || (String(it.name || '').match(/\(([^)]+)\)$/) || [])[1];
    const sized = size && (product?.sizes || []).find((s) => key(s.name) === key(size));
    if (sized?.recipe?.length) recipe = sized.recipe;
    const lines = recipe.filter((r) => !r.nonStock)
      .map((r) => ({ inv: invById.get(String(r.invId || '')) || invByName.get(key(r.name)), qty: Number(r.qty) || 0 }))
      .filter((r) => r.inv && r.qty > 0);
    if (lines.length) return lines;
    const own = invByCode.get(key(it.productCode || product?.productCode)) || invByName.get(key(product?.name)) || invByName.get(key(bare(it.name)));
    return own ? [{ inv: own, qty: unitsPerSale(product || { name: it.name }, own) }] : [];
  };

  for (const o of orders) {
    const wholeOrder = !n || hit(n, [o.customerName, o.customerCode, o.orderNumber, o.billingNumber, o.orNumber, o.drNumber]);
    const recorded = (o.stockMoves || []).length > 0;
    const lines = o.items || [];
    const share = lines.map((it) => {
      const qty = Number(it.quantity) || 0;
      const wanted = wholeOrder || hit(n, [it.name, it.productCode]);
      return wanted && qty > 0 ? Math.max(0, qty - (Number(it.refundedQty) || 0)) / qty : 0;
    });
    if (recorded) {
      for (const m of o.stockMoves) {
        const known = Number.isInteger(m.lineIndex) && lines[m.lineIndex];
        const part = known ? share[m.lineIndex] : (wholeOrder ? 1 : 0);
        add(invById.get(String(m.invId)), m.invId, (Number(m.qty) || 0) * part, m.unitCost, false);
      }
      continue;
    }
    lines.forEach((it, i) => {
      const qty = (Number(it.quantity) || 0) * share[i];
      if (!(qty > 0)) return;
      const parts = it.isCombo && (it.comboItems || []).length
        ? it.comboItems.map((c) => ({ it: c, qty: qty * (Number(c.quantity) || 1) })) : [{ it, qty }];
      for (const p of parts) {
        const used = uses(p.it);
        for (const u of used) add(u.inv, null, u.qty * p.qty, u.inv.unitCost, true);
        if (!used.length) {
          const row = unmatched.get(key(p.it.name)) || { name: p.it.name, qty: 0, amount: 0 };
          row.qty += p.qty; row.amount += p.qty * (Number(p.it.price) || 0);
          unmatched.set(key(p.it.name), row);
        }
      }
    });
  }
  const r6 = (x) => Math.round(x * 1e6) / 1e6; const r2 = (x) => Math.round(x * 100) / 100;
  return {
    rows: [...items.values()].map((r) => ({ ...r, qty: r6(r.qty), cost: r2(r.cost), estimatedQty: r6(r.estimatedQty), stockQty: invById.get(r.invId)?.stockQty ?? null }))
      .sort((a, b) => a.itemName.localeCompare(b.itemName)),
    unmatched: [...unmatched.values()].map((u) => ({ ...u, amount: r2(u.amount) })).sort((a, b) => b.amount - a.amount),
  };
}

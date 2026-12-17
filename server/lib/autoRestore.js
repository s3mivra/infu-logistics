import { AsyncResource } from 'node:async_hooks';
// Put a product back on the menu once what it is made from is back in stock.
//
// A sale that drains an ingredient to zero takes every product using it off
// the menu (orders.js, "Auto-mark products unavailable") - but nothing ever put
// them back, so a restock left the drink hidden until someone remembered to
// restore it by hand. Those automatic removals are flagged `autoUnavailable`,
// and only those are restored here: a product a person removed stays removed.
//
// The rule mirrors the removal: a product comes back when EVERY ingredient its
// recipes use (base, sizes, add-ons) has stock above zero again.

function recipeInvIds(p) {
  const ids = new Set();
  const take = (lines) => { for (const l of lines || []) if (l?.invId) ids.add(String(l.invId)); };
  take(p.baseRecipe);
  for (const s of p.sizes || []) take(s.recipe);
  for (const a of p.addOns || []) take(a.recipe);
  return [...ids];
}

export async function restoreAutoRemovedProducts({ Product, Inventory }) {
  const candidates = await Product.find(
    { autoUnavailable: true, isAvailable: false },
    { name: 1, baseRecipe: 1, sizes: 1, addOns: 1 },
  ).lean();
  if (!candidates.length) return [];

  const allIds = [...new Set(candidates.flatMap(recipeInvIds))];
  const stock = new Map(
    (await Inventory.find({ _id: { $in: allIds } }, { stockQty: 1 }).lean())
      .map((i) => [String(i._id), Number(i.stockQty) || 0]),
  );

  const restore = candidates.filter((p) => {
    const ids = recipeInvIds(p);
    // An ingredient that no longer exists is not "back in stock".
    return ids.length > 0 && ids.every((id) => (stock.get(id) || 0) > 0);
  });
  if (!restore.length) return [];

  // Guarded on the flag again so a product someone removed by hand in the
  // meantime (which clears the flag) is not brought back.
  await Product.updateMany(
    { _id: { $in: restore.map((p) => p._id) }, autoUnavailable: true, isAvailable: false },
    { $set: { isAvailable: true, autoUnavailable: false } },
  );
  return restore.map((p) => p.name);
}

// The stock items a product uses: its recipes' ingredients, or - for goods
// sold as they are (no recipe) - the stock item linked to it by code or name.
export async function stockItemsOf(p, { Inventory, resolveLinkedInventory }) {
  const ids = recipeInvIds(p);
  if (ids.length) return Inventory.find({ _id: { $in: ids } }, { stockQty: 1 }).lean();
  const inv = resolveLinkedInventory ? await resolveLinkedInventory(p, p.productCode, null) : null;
  return inv ? [{ _id: inv._id, stockQty: inv.stockQty }] : [];
}

// Removed by a person (restoreOnRestock): back once every item it uses has
// stock and at least one has MORE than at removal - i.e. a delivery came in.
export async function restoreRestockedProducts({ Product, Inventory, resolveLinkedInventory }) {
  const candidates = await Product.find(
    { restoreOnRestock: true, isAvailable: false, isArchived: { $ne: true } },
    { name: 1, productCode: 1, baseRecipe: 1, sizes: 1, addOns: 1, removedStockSnap: 1 },
  ).lean();
  const back = [];
  for (const p of candidates) {
    const items = await stockItemsOf(p, { Inventory, resolveLinkedInventory });
    if (!items.length) continue;
    const snap = p.removedStockSnap || {};
    const allIn = items.every((i) => (Number(i.stockQty) || 0) > 0);
    const grew = items.some((i) => (Number(i.stockQty) || 0) > (Number(snap[String(i._id)]) || 0));
    if (allIn && grew) back.push(p);
  }
  if (!back.length) return [];
  await Product.updateMany(
    { _id: { $in: back.map((p) => p._id) }, restoreOnRestock: true, isAvailable: false },
    { $set: { isAvailable: true, restoreOnRestock: false }, $unset: { removedStockSnap: 1 } },
  );
  return back.map((p) => p.name);
}

// Runs the check shortly after stock changes (debounced: a PO receipt writes
// many lines at once, and a transaction's writes are only visible once it
// commits), and on a slow timer as a backstop for any path that changes stock
// some other way.
export function createAutoRestorer({ Product, Inventory, resolveLinkedInventory, log, onRestored, delayMs = 1500, intervalMs = 60_000 }) {
  let timer = null;
  let running = false;
  const run = async () => {
    timer = null;
    if (running) { schedule(); return; }
    running = true;
    try {
      const names = [...await restoreAutoRemovedProducts({ Product, Inventory }), ...await restoreRestockedProducts({ Product, Inventory, resolveLinkedInventory })];
      if (names.length) {
        log?.info?.({ products: names }, 'Auto-restored products - ingredients back in stock');
        onRestored?.(names);
      }
    } catch (err) {
      log?.warn?.({ err }, 'auto-restore check failed');
    } finally { running = false; }
  };
  // Asked for from inside requests that are one database transaction (a
  // restock is). A timer set there carries that transaction with it, and by
  // the time it fires the transaction is over - every query in the check then
  // failed with "expired session" and the products stayed off the menu until
  // the periodic check came round. Setting the timer from outside any request
  // leaves the transaction behind.
  const outsideAnyRequest = new AsyncResource('auto-restore');
  const schedule = () => { if (!timer) outsideAnyRequest.runInAsyncScope(() => { timer = setTimeout(run, delayMs); }); };
  const interval = intervalMs ? setInterval(run, intervalMs) : null;
  interval?.unref?.();
  return { schedule, runNow: run, stop: () => { if (timer) clearTimeout(timer); if (interval) clearInterval(interval); } };
}

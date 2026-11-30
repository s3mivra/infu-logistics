// The Sales page's search, for its Orders and Detailed views: the same rows,
// narrowed, with the totals worked out again from what is left.
const needleOf = (q) => String(q || '').trim().toLowerCase();
const round2 = (n) => Math.round(n * 100) / 100;
const sum = (rows, k) => round2(rows.reduce((t, r) => t + (Number(r[k]) || 0), 0));
const hit = (n, values) => values.some((v) => String(v || '').toLowerCase().includes(n));

// Orders: one row per sale.
export function searchSalesDocs(report, q) {
  const n = needleOf(q);
  if (!n || !report?.rows) return report;
  const rows = report.rows.filter((r) => hit(n, [
    r.customerName, r.customerNumber, r.orderNumber, r.billingNumber, r.drNumbers, r.orNumber, ...(r.items || []),
  ]));
  return { ...report, rows, count: rows.length, total: sum(rows, 'amount') };
}

// Detailed: one row per item. A promo and the items under it stay together, so
// finding either one shows both.
export function searchSalesLines(report, q) {
  const n = needleOf(q);
  if (!n || !report?.rows) return report;
  const groups = [];
  for (const r of report.rows) {
    if (r.isComponent && groups.length) groups[groups.length - 1].push(r);
    else groups.push([r]);
  }
  const rows = groups.filter((g) => g.some((r) => hit(n, [
    r.customerName, r.customerId, r.orderNumber, r.billingNumber, r.drNumbers, r.orNumber, r.itemCode, r.itemName,
  ]))).flat();
  return {
    ...report, rows, grandTotal: sum(rows, 'lineTotal'),
    totals: { gross: sum(rows, 'grossSales'), discount: sum(rows, 'discount'), net: sum(rows, 'netSales') },
  };
}

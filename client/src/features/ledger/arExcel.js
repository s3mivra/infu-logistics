// The A/R list as an Excel file: what the screen shows, unpaid or voided.
import { dateStr } from '../../shared/businessDay.js';
import { arParty, arAgeingOf } from '../../shared/arParty.js';
import { roundMoney } from '../../shared/money.js';

const day = (v) => (v ? dateStr(v) : '');
const num = (v) => roundMoney(Number(v) || 0);
const sum = (rows, f) => num(rows.reduce((t, r) => t + (Number(f(r)) || 0), 0));
const owed = (o) => o.balance ?? o.total;
// Blank when it is on nobody's account, so the column can be filtered.
const account = (o) => (o.account === null ? '' : arParty(o).name);

export function unpaidSheets({ orders, filters = [] }, of, today, now = Date.now()) {
  const head = ['Order', 'Billing no.', 'Reference', 'Client account', 'Client code', 'Name on the sale', 'Payment', 'Source', 'Date', 'Days', 'Due', 'Overdue', 'Invoiced', 'Collected', 'Refunded', 'Owed', 'Items', 'Note', 'Entered by'];
  const rows = orders.map((o) => [o.orderNumber, o.billingNumber || '', o.importRef || '', account(o), o.account?.clientCode || '', o.customerName || 'Walk-in', o.paymentLabel || o.paymentMethod || '', o.source || '', day(o.createdAt),
    Math.max(0, Math.floor((now - new Date(o.createdAt).getTime()) / 86400000)), day(o.arDueDate), o.overdue ? 'Yes' : '', num(o.total), num(o.paid ?? o.arPaidAmount), num(o.refundedAmount), num(owed(o)),
    (o.items || []).map((i) => `${i.quantity} x ${i.name}`).join(', ').slice(0, 30000), o.orderNotes || '', o.cashier || '']);
  const total = ['Total', ...Array(11).fill(''), sum(orders, (o) => o.total), sum(orders, (o) => o.paid ?? o.arPaidAmount), sum(orders, (o) => o.refundedAmount), sum(orders, owed)];
  const ages = arAgeingOf(orders, now);
  const keys = ['current', 'd31_60', 'd61_90', 'd90_plus', 'total'];
  return [
    ['Unpaid', [['Accounts receivable', today], [filters.length ? `Only ${filters.join(', ')} (${orders.length} of ${of} unpaid sales)` : `All ${orders.length} unpaid sales`], [], head, ...rows, total]],
    ['By client', [['Client', 'Current', '31-60', '61-90', '91+', 'Total owed'], ...ages.map((r) => [r.client, ...keys.map((k) => num(r[k]))]), ['Total', ...keys.map((k) => sum(ages, (r) => r[k]))]]],
  ];
}
export function voidedSheets(rows, total, q, today) {
  return [['Voided', [['Voided receivables (not owed)', today], [`${q ? `Only search "${q}". ` : ''}${rows.length < total ? `The newest ${rows.length} of ${total}.` : `${rows.length} voided.`}`], [],
    ['Order', 'Billing no.', 'Reference', 'Client account', 'Client code', 'Name on the sale', 'Payment', 'Opening balance', 'Sale date', 'Voided', 'Voided by', 'Reason', 'Amount'],
    ...rows.map((o) => [o.orderNumber, o.billingNumber || '', o.importRef || '', account(o), o.account?.clientCode || '', o.customerName || 'Walk-in', o.paymentMethod || '', o.opening ? 'Yes' : '', day(o.createdAt), day(o.voidedAt), o.voidedBy || '', o.reason || '', num(o.total)]),
    ['Total', ...Array(11).fill(''), sum(rows, (o) => o.total)]]]];
}
export function arWorkbook(XLSX, sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wide = rows.reduce((m, r) => Math.max(m, r.length), 0);
    ws['!cols'] = Array.from({ length: wide }, (_, c) => ({ wch: Math.min(40, Math.max(10, ...rows.filter((r) => r.length > 2).map((r) => String(r[c] ?? '').length + 2))) }));
    // Money shows its centavos; counts and text are left alone.
    const h = rows.findIndex((r) => r.length > 2);
    rows[h].forEach((title, c) => {
      if (!/^(Invoiced|Collected|Refunded|Owed|Amount|Current|31-60|61-90|91\+|Total owed|Purchased|Paid|Balance|Order total)$/.test(title)) return;
      for (let r = h + 1; r < rows.length; r += 1) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell?.t === 'n') cell.z = '#,##0.00'; }
    });
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return wb;
}

// The Sales Summary PDF's main table. Pure: takes the report, returns what
// autoTable needs, so what prints can be tested.
const TENDERS = [
  ['Cash', ['Cash', 'Cash on Hand']], ['Bank', ['Bank Transfer']], ['Check', ['Check', 'Cheque']], ['GCash', ['GCash']], ['Maya', ['Maya']],
  ['Maribank', ['Maribank']], ['E-Wallet', ['E-Wallet', 'Other E-Wallet']], ['QR', ['QR']],
  ['Grab', ['Grab Delivery']], ['Foodpanda', ['Foodpanda']], ['Lalamove', ['Lalamove']], ['Manual', ['Manual Delivery']],
  // Sold on credit: nothing paid at the sale, owed on account.
  ['Credit', ['On Account', 'Credit', 'Charge', 'A/R']],
];
const KNOWN = new Set(TENDERS.flatMap(([, ms]) => ms));
const other = (r) => Object.entries(r?.methods || {}).reduce((s, [m, a]) => s + (KNOWN.has(m) ? 0 : Number(a) || 0), 0);
const of = (r, ms) => ms.reduce((s, m) => s + (Number(r?.methods?.[m]) || 0), 0);

// Refunded so far on the sales listed, and what they come to after it.
export const refundedOf = (r) => Number(r?.refunded) || 0;
export const netOf = (r) => Math.round(((Number(r?.total) || 0) - refundedOf(r)) * 100) / 100;

const PAGE = 269;   // A4 landscape, between 14 mm margins

export function salesSummaryTable({ rows, totals, perDay, money, date }) {
  // Only the payment types used: thirteen columns of mostly 0.00 left no room,
  // and every amount wrapped. One nobody listed still shows, so a row adds up.
  const cols = [...TENDERS.map(([label, ms]) => [label, (r) => of(r, ms)]), ['Other', other]]
    .filter(([, get]) => rows.some((r) => Math.abs(get(r)) > 0.004) || Math.abs(get(totals)) > 0.004);
  const refunds = refundedOf(totals) > 0.004;
  const tail = [['Gross', (r) => Number(r?.subtotal) || 0], ['After Disc.', (r) => Number(r?.total) || 0],
    ...(refunds ? [['Refunded', (r) => -refundedOf(r)], ['Net Sales', netOf]] : [])];
  const amounts = [...cols, ...tail];
  const cell = (v) => (Math.abs(v) < 0.005 ? '-' : money(v));
  const lead = perDay ? ['Date', 'Orders'] : ['Date', 'Customer ID', 'Customer Name', 'Order'];
  const leadWidths = perDay ? [30, 20] : [17, 26, null, 26];
  const fixed = leadWidths.reduce((s, w) => s + (w || 0), 0);
  // Wide enough for 9,999,999.99 unless there are too many columns to allow it.
  const room = PAGE - fixed - (perDay ? 0 : 34);
  const w = Math.min(22, room / amounts.length);
  return {
    head: [[...lead, ...amounts.map(([l]) => l)]],
    body: rows.map((r) => [date(r.date), ...(perDay ? [String(r.count ?? '')] : [r.customerId || '', r.customerName || '', r.orderNumber || '']), ...amounts.map(([, get]) => cell(get(r)))]),
    foot: [[{ content: `TOTAL (${rows.length} ${perDay ? 'days' : 'orders'})`, colSpan: lead.length }, ...amounts.map(([, get]) => ({ content: cell(get(totals)), styles: { halign: 'right' } }))]],
    // The total prints once, at the end: repeated on every page it read as that
    // page's own total.
    showFoot: 'lastPage', rowPageBreak: 'avoid', theme: 'striped',
    styles: { fontSize: w < 18 ? 6 : 7, cellPadding: { top: 1.3, bottom: 1.3, left: 1, right: 1 }, valign: 'middle' },
    headStyles: { fillColor: [30, 30, 30], fontStyle: 'bold' }, footStyles: { fillColor: [70, 70, 70], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      ...Object.fromEntries(leadWidths.map((cw, i) => [i, cw ? { cellWidth: cw } : {}])),
      ...Object.fromEntries(amounts.map((_, i) => [lead.length + i, { cellWidth: w, halign: 'right' }])),
    },
    didParseCell: (d) => { if (d.section === 'head' && d.column.index >= lead.length) d.cell.styles.halign = 'right'; },
  };
}

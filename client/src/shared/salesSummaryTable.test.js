import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { salesSummaryTable } from './salesSummaryTable.js';

const money = (n) => Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const row = (i, method, total, o = {}) => ({ date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, customerId: 'CUS-1000-A0650', customerName: 'KYND DINING AND VILLAS CORP', orderNumber: `ORD-2026-A${1600 + i}`, methods: { [method]: total }, subtotal: total, total, refunded: 0, ...o });
const totalsOf = (rows) => rows.reduce((t, r) => {
  for (const [m, a] of Object.entries(r.methods)) t.methods[m] = (t.methods[m] || 0) + a;
  t.subtotal += r.subtotal; t.total += r.total; t.refunded += r.refunded; return t;
}, { methods: {}, subtotal: 0, total: 0, refunded: 0 });
const build = (rows, o) => salesSummaryTable({ rows, totals: totalsOf(rows), perDay: false, money, date: (d) => d, ...o });

describe('sales summary table', () => {
  it('prints only the payment types used, and never loses one it does not know', () => {
    const t = build([row(1, 'Cash', 100), row(2, 'Barter', 50)]);
    expect(t.head[0]).toEqual(['Date', 'Customer ID', 'Customer Name', 'Order', 'Cash', 'Other', 'Gross', 'After Disc.']);
    expect(t.body[1].slice(4)).toEqual(['-', '50.00', '50.00', '50.00']);
  });
  it('takes refunds off, in their own column, only when there are any', () => {
    const t = build([row(1, 'Credit', 21090, { refunded: 5000 }), row(2, 'Cash', 100)]);
    expect(t.head[0].slice(-2)).toEqual(['Refunded', 'Net Sales']);
    expect(t.body[0].slice(-3)).toEqual(['21,090.00', '-5,000.00', '16,090.00']);
    expect(t.foot[0].at(-1).content).toBe('16,190.00');
  });
  it('fits: no amount, order number or customer ID is cut in two, and the total prints once', () => {
    const methods = ['Cash', 'Bank Transfer', 'Check', 'GCash', 'Maya', 'On Account'];
    const rows = Array.from({ length: 150 }, (_, i) => row(i, methods[i % 6], 1234567.89, { refunded: i % 9 ? 0 : 5000 }));
    for (const perDay of [false, true]) {
      const doc = new jsPDF('landscape'); const feet = []; const broken = [];
      const t = build(rows, { perDay });
      const lead = perDay ? 2 : 4;
      autoTable(doc, { startY: 24, ...t, didDrawCell: (d) => {
        if (d.section === 'foot' && d.column.index === 0) feet.push(d.pageNumber);
        if ((d.column.index >= lead || (!perDay && d.column.index !== 2)) && d.section !== 'head' && d.cell.text.length > 1) broken.push(d.cell.text.join('|'));
      } });
      expect(broken).toEqual([]);
      expect(feet).toHaveLength(1);
      expect(doc.lastAutoTable.settings.margin.left + t.head[0].length).toBeGreaterThan(0);
      if (process.env.SSS_OUT && !perDay) writeFileSync(process.env.SSS_OUT, Buffer.from(doc.output('arraybuffer')));
    }
  });
});

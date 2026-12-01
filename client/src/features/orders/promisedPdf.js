// The Blocking stock screen as a PDF: the same sheets as the Excel, less what a
// page has no room for.
import { promisedSheets } from './promised.js';

const num = (n) => Number(n || 0).toLocaleString('en-PH', { maximumFractionDigits: 2 });
const money = (n) => Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function promisedPdf({ jsPDF, autoTable }, rows, filter, { today, bizName = '', now } = {}) {
  const [item, , orders] = promisedSheets(rows, filter, today, now);
  const doc = new jsPDF('landscape');
  doc.setFontSize(16); doc.text(`${bizName} - Orders Blocking Stock`.replace(/^ - /, ''), 14, 14);
  doc.setFontSize(9);
  const note = doc.splitTextToSize(`${today}  ·  ${item[1][1][0]}`, 265);
  doc.text(note, 14, 20);
  const look = { styles: { fontSize: 7, cellPadding: 1.2 }, headStyles: { fillColor: [30, 30, 30] }, rowPageBreak: 'avoid' };
  const right = (...cols) => Object.fromEntries(cols.map((c) => [c, { halign: 'right' }]));
  const table = (startY, head, body, columnStyles) => { autoTable(doc, { startY, head: [head], body, ...look, columnStyles }); return doc.lastAutoTable.finalY; };
  let y = table(21 + note.length * 4, item[1][3], item[1].slice(4).map((r) => r.map((v) => (typeof v === 'number' ? num(v) : v))), right(2, 3, 4, 5, 6, 7, 8, 9, 10));
  // Each order once, oldest first.
  const col = (name) => orders[1][3].indexOf(name);
  const pick = ['Order', 'Billing no.', 'Customer', 'Payment status', 'Order status', 'Placed', 'Days', 'Let go by', 'Payment', 'Blocking', 'Order total'];
  if (y > 170) { doc.addPage(); y = 10; }
  doc.setFontSize(11); doc.text('Orders, oldest first', 14, y + 8);
  table(y + 11, pick, orders[1].slice(4).map((r) => pick.map((p) => (p === 'Order total' ? money(r[col(p)]) : p === 'Days' ? String(r[col(p)]) : r[col(p)]))), { ...right(6, 10), 9: { cellWidth: 70 } });
  const pages = doc.getNumberOfPages();
  doc.setFontSize(7);
  for (let p = 1; p <= pages; p += 1) { doc.setPage(p); doc.text(`Page ${p} of ${pages}`, 283, 205, { align: 'right' }); }
  return doc;
}

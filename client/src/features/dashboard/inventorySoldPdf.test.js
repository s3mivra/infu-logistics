// Runs the whole Inventory Sold export, down to a real PDF.
import { it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import makePdfExports from './makePdfExports.js';

it('makes the PDF for the range, source and search on screen', async () => {
  let saved = null; let url = '';
  const tables = [];
  function Doc(...a) { const doc = new jsPDF(...a); doc.save = (name) => { saved = { name, raw: doc.output(), bytes: doc.output('arraybuffer') }; }; return doc; }
  const inventory = Array.from({ length: 70 }, (_, i) => ({ _id: `i${i}`, itemName: `ALASKA CONDENSED MILK ${i}`, srp: 81 }));
  const rows = inventory.map((x, i) => ({ invId: x._id, itemCode: `P500${10 + i}`, itemName: x.itemName, qty: 377000, cost: 1234567.89, estimatedQty: i % 5 ? 0 : 1, stockQty: 37700 }));
  const { exportInventorySoldPDF } = makePdfExports({
    onceAtATime: (f) => f, systemSettings: { printLogoEnabled: false }, inventory, products: [], BIZ_NAME: 'SHOP',
    loadPdfLibs: async () => ({ jsPDF: Doc, autoTable: (doc, o) => { tables.push(o); autoTable(doc, o); } }),
    apiFetch: async (u) => { url = u; return { json: async () => ({ success: true, rows, unmatched: [{ name: 'Historical Sale', qty: 1, amount: 7800 }] }) }; },
    itemDisplay: () => ({ packBase: 377 }), effectiveDisplay: () => ({ mult: 1000, unit: 'kg' }),
    pdfMoney: (n) => Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
  await exportInventorySoldPDF({ start: '2026-11-01', end: '2026-11-30', source: 'backdated', search: 'kynd' });
  expect(url).toContain('start=2026-11-01&end=2026-11-30&source=backdated&q=kynd');
  expect(saved?.name).toBe('Inventory-Sold_2026-11-01_to_2026-11-30_kynd.pdf');
  for (const text of ['Inventory Sold', 'Search: kynd', 'Backdated sales only', 'Historical Sale', 'Net of refunds']) expect(saved.raw).toContain(text);
  expect(saved.raw.split('TOTAL \\(70 items\\)').length - 1).toBe(1);   // once, not on every page
  expect(tables).toHaveLength(3);
  if (process.env.OUT) writeFileSync(process.env.OUT, Buffer.from(saved.bytes));
});

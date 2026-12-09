// The all-in-one report, down to a real PDF and a real Excel workbook.
import { it, expect, vi, beforeEach } from 'vitest';
import * as XLSXLib from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

let book = null; const alerts = [];
vi.mock('../../shared/xlsx', () => ({ loadXlsx: async () => ({ ...XLSXLib, utils: XLSXLib.utils, writeFile: (wb, name) => { book = { wb, name }; } }) }));
vi.mock('../../shared/ui', () => ({ alert: (m) => alerts.push(m) }));
const { default: makePdfExports } = await import('./makePdfExports.js');

const data = () => ({
  'sales-summary': { success: true, totals: { subtotal: 1100, total: 1000, refunded: 200, credit: 400, methods: { Cash: 600, 'On Account': 400 } },
    rows: [{ date: '2026-11-02', customerId: 'C1', customerName: 'KYND', orderNumber: 'ORD-1', methods: { Cash: 600, 'On Account': 400 }, subtotal: 1100, total: 1000, refunded: 200 }],
    collections: [{ date: '2026-11-05', customerName: 'DATS', orderNumber: 'ORD-0', saleDate: '2026-10-01', method: 'Cash', amount: 70 }] },
  'inventory-sold': { success: true, rows: [{ invId: 'm', itemCode: 'P1', itemName: 'MILK', unit: 'g', qty: 3770, cost: 300, estimatedQty: 0, stockQty: 377 }], unmatched: [{ name: 'Historical Sale', qty: 1, amount: 50 }] },
  expenses: { success: true, total: 120, byCategory: [{ code: '630000', name: 'Rent', total: 120, count: 2 }], expenses: [{ date: '2026-11-09', reference: 'E2', categoryName: 'Rent', description: 'b', amount: 20 }, { date: '2026-11-03', reference: 'E1', categoryName: 'Rent', description: 'a', amount: 100 }] },
  'inventory-rollforward': { success: true, rows: [] },
  'range-money': { success: true, ar: { owed: [{ orderNumber: 'ORD-1', customer: 'KYND', date: '2026-11-02', method: 'On Account', total: 400, balance: 400 }], alreadyPaid: [{ orderNumber: 'ORD-9', customer: 'MEMENTO', date: '2026-11-04', method: 'Bank Transfer', total: 17300, balance: 17300 }], books: { opening: 70, added: 400, reduced: 70, closing: 400 } },
    ap: { bills: [{ supplier: 'ANKANA', billNumber: 'B1', reference: 'INV', date: '2026-11-01', due: null, amount: 900, balance: 500 }], books: { opening: 0, added: 900, reduced: 400, closing: 550 } },
    purchases: [{ date: '2026-11-06', reference: 'PO-RCV-1', supplier: 'ANKANA', invId: 'm', itemCode: 'P1', itemName: 'MILK', unit: 'g', qty: 754, amount: 132, kind: 'Received' }, { date: '2026-11-07', reference: 'PO-RET-1', supplier: '', invId: 'm', itemCode: 'P1', itemName: 'MILK', unit: 'g', qty: -377, amount: -66, kind: 'Returned' }] },
});
let api; let saved; let urls;
const build = () => makePdfExports({
  onceAtATime: (f) => f, systemSettings: { printLogoEnabled: false }, inventory: [{ _id: 'm', itemName: 'MILK', srp: 81, stockQty: 754, unitCost: 0.2387268 }, { _id: 'z', itemName: 'EMPTY', srp: 5, stockQty: 0, unitCost: 9 }], products: [], BIZ_NAME: 'SHOP',
  loadPdfLibs: async () => ({ jsPDF: function Doc(...a) { const d = new jsPDF(...a); d.save = (name) => { saved = { name, raw: d.output(), pages: d.getNumberOfPages() }; }; return d; }, autoTable }),
  apiFetch: async (u) => { urls.push(u); const k = Object.keys(api).find((x) => u.includes(`/${x}?`)); return { ok: api[k].success, status: api[k].success ? 200 : 403, json: async () => api[k] }; },
  itemDisplay: () => ({ packBase: 377 }), effectiveDisplay: () => ({ mult: 1000, unit: 'kg' }),
  pdfMoney: (n) => (n < 0 ? `(${Math.abs(n).toFixed(2)})` : Number(n).toFixed(2)),
});
beforeEach(() => { api = data(); saved = null; book = null; urls = []; alerts.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });
const range = { start: '2026-11-01', end: '2026-11-30' };
const sheet = (n) => XLSXLib.utils.sheet_to_json(book.wb.Sheets[n], { header: 1 });

it('Excel: every section, with numbers that tie', async () => {
  await build().exportRangeReport('excel', range);
  expect(alerts).toEqual([]);
  expect(book.name).toBe('Gross-Sales-Profit-Summary_2026-11-01_to_2026-11-30.xlsx');
  expect(book.wb.SheetNames).toEqual(['Summary', 'Sales', 'Sales by payment', 'Inventory Sold', 'Inventory On Hand', 'Collections', 'AR', 'Backdated paid', 'AP', 'Expenses by category', 'Expenses', 'Purchases', 'Books']);
  const flat = sheet('Summary').filter((r) => typeof r[1] === 'number');
  expect(flat).toEqual([['Gross sales', 1100], ['Sales after discount', 1000], ['Less refunded', -200], ['Net sales', 800],
    ['Net sales', 800], ['Less cost of inventory sold', -300], ['Gross profit', 500], ['Less expenses', -120], ['After expenses', 380],
    ['Inventory sold in the range, at cost', 300], ['Inventory sold in the range, at SRP', 305.37], ['Inventory on hand today, at cost', 180], ['Inventory on hand today, at SRP', 61.07],
    ['Sold on credit in the range', 400], ['Collected on account in the range', 70], ['Purchases in the range', 66],
    ['Accounts receivable', 400], ['Accounts payable (bills)', 500], ['Accounts receivable', 400], ['Accounts payable', 550]]);
  const notes = JSON.stringify(sheet('Summary'));
  expect(notes).toMatch(/A\/P differs from the books by 50\.00/);
  expect(notes).not.toMatch(/A\/R differs/);
  expect(notes).toMatch(/profit is overstated/);
  expect(sheet('Expenses').slice(1, 3).map((r) => r[1])).toEqual(['E1', 'E2']);   // oldest first
  expect(sheet('AR').at(-1).at(-1)).toBe(400);   // the bank-paid one is not owed
  expect(sheet('Purchases')[1].slice(5)).toEqual(['kg', 0.754, 'Received', 132]);
  expect(sheet('Inventory Sold')[1].slice(2, 5)).toEqual(['kg', 3.77, 0.377]);
  expect(sheet('Inventory On Hand').slice(1).filter((r) => r.length > 3)).toEqual([[undefined, 'MILK', 'kg', 0.754, 238.73, 81, 180, 61.07].map((v) => v ?? ''), expect.arrayContaining([180, 61.07])]);
  expect(urls.every((u) => u.includes('start=2026-11-01&end=2026-11-30'))).toBe(true);
});

it('PDF: a summary page, then a page per section', async () => {
  await build().exportRangeReport('pdf', range);
  expect(alerts).toEqual([]);
  expect(saved.name).toBe('Gross-Sales-Profit-Summary_2026-11-01_to_2026-11-30.pdf');
  expect(saved.pages).toBe(13);
  for (const t of ['Gross profit', 'Accounts receivable - owed to us today', 'already paid when sold', 'Expenses by category', 'PO-RCV-1', 'What the books say']) expect(saved.raw).toContain(t.replace(/[()]/g, '\\$&'));
});

it('an empty range still makes a report, saying none', async () => {
  for (const k of ['sales-summary', 'inventory-sold', 'expenses']) Object.assign(api[k], { rows: [], unmatched: [], collections: [], expenses: [], byCategory: [], total: 0, totals: { methods: {} } });
  Object.assign(api['range-money'], { purchases: [] }); Object.assign(api['range-money'].ar, { owed: [], alreadyPaid: [] }); api['range-money'].ap.bills = [];
  await build().exportRangeReport('pdf', range);
  expect(alerts).toEqual([]);
  expect(saved.raw).toContain('None in this range.');
});

it('makes no file when any part fails, and says which', async () => {
  for (const kind of ['pdf', 'excel']) {
    api = data(); api.expenses = { success: false, error: 'Forbidden' };
    await build().exportRangeReport(kind, range);
  }
  expect([saved, book]).toEqual([null, null]);
  expect(alerts[0]).toBe('The report was not made. Expenses: Forbidden');
});

it('says when the expense list was cut short', async () => {
  api.expenses.total = 9999;
  await build().exportRangeReport('excel', range);
  expect(JSON.stringify(sheet('Expenses'))).toMatch(/cut short; the full total is 9999\.00/);
});

it('adds Inventory Sold to a Sales Excel file, or says it could not', async () => {
  const run = async () => { const wb = XLSXLib.utils.book_new(); await build().addInventorySoldSheet(XLSXLib, wb, { ...range, source: 'live', search: 'ky nd' }); return XLSXLib.utils.sheet_to_json(wb.Sheets['Inventory Sold'], { header: 1 }); };
  const ok = await run();
  expect(urls[0]).toContain('source=live&q=ky+nd');
  expect(ok[1].slice(0, 2)).toEqual(['P1', 'MILK']);
  expect(ok.find((r) => /^TOTAL/.test(r[0] || ''))[7]).toBe(300);
  api['inventory-sold'] = { success: false, error: 'No' };
  expect((await run())[0][0]).toMatch(/could not be loaded/);
});

// The A/R PDF prints what the screen shows.
import { it, expect, vi } from 'vitest';

const alert = vi.fn();
vi.mock('../../shared/ui', () => ({ alert: (m) => alert(m), confirm: async () => true }));

const at = (days) => new Date(Date.now() - days * 86400000).toISOString();
const orders = [
  { orderNumber: 'AR-1', customerName: 'Altezza', account: { _id: 'a', name: 'New Cafe', clientCode: 'C-1' }, paymentMethod: 'Credit', createdAt: at(5), total: 900, balance: 400 },
  { orderNumber: 'AR-2', customerName: 'Altezza', account: null, paymentMethod: 'On Account', createdAt: at(70), total: 510, balance: 510 },
];
const print = async (picked) => {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  let saved = null;
  const Pdf = function Pdf(...a) { const d = new jsPDF(...a); d.save = () => { saved = d; }; return d; };
  const { default: make } = await import('./makeReportExports.js');
  await make({ arOutstanding: { orders, totalOutstanding: 910 }, arAgeing: { clients: [{ client: 'WholeBusiness', current: 1, total: 1 }] }, BIZ_NAME: 'Shop',
    loadPdfLibs: async () => ({ jsPDF: Pdf, autoTable }), addLogoToPDF: async () => {}, pdfMoney: (n) => Number(n || 0).toFixed(2) }).exportArPDF(picked);
  return saved && new TextDecoder('latin1').decode(saved.output('arraybuffer'));
};
it('with nothing picked prints everything, with the whole ageing', async () => {
  for (const p of [undefined, { orders, filters: [] }]) {
    const t = await print(p);
    for (const s of ['AR-1', 'AR-2', 'Total outstanding: 910.00', 'WholeBusiness', 'New Cafe', 'sale name: Altezza', '400.00', '900.00', 'Invoiced', 'Owed']) expect(t, s).toContain(s);
  }
}, 20000);
it('with a filter prints only those, says so, and totals and ages only those', async () => {
  const t = await print({ orders: [orders[1]], filters: ['search "altez"', 'payment type On Account'] });
  for (const s of ['AR-2', 'Owed on these 1: 510.00', 'search "altez"', '1 of 2 unpaid sales']) expect(t.replace(/\\/g, ''), s).toContain(s);
  for (const s of ['AR-1', 'WholeBusiness', '910.00']) expect(t, s).not.toContain(s);
}, 20000);
it('prints nothing when nothing matches', async () => {
  expect(await print({ orders: [], filters: ['search "zzz"'] })).toBe(null);
  expect(alert).toHaveBeenCalled();
}, 20000);

import { it, expect } from 'vitest';
import { promisedPdf } from './promisedPdf.js';
import { promisedShown } from './promised.js';

const order = (n, o = {}) => ({ _id: n, orderNumber: n, billingNumber: '', customerName: 'Kape', state: 'unpaid', status: 'Pending', createdAt: '2026-11-30T04:00:00Z', freesAt: '2026-12-01T04:00:00Z', paymentMethod: 'Cash', total: 1500.5, qty: 2.5, ...o });
const make = async (items, f) => {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = promisedPdf({ jsPDF, autoTable }, promisedShown(items, f), f, { today: '2026-12-01', bizName: 'Shop', now: Date.parse('2026-12-01T04:00:00Z') });
  return [doc, new TextDecoder('latin1').decode(doc.output('arraybuffer')).replace(/\\/g, '')];
};
const item = (orders, o = {}) => ({ itemName: 'MATCHA', itemCode: 'M1', stock: 1234.5, held: 1, promised: 7, left: 3, orders, ...o });

it('prints the items and each order once, only what is on screen', async () => {
  const one = order('ORD-1', { customerName: 'A & B (Cafe)' });
  const [, t] = await make([item([one, order('ORD-PAID', { state: 'paid' })]), item([{ ...one, qty: 1 }], { itemName: 'MILK' })], { q: '', show: 'unpaid' });
  for (const s of ['Shop - Orders Blocking Stock', '2026-12-01', 'Only all unpaid orders', 'MATCHA', 'MILK', '1,234.5', 'ORD-1', 'A & B', 'Not paid yet', '1,500.50', 'Page 1 of 1']) expect(t, s).toContain(s);
  expect(t).not.toContain('ORD-PAID');
  expect(t.split('ORD-1').length - 1).toBe(1);
}, 20000);
it('a long list runs over pages and leaves none out', async () => {
  const many = Array.from({ length: 120 }, (_, i) => order(`N${String(i).padStart(3, '0')}Z`, { state: 'sent unpaid', freesAt: null }));
  const [doc, t] = await make(many.map((o, i) => item([o], { itemName: `ITEM${i}X` })), { q: '', show: 'sent unpaid' });
  expect(doc.getNumberOfPages()).toBeGreaterThan(2);
  for (const o of many) expect(t).toContain(o.orderNumber);
  for (let i = 0; i < 120; i += 1) expect(t).toContain(`ITEM${i}X`);
  expect(t).toContain(`Page ${doc.getNumberOfPages()} of ${doc.getNumberOfPages()}`);
}, 30000);

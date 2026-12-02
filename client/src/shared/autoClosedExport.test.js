import { it, expect, describe } from 'vitest';
import * as XLSX from 'xlsx';
import { autoClosedRows, cannotMatch, BACKDATE_COLUMNS } from './autoClosedExport.js';
import { parseBackdateGrid, paymentFromSheet } from './backdateGrid.js';
import { clientLink } from './clientLink.js';

const products = [{ _id: 'p1', name: 'HORCHATA POWDER', productCode: 'P30008' }, { _id: 'p2', name: 'SYRUP', productCode: 'P30020' }];
const clients = [{ _id: 'c1', name: 'FARMERO', clientCode: 'CUS-1000-A0007' }, { _id: 'c2', name: 'Twin', clientCode: 'T-1' }, { _id: 'c3', name: 'TWIN.', clientCode: 'T-2' }, { _id: 'c4', name: 'Gone Cafe', clientCode: 'G-1', isActive: false }];
const order = (o = {}) => ({ orderNumber: 'ORD-2026-A1799', customerName: 'FARMERO', clientCode: 'CUS-1000-A0007', day: '2026-11-28', paymentMethod: 'Cash', total: 2400, deliveryFee: 0,
  items: [{ name: 'HORCHATA POWDER', productCode: 'P30008', price: 850, quantity: 2 }, { name: 'SYRUP', productCode: 'P30020', price: 700, quantity: 1 }], ...o });
// Out to a real file and back in, as a person would.
const roundTrip = (orders) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([BACKDATE_COLUMNS, ...autoClosedRows(orders)]), 'Backdated Sales');
  const back = XLSX.read(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), { type: 'array' });
  return parseBackdateGrid(XLSX.utils.sheet_to_json(back.Sheets['Backdated Sales'], { header: 1, defval: '' }), 'Backdated Sales', { products, clients });
};

describe('export, then import', () => {
  it('comes back exactly as it was', () => {
    const { groups, skipped, cancelled } = roundTrip([order()]);
    expect([groups.length, skipped, cancelled]).toEqual([1, 0, 0]);
    expect(groups[0]).toMatchObject({ transNo: 'ORD-2026-A1799', client: 'FARMERO', clientId: 'c1', linkedBy: 'code', date: '2026-11-28', paymentMethod: 'Cash', needsPaymentMethod: false, discountAmount: 0, deliveryFee: 0, total: 2400 });
    expect(groups[0].items.map((i) => [i.productId, i.quantity, i.price])).toEqual([['p1', 2, 850], ['p2', 1, 700]]);
  });
  it('each order keeps its own date, payment, discount and fee', () => {
    const { groups } = roundTrip([
      order(), order({ orderNumber: 'ORD-2', day: '2026-11-29', paymentMethod: 'Credit', total: 2200 }),
      order({ orderNumber: 'ORD-3', customerName: 'Walk-in', clientCode: '', paymentMethod: 'Check', paymentReference: '0012345', deliveryFee: 150, total: 2550 }),
      order({ orderNumber: 'ORD-4', paymentMethod: 'GCash', paymentReference: 'REF9', deliveryFee: 100, total: 2000 }),
      order({ orderNumber: 'ORD-5-X', paymentMethod: 'Split' }), order({ orderNumber: 'ORD-6', paymentMethod: 'Maribank' }),
    ]);
    expect(groups.map((g) => [g.transNo, g.date, g.paymentMethod, g.discountAmount, g.deliveryFee, g.total])).toEqual([
      ['ORD-2026-A1799', '2026-11-28', 'Cash', 0, 0, 2400], ['ORD-2', '2026-11-29', 'On Account', 200, 0, 2200], ['ORD-3', '2026-11-28', 'Check', 0, 150, 2550],
      ['ORD-4', '2026-11-28', 'GCash', 500, 100, 2000], ['ORD-5-X', '2026-11-28', 'Split', 0, 0, 2400], ['ORD-6', '2026-11-28', 'Maribank', 0, 0, 2400]]);
    expect([groups[2].checkNumber, groups[3].reference, groups[2].clientId]).toEqual(['0012345', 'REF9', '']);
  });
  it('counts line discounts and add-ons, to the centavo', () => {
    const o = order({ items: [{ name: 'SYRUP', productCode: 'P30020', price: 99.99, quantity: 3, discountPercent: 10, selectedAddOns: [{ price: 5 }] }], total: 284.97 });
    expect(roundTrip([o]).groups[0]).toMatchObject({ discountAmount: 30, total: 284.97 });
  });
  it('a blank payment type goes to review; the next order does not borrow the last one\'s', () => {
    const { groups } = roundTrip([order(), order({ orderNumber: 'ORD-9', paymentMethod: '', clientCode: '', customerName: 'Nobody' })]);
    expect(groups.map((g) => [g.needsPaymentMethod, g.clientId])).toEqual([[false, 'c1'], [true, '']]);
  });
  it('one entered again comes in marked and set to "don\'t import"; the others do not', () => {
    const { groups } = roundTrip([order(), order({ orderNumber: 'ORD-AG', enteredAgainAs: 'ORD-2026-A2000' })]);
    expect(groups.map((g) => [g.transNo, !!g.leftOut, g.enteredAgainAs || ''])).toEqual([['ORD-2026-A1799', false, ''], ['ORD-AG', true, 'ORD-2026-A2000']]);
    expect(groups[1]).toMatchObject({ total: 2400, paymentMethod: 'Cash' });
  });
  it('says which orders cannot come back at their total', () => {
    expect(cannotMatch([order(), order({ orderNumber: 'VAT', total: 2688 }), order({ orderNumber: 'EMPTY', items: [] })]).map((o) => o.orderNumber)).toEqual(['VAT', 'EMPTY']);
  });
});

describe('the sheets it read before still read the same', () => {
  it('the old flat template', () => {
    const g = parseBackdateGrid([['TRANSACTION NO.', 'PAYABLE TO', 'SUBMITTED DATE', 'CODE', 'DESCRIPTION', 'QTY', 'UNIT PRICE'], ['T1', 'FARMERO', '2026-08-25', 'P30008', 'HORCHATA POWDER', 2, 800], ['', '', '', 'P30020', 'SYRUP', 1, 800]], 's', { products, clients }).groups;
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ transNo: 'T1', client: 'FARMERO', date: '2026-08-25', total: 2400, needsPaymentMethod: true, clientId: 'c1', linkedBy: 'name' });
    expect(g[0].items.map((i) => i.code)).toEqual(['P30008', 'P30020']);
  });
  it('a billing statement: labels above, delivery fee and grand total below', () => {
    const g = parseBackdateGrid([['BILLING STATEMENT'], ['INVOICE FOR', '', 'TRANSACTION NO.'], ['FARMERO', '', '2026-08-1936'], ['Submitted date', '', '2026-08-25'], ['TERMS OF PAYMENT'], ['Cash'],
      ['ITEM CODE', 'DESCRIPTION', 'QTY', 'UNIT PRICE', 'TOTAL PRICE'], ['P30008', 'HORCHATA POWDER', 2, 800, 1600], ['', '', '', 'DISCOUNT', 100], ['', '', '', 'DELIVERY FEE', 50], ['', '', '', '', 1550]], 's', { products, clients }).groups;
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ transNo: '2026-08-1936', client: 'FARMERO', deliveryFee: 50, discountAmount: 100, total: 1550, sheetTotal: 1550, needsPaymentMethod: false, clientId: 'c1' });
    expect(g[0].paymentMethod).toBeUndefined();
  });
  it('a sheet stamped cancelled', () => {
    expect(parseBackdateGrid([['CANCELLED'], ['DESCRIPTION', 'QTY'], ['X', 1]], 's').cancelledSheet).toBe(true);
  });
});

describe('client link', () => {
  const l = (code, name) => { const r = clientLink({ code, name }, clients); return [r.clientId, r.linkedBy]; };
  it('by code, else by the one active client of that name; never a guess', () => {
    expect(l('cus-1000-a0007', 'anything')).toEqual(['c1', 'code']);
    expect(l('', ' farmero ')).toEqual(['c1', 'name']);
    expect(l('', 'Twin')).toEqual(['', '']);
    expect(l('', 'FARMERO CAFE')).toEqual(['', '']);
    expect(l('', 'Gone Cafe')).toEqual(['', '']);
    expect(l('NOPE', 'FARMERO')).toEqual(['', '']);   // a wrong code is not overruled by the name
    expect(l('', '')).toEqual(['', '']);
  });
});
it('payment words', () => expect(['Credit', 'on account', 'A/R', ' GCash ', '', null].map(paymentFromSheet)).toEqual(['On Account', 'On Account', 'On Account', 'GCash', '', '']));

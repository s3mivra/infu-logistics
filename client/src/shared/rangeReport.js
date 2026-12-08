// The all-in-one report: every section once, as plain rows, so the PDF and the
// Excel file can never differ. Pure.
import { inventorySoldTable, inventoryOnHand } from './inventorySoldTable.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sum = (rows, k) => r2(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0));
// m: money, n: a number, otherwise text.
const M = (label) => ({ label, kind: 'm' }); const N = (label) => ({ label, kind: 'n' }); const T = (label) => ({ label, kind: 't' });

// Inventory sold as rows of numbers (the Excel sheet and the all-in-one share it).
export function inventorySoldSection(sold, inventory, opts) {
  const t = inventorySoldTable(sold.rows, inventory, { ...opts, money: (n) => n, number: (n) => Math.round(n * 1000) / 1000 });
  return {
    key: 'sold', title: 'Inventory sold', sheet: 'Inventory Sold', t,
    columns: [T('Code'), T('Item'), T('Unit'), N('Sold'), N('Stock now'), M('Unit cost'), M('SRP'), M('Cost total'), M('SRP total'), M('Margin')],
    rows: t.body.map((r) => r.map((v) => (v === '-' ? null : v))),
    total: [`TOTAL (${t.body.length} items)`, '', '', null, null, null, null, t.cost, t.srp, t.margin],
    notes: ['Net of refunds. SRP is today\'s price, before any client price or discount.',
      ...(t.noSrpCost > 0.004 ? [`Margin leaves out items with no SRP, which cost ${t.noSrpCost.toFixed(2)}.`] : []),
      ...(t.estimated ? ['* Includes sales that took no stock (backdated): worked out from the product, at today\'s cost.'] : []),
      ...((sold.unmatched || []).length ? [`Sold with no stock item behind it, not counted here: ${sold.unmatched.map((u) => `${u.name} (${u.amount.toFixed(2)})`).join(', ')}.`] : [])],
  };
}

// Stock sent to branches on "Stock Transfer" sales: left the shelf, not sold.
export function inventoryTransferredSection(sold, inventory, opts) {
  if (!sold?.transfers?.rows?.length) return null;
  const s = inventorySoldSection(sold.transfers, inventory, opts);
  return { ...s, key: 'transferred', title: 'Stock transferred out (not sold)', sheet: 'Stock Transferred',
    columns: s.columns.map((c, i) => (i === 3 ? { ...c, label: 'Transferred' } : c)),
    total: [`TOTAL TRANSFERRED (${s.t.body.length} items)`, ...s.total.slice(1)],
    notes: ['Stock sent to branches on sales paid by Stock Transfer. Owed back at cost (Due from Affiliates); not counted in the inventory sold.'] };
}

export function rangeReport({ sales, sold, expenses, money, inventory, date, unitOf, soldOpts }) {
  const tot = sales.totals || {}; const rows = sales.rows || [];
  const refunded = r2(tot.refunded); const net = r2((tot.total || 0) - refunded);
  const methods = Object.entries(tot.methods || {}).map(([method, amount]) => ({ method, amount: r2(amount) })).sort((a, b) => b.amount - a.amount);
  const inv = inventorySoldSection(sold, inventory, soldOpts);
  const { ar, ap, purchases } = money;
  const due = money.dueFrom?.books && (money.dueFrom.books.opening || money.dueFrom.books.added || money.dueFrom.books.reduced || money.dueFrom.books.closing) ? money.dueFrom.books : null;
  const hand = inventoryOnHand(inventory, soldOpts);
  const collections = sales.collections || [];
  const owed = sum(ar.owed, 'balance'); const owing = sum(ap.bills, 'balance');
  const bought = sum(purchases, 'amount');
  const diff = (books, list) => r2(books - list);

  const sections = [
    { key: 'sales', title: 'Sales', sheet: 'Sales', columns: [T('Date'), T('Customer ID'), T('Customer'), T('Order'), T('Paid by'), M('Gross'), M('After discount'), M('Refunded'), M('Net sales')],
      rows: rows.map((r) => [date(r.date), r.customerId || '', r.customerName || '', r.orderNumber, Object.keys(r.methods || {}).join(' + '), r2(r.subtotal), r2(r.total), r2(r.refunded), r2((r.total || 0) - (r.refunded || 0))]),
      total: [`TOTAL (${rows.length} orders)`, '', '', '', '', r2(tot.subtotal), r2(tot.total), refunded, net] },
    { key: 'methods', title: 'Sales by payment type', sheet: 'Sales by payment', columns: [T('Payment type'), M('Amount')], rows: methods.map((m) => [m.method, m.amount]), total: ['TOTAL', sum(methods, 'amount')],
      notes: ['As charged at the sale, before refunds. Credit and On Account are owed, not received.'] },
    inv,
    { key: 'hand', title: 'Inventory on hand today', sheet: 'Inventory On Hand', columns: [T('Code'), T('Item'), T('Unit'), N('On hand'), M('Unit cost'), M('SRP'), M('Cost total'), M('SRP total')],
      rows: hand.rows, total: [`TOTAL (${hand.rows.length} items)`, '', '', null, null, null, hand.cost, hand.srp],
      notes: ['The stock there is now, not at the end of the range. Items at zero are left out.'] },
    { key: 'collections', title: 'Collected on account in the range', sheet: 'Collections', columns: [T('Collected'), T('Customer'), T('Order'), T('Sale date'), T('Paid by'), T('Reference'), T('Status'), M('Amount')],
      rows: collections.map((c) => [date(c.date), c.customerName, c.orderNumber, date(c.saleDate), c.method, c.reference || '', c.status || '', r2(c.amount)]), total: [`TOTAL (${collections.length})`, '', '', '', '', '', '', sum(collections, 'amount')] },
    { key: 'ar', title: 'Accounts receivable - credit sales of the range, and older ones still owed', sheet: 'AR', columns: [T('Date'), T('Customer'), T('Order'), T('Type'), T('Due date'), M('Invoiced'), M('Paid'), M('Outstanding'), T('Status')],
      rows: (ar.all || ar.owed).map((o) => [date(o.date), o.customer + (o.affiliate ? ' (affiliate)' : ''), o.orderNumber, o.method || '', o.due ? date(o.due) : '', o.total, o.paid ?? r2((o.total || 0) - (o.balance || 0)), o.balance, o.status || (o.balance > 0.004 ? 'Outstanding' : 'Settled')]),
      total: [`TOTAL (${(ar.all || ar.owed).length})`, '', '', '', '', sum((ar.all || ar.owed), 'total'), sum((ar.all || ar.owed), 'paid'), sum((ar.all || ar.owed), 'balance'), ''],
      notes: ['Due date is when payment is expected. Paid and Outstanding are as of today: Settled means nothing is left to collect. Stock transfers are at cost (affiliate).'] },
    ...(ar.alreadyPaid.length ? [{ key: 'arpaid', title: 'Backdated sales in the range, already paid when sold', sheet: 'Backdated paid', columns: [T('Date'), T('Customer'), T('Order'), T('Paid by'), M('Amount')],
      rows: ar.alreadyPaid.map((o) => [date(o.date), o.customer, o.orderNumber, o.method || '', o.balance]), total: [`TOTAL (${ar.alreadyPaid.length})`, '', '', '', sum(ar.alreadyPaid, 'balance')],
      notes: ['Their money went straight to the bank, a wallet or checks. Nothing is owed on them, so they are not in the receivables above.'] }] : []),
    { key: 'ap', title: 'Accounts payable - bills we owe today', sheet: 'AP', columns: [T('Date'), T('Supplier'), T('Bill'), T('Reference'), T('Due'), M('Amount'), M('Balance')],
      rows: ap.bills.map((b) => [date(b.date), b.supplier, b.billNumber || '', b.reference, b.due ? date(b.due) : '', b.amount, b.balance]), total: [`TOTAL (${ap.bills.length})`, '', '', '', '', sum(ap.bills, 'amount'), owing] },
    { key: 'expcat', title: 'Expenses by category', sheet: 'Expenses by category', columns: [T('Code'), T('Category'), N('Entries'), M('Amount')],
      rows: expenses.byCategory.map((c) => [c.code, c.name || '', c.count, c.total]), total: ['TOTAL', '', null, r2(expenses.total)] },
    { key: 'expenses', title: 'Expenses', sheet: 'Expenses', columns: [T('Date'), T('Reference'), T('Category'), T('Description'), M('Amount')],
      rows: [...expenses.expenses].reverse().map((e) => [date(e.date), e.reference || '', e.categoryName || '', e.description || '', r2(e.amount)]), total: [`TOTAL (${expenses.expenses.length})`, '', '', '', sum(expenses.expenses, 'amount')],
      notes: expenses.expenses.length && Math.abs(sum(expenses.expenses, 'amount') - expenses.total) > 0.01 ? [`This list is cut short; the full total is ${r2(expenses.total).toFixed(2)} (by category, above).`] : [] },
    { key: 'purchases', title: 'Purchases', sheet: 'Purchases', columns: [T('Date'), T('Reference'), T('Supplier'), T('Code'), T('Item'), T('Unit'), N('Qty'), T('Kind'), M('Amount')],
      rows: purchases.map((p) => { const u = unitOf(p); return [date(p.date), p.reference, p.supplier, p.itemCode, p.itemName, u.unit, Math.round((p.qty / u.mult) * 1000) / 1000, p.kind, p.amount]; }), total: [`TOTAL (${purchases.length})`, '', '', '', '', '', null, '', bought],
      notes: ['Stock received in the range at cost, less returns to suppliers. "Recorded only" was entered without adding stock.'] },
    { key: 'books', title: 'What the books say', sheet: 'Books', columns: [T('Account'), M('Start of range'), M('Added'), M('Reduced'), M('End of range')],
      rows: [['Accounts Receivable (120)', ar.books.opening, ar.books.added, ar.books.reduced, ar.books.closing], ['Accounts Payable (220)', ap.books.opening, ap.books.added, ap.books.reduced, ap.books.closing],
        ...(due ? [['Due from Affiliates / Branches (170300)', due.opening, due.added, due.reduced, due.closing]] : [])],
      notes: ['The ledger at the end of the range. The A/R and A/P lists are as of today, so they match it only when the range ends today and nothing is posted outside the orders and bills.'] },
  ];
  // Stock transfers: moved to a branch, not sold - kept out of sales and
  // profit above and shown last, on their own.
  const trf = sales.transfers || []; const trfT = sales.transferTotals || {};
  const trfInv = inventoryTransferredSection(sold, inventory, soldOpts);
  if (trf.length) sections.push({ key: 'transfers', title: 'Stock transfers (not sales)', sheet: 'Stock Transfers', columns: [T('Date'), T('Order'), T('Branch / customer'), T('Type'), M('At SRP'), M('At cost')],
    rows: trf.map((x) => [date(x.date), x.orderNumber || '', x.customerName || '', x.method || 'Stock Transfer', x.srp == null ? null : r2(x.srp), x.cost == null ? null : r2(x.cost)]),
    total: [`TOTAL (${trf.length})`, '', '', '', r2(trfT.srp), r2(trfT.cost)],
    notes: ['Owed back by the branch at cost (Due from Affiliates / Branches). Not in sales, cost of sales or profit.'] });
  if (trfInv) sections.push(trfInv);
  const costed = r2(inv.t.cost);
  const summary = [
    ['Sales', null],
    ['Gross sales', r2(tot.subtotal)], ['Sales after discount', r2(tot.total)], ['Less refunded', -refunded], ['Net sales', net],
    ['Profit (estimate)', null],
    ['Net sales', net], ['Less cost of inventory sold', -costed], ['Gross profit', r2(net - costed)], ['Less expenses', -r2(expenses.total)], ['After expenses', r2(net - costed - r2(expenses.total))],
    ['Inventory', null],
    ['Inventory sold in the range, at cost', costed], ['Inventory sold in the range, at SRP', r2(inv.t.srp)],
    ['Inventory on hand today, at cost', hand.cost], ['Inventory on hand today, at SRP', hand.srp],
    ...(trf.length || trfInv || due ? [['Stock transfers (not sales)', null],
      ['Transfers in the range, at SRP', r2(trfT.srp)], ['Transfers in the range, at cost', r2(trfT.cost)],
      ...(due ? [['Due from affiliates, brought forward', due.opening], ['Add: transferred in the range, at cost', due.added], ['Less: settled in the range', -due.reduced], ['Due from affiliates, end of range', due.closing]] : []),
      ...(trfInv ? [['Inventory transferred out, at cost', r2(trfInv.t?.cost)], ['Inventory transferred out, at SRP', r2(trfInv.t?.srp)]] : [])] : []),
    ['Cash and credit', null],
    ['Sold on credit in the range', r2(tot.credit)], ['Collected on account in the range', sum(collections, 'amount')], ['Purchases in the range', bought],
    ['Owed, as of today', null],
    ['Accounts receivable', owed], ['Accounts payable (bills)', owing],
    ['Books at the end of the range', null],
    ['Accounts receivable', ar.books.closing], ['Accounts payable', ap.books.closing], ...(due ? [['Due from affiliates / branches', due.closing]] : []),
  ];
  const notes = ['Profit here is an estimate for the range: see the P&L for the books.',
    ...((sold.unmatched || []).length ? ['Some sales have no stock item behind them, so their cost is missing and profit is overstated.'] : []),
    ...(Math.abs(diff(ar.books.closing, owed)) > 0.01 ? [`A/R differs from the books by ${diff(ar.books.closing, owed).toFixed(2)}.`] : []),
    ...(Math.abs(diff(ap.books.closing, owing)) > 0.01 ? [`A/P differs from the books by ${diff(ap.books.closing, owing).toFixed(2)}.`] : [])];
  return { summary, notes, sections };
}

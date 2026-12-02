// Reads a backdated-sales sheet: a billing statement, the flat template, or our
// own export of auto-closed orders. Moved out of LedgerTab.jsx so that what the
// export writes can be tested against what the import reads.
import { isCancelledRow, isCancelledSheet, partitionCancelledGroups } from './backdateCancelled.js';
import { clientLink } from './clientLink.js';
import { roundMoney } from './money.js';

const ON_ACCOUNT = ['credit', 'onaccount', 'charge', 'ar'];
// A payment type as a sheet writes it, in the import's own words; '' when blank.
export const paymentFromSheet = (v) => {
  const t = String(v ?? '').trim();
  return ON_ACCOUNT.includes(t.toLowerCase().replace(/[^a-z]/g, '')) ? 'On Account' : t;
};

const bdNumify = (v) => { const n = parseFloat(String(v ?? '').replace(/[₱,\s]/g, '')); return Number.isFinite(n) ? n : 0; };
const bdNorm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Excel dates arrive as a JS Date (when the sheet used real date cells), a
// serial day-number (Excel's own epoch, 1899-12-30), or plain text.
const bdParseDate = (v) => {
  if (!v) return '';
  if (v instanceof Date) {
    // cellDates:true builds this from a LOCAL wall-clock construction (verified
    // empirically against this xlsx version), so .toISOString() (UTC getters)
    // silently rolls the date back a day for any timezone ahead of UTC. Local
    // getters undo exactly what was baked in, correctly, for any timezone.
    if (isNaN(v.getTime())) return '';
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 86400 * 1000)); return isNaN(d) ? '' : d.toISOString().slice(0, 10); }
  let s = String(v).trim();
  // Every date column in these sheets is MM/DD/YYYY (not DD/MM) - convert
  // explicitly instead of handing "M/D/YYYY" text to `new Date(...)`, which
  // reads it correctly in most engines but isn't guaranteed to everywhere
  // this string gets re-parsed (same class of bug fixed in the inventory
  // importer: a 2-digit year read as 19xx, or month/day silently flipped).
  const m2 = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/);
  if (m2) { const yy = parseInt(m2[3], 10); s = `${m2[1]}/${m2[2]}/${yy < 50 ? 2000 + yy : 1900 + yy}`; }
  const m3 = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m3) {
    const mo = parseInt(m3[1], 10), da = parseInt(m3[2], 10), yr = parseInt(m3[3], 10);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) s = `${yr}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
  }
  const d = new Date(s);
  return isNaN(d) ? '' : d.toISOString().slice(0, 10);
};

// Finds a "LABEL ... VALUE" pair anywhere in the sheet's top rows - the shape
// used by the real BILLING STATEMENT template (one transaction per sheet,
// with "INVOICE FOR" / "PAYABLE TO" / "TRANSACTION NO." / "Submitted date"
// written as labels ABOVE the item table, not as table columns). The value
// sits either later in the same row (e.g. "Submitted date", "", "", 46259)
// or directly below the label in the same column (e.g. "TRANSACTION NO."
// on one row, the actual number on the next).
const BD_ALL_LABEL_WORDS = ['transactionno', 'transno', 'invoiceno', 'payableto', 'invoicefor', 'submitteddate', 'termsofpayment', 'description', 'itemcode', 'unitprice', 'totalprice'];
const bdFindLabelValue = (grid, aliases) => {
  for (let r = 0; r < Math.min(grid.length, 60); r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      const cell = bdNorm(row[c]);
      if (!cell || !aliases.some(a => cell.includes(a))) continue;
      // Prefer directly below the label (the layout most of these fields
      // use) before scanning right, so a blank field (e.g. an unused
      // "PAYABLE TO") doesn't grab the NEXT label sitting further along the
      // same row as if it were its value.
      const below = (grid[r + 1] || [])[c];
      if (below !== '' && below != null) return below;
      for (let c2 = c + 1; c2 < row.length; c2++) {
        const v = row[c2];
        if (v === '' || v == null) continue;
        if (BD_ALL_LABEL_WORDS.some(w => bdNorm(v).includes(w))) break; // hit another label, not a value
        return v;
      }
    }
  }
  return '';
};

// Same-row-only lookup, for fields whose label and value sit side by side
// (e.g. "DELIVERY FEE | ₱0.00") on a template that also has a large MERGED
// Grand Total cell sitting just below that row. bdFindLabelValue's
// check-below-first behavior would grab that merged total instead of the
// real (often zero) value beside the label, doubling the imported total -
// so fields like this must never look below, only rightward on their own row.
const bdFindLabelValueSameRow = (grid, aliases) => {
  for (let r = 0; r < Math.min(grid.length, 80); r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      const cell = bdNorm(row[c]);
      if (!cell || !aliases.some(a => cell.includes(a))) continue;
      for (let c2 = c + 1; c2 < row.length; c2++) {
        const v = row[c2];
        if (v === '' || v == null) continue;
        return v;
      }
    }
  }
  return '';
};

// The grand total: the first amount BELOW the "DELIVERY FEE" row (the big
// merged cell the billing statement puts there), in any column. That is the
// figure the customer was billed - after the discount and with the delivery
// fee - so it is taken as the sale's total rather than rebuilt from the
// item lines, which missed the sheet's DISCOUNT line. Null when the sheet
// has no such row.
const bdFindGrandTotal = (grid) => {
  for (let r = 0; r < Math.min(grid.length, 120); r++) {
    const row = grid[r] || [];
    if (!row.some(c => ['deliveryfee', 'freight', 'shippingfee', 'deliverycharge'].some(a => bdNorm(c).includes(a)))) continue;
    for (let r2 = r + 1; r2 < Math.min(grid.length, r + 6); r2++) {
      // Only a cell that IS an amount ("₱21,698.18", 21698.18) - the same
      // rows carry the Terms text ("within 24-48 hours"), whose digits
      // must never be read as a total. Rightmost first: the total sits on
      // the right, the terms on the left.
      const row2 = grid[r2] || [];
      for (let c2 = row2.length - 1; c2 >= 0; c2--) {
        const v = row2[c2];
        if (v === '' || v == null) continue;
        const isAmount = typeof v === 'number' || /^\s*(PHP|Php|₱|P)?\s*-?[\d,]+(\.\d+)?\s*$/.test(String(v));
        if (!isAmount) continue;
        const n = bdNumify(typeof v === 'number' ? v : String(v).replace(/^\s*(PHP|Php|P)\s*/, ''));
        if (n > 0) return n;
      }
    }
    return null;
  }
  return null;
};

// Parses ONE sheet's grid (array-of-arrays) into { groups, skipped }. Used
// for both the single-sheet fast path and each sheet picked in the
// multi-sheet picker below.
export const parseBackdateGrid = (grid, sheetName, { products = [], clients = [] } = {}) => {
  let hIdx = -1;
  for (let i = 0; i < Math.min(grid.length, 40); i++) {
    const cells = (grid[i] || []).map(bdNorm);
    if (cells.some(c => c.includes('description') || c === 'item') && cells.some(c => c === 'qty' || c.includes('quantity'))) { hIdx = i; break; }
  }
  if (hIdx === -1) return { groups: [], skipped: 0, noHeader: true };

  const header = (grid[hIdx] || []).map(bdNorm);
  const col = (aliases) => header.findIndex(c => aliases.some(a => c.includes(a)));
  const idx = {
    transNo: col(['transactionno', 'transno', 'invoiceno', 'transactionnumber']),
    client:  col(['payableto', 'client', 'customer', 'invoicefor']),
    date:    col(['submitteddate', 'date']),
    code:    col(['code', 'itemcode']),
    desc:    col(['description']),
    qty:     header.findIndex(c => c === 'qty' || c.includes('quantity')),
    price:   col(['unitprice', 'price']),
    // A column of their own (our export), so each sale keeps its own.
    terms:    col(['termsofpayment']),
    clientCode: col(['clientcode']),
    discount: col(['orderdiscount']),
    delivery: col(['deliveryfee']),
    reference: col(['paymentreference']),
    again: col(['enteredagainas']),
  };
  // The plain "code" column is the item's, never the client's.
  idx.code = header.findIndex((c, i) => i !== idx.clientCode && (c.includes('code')));
  if (idx.client === idx.clientCode) idx.client = header.findIndex((c, i) => i !== idx.clientCode && ['payableto', 'client', 'customer', 'invoicefor'].some(a => c.includes(a)));
  if (idx.desc < 0) idx.desc = header.findIndex(c => c === 'item' || c === 'product');

  // The real template writes transaction no. / client / date as labels
  // ABOVE the item table (once per sheet) rather than as table columns, so
  // look for them there first - "PAYABLE TO" is usually left blank in
  // practice, with the actual client name under "INVOICE FOR" instead.
  const sheetTrans = idx.transNo < 0 ? String(bdFindLabelValue(grid, ['transactionno', 'transno', 'invoiceno']) ?? '').trim() : '';
  const sheetClient = idx.client < 0
    ? (String(bdFindLabelValue(grid, ['payableto']) ?? '').trim() || String(bdFindLabelValue(grid, ['invoicefor']) ?? '').trim())
    : '';
  const sheetDate = idx.date < 0 ? bdFindLabelValue(grid, ['submitteddate', 'date']) : '';
  // If the sheet leaves "Terms of Payment" blank, we don't know how this
  // sale was actually paid - don't silently default it to Cash. Flag the
  // sheet's group(s) so finishBackdateImport routes them to the review
  // queue instead of the ready-to-import preview.
  const needsPaymentMethod = !String(bdFindLabelValue(grid, ['termsofpayment']) ?? '').trim();
  // Some billing statements carry a delivery/freight fee as its own labeled
  // value alongside Transaction No./Submitted Date, on top of the item
  // lines. Summing item lines alone and calling that "the total" undercounts
  // by exactly this amount for those sheets - it needs to ride along and
  // add onto the total the same way the live POS delivery fee now does
  // (see POST /api/orders and createBackdatedSale server-side).
  const sheetDeliveryFee = idx.delivery >= 0 ? 0 : bdNumify(bdFindLabelValueSameRow(grid, ['deliveryfee', 'freight', 'shippingfee', 'deliverycharge']));
  const sheetGrandTotal = idx.delivery >= 0 ? null : bdFindGrandTotal(grid);

  // Transaction/client/date usually only repeat on the FIRST row of a sale
  // (exactly how a flat-columns import lays them out) - carry the
  // last-seen value forward onto the item-only rows that follow. Sheet-level
  // label values (above) seed the default so the label/value template works
  // even though nothing repeats per-row there.
  // A sale annotated CANCELLED never happened. Importing it books revenue
  // for nothing, and because it arrives backdated it is easy to miss later.
  // A stamp in the header block voids the whole sheet; a note beside one
  // line voids only that line (see shared/backdateCancelled).
  if (isCancelledSheet(grid, hIdx)) {
    return { groups: [], skipped: 0, cancelled: 0, cancelledSheet: true, noHeader: false };
  }

  const byTrans = new Map();
  let skipped = 0;
  let cancelled = 0;
  let curTrans = sheetTrans, curClient = sheetClient, curDate = sheetDate;
  for (let i = hIdx + 1; i < grid.length; i++) {
    const row = grid[i] || [];
    // Counted separately from `skipped`: a malformed row is a data problem,
    // a cancelled row is the sheet working as intended. Lumping them
    // together hides whether the import did the right thing.
    if (isCancelledRow(row)) { cancelled++; continue; }
    const desc = idx.desc >= 0 ? String(row[idx.desc] ?? '').trim() : '';
    const qty = idx.qty >= 0 ? bdNumify(row[idx.qty]) : 0;
    const rowTrans = idx.transNo >= 0 ? String(row[idx.transNo] ?? '').trim() : '';
    const rowClient = idx.client >= 0 ? String(row[idx.client] ?? '').trim() : '';
    const rowDate = idx.date >= 0 ? row[idx.date] : '';
    if (rowTrans) curTrans = rowTrans;
    if (rowClient) curClient = rowClient;
    if (rowDate) curDate = rowDate;
    if (!desc || qty <= 0) { if (desc || qty) skipped++; continue; }

    const key = curTrans || (curClient && curDate ? `${curClient}|${curDate}` : `row-${sheetName}-${i}`);
    if (!byTrans.has(key)) byTrans.set(key, { transNo: curTrans, client: curClient, date: bdParseDate(curDate), sheet: sheetName, items: [] });
    const g = byTrans.get(key);
    const cellOf = (k) => (idx[k] >= 0 ? String(row[idx[k]] ?? '').trim() : '');
    if (cellOf('terms')) g.terms = cellOf('terms');
    if (cellOf('clientCode')) g.clientCode = cellOf('clientCode');
    if (cellOf('reference')) g.payRef = cellOf('reference');
    if (cellOf('again')) g.enteredAgainAs = cellOf('again');
    if (cellOf('discount')) g.ownDiscount = bdNumify(cellOf('discount'));
    if (cellOf('delivery')) g.ownDelivery = bdNumify(cellOf('delivery'));
    byTrans.get(key).items.push({
      code: idx.code >= 0 ? String(row[idx.code] ?? '').trim() : '',
      name: desc, quantity: qty,
      price: idx.price >= 0 ? bdNumify(row[idx.price]) : 0,
    });
  }

  const groups = [...byTrans.values()].filter(g => g.items.length).map(g => {
    const items = g.items.map(it => {
      const match = (products || []).find(p => (it.code && p.productCode === it.code) || p.name.toLowerCase() === it.name.toLowerCase());
      return { ...it, productId: match?._id || null, productCode: match?.productCode || it.code || null, matched: !!match };
    });
    const itemsTotal = roundMoney(items.reduce((s, x) => s + x.price * x.quantity, 0));
    const deliveryFee = idx.delivery >= 0 ? (g.ownDelivery || 0) : sheetDeliveryFee;
    const built = roundMoney(itemsTotal + deliveryFee);
    // One sale per sheet carries the sheet's grand total; the gap between
    // it and the item lines is the sheet's discount, sent as pesos.
    const oneSale = byTrans.size === 1;
    const discountAmount = idx.discount >= 0 ? Math.min(built, roundMoney(Math.max(0, g.ownDiscount || 0)))
      : oneSale && sheetGrandTotal != null ? roundMoney(Math.max(0, built - sheetGrandTotal)) : 0;
    const { ownDiscount: _d, ownDelivery: _f, terms, payRef, ...rest } = g;
    const method = idx.terms >= 0 ? paymentFromSheet(terms) : '';
    return { ...rest, items, deliveryFee, discountAmount, total: roundMoney(built - discountAmount), sheetTotal: oneSale ? sheetGrandTotal : null,
      needsPaymentMethod: idx.terms >= 0 ? !method : needsPaymentMethod,
      ...(method ? { paymentMethod: method } : {}),
      ...(payRef ? (method === 'Check' ? { checkNumber: payRef } : { reference: payRef }) : {}),
      ...(g.enteredAgainAs ? { leftOut: true } : {}),
      ...clientLink({ code: g.clientCode, name: g.client }, clients) };
  });
  // A group whose transaction no. or client carries the mark - someone wrote
  // "INV-1042 CANCELLED" rather than annotating each line.
  const { kept, cancelled: cancelledGroups } = partitionCancelledGroups(groups);
  return { groups: kept, skipped, cancelled: cancelled + cancelledGroups.length, noHeader: false };
};

// The A/P screen as an Excel file: who is owed, and every entry behind it.
import { dateStr } from '../../shared/businessDay.js';
import { roundMoney } from '../../shared/money.js';

const num = (v) => roundMoney(Number(v) || 0);
const sum = (rows, k) => num(rows.reduce((t, r) => t + (Number(r[k]) || 0), 0));

export function apSheets(data, { q = '', unpaidOnly = false } = {}, today) {
  const want = String(q).trim().toUpperCase();
  const has = (...v) => !want || v.some((x) => String(x || '').toUpperCase().includes(want));
  const suppliers = (data.bySupplier || []).filter((s) => (!unpaidOnly || s.balance > 0.004) && has(s.supplier));
  const entries = (data.recent || []).filter((e) => has(e.supplierName, e.reference, e.description));
  const only = [want && `search "${String(q).trim()}"`, unpaidOnly && 'suppliers still owed'].filter(Boolean);
  return [
    ['By supplier', [['Accounts payable', today], [only.length ? `Only ${only.join(', ')}` : 'All suppliers with a balance'], ['Owed in the books, all suppliers', num(data.outstandingBalance)], [],
      ['Supplier', 'Entries', 'Purchased', 'Paid', 'Balance'],
      ...suppliers.map((s) => [s.supplier, Number(s.entries) || 0, num(s.incurred), num(s.paid), num(s.balance)]),
      ['Total', sum(suppliers, 'entries'), sum(suppliers, 'incurred'), sum(suppliers, 'paid'), sum(suppliers, 'balance')]]],
    ['Entries', [['Every accounts payable entry', today], [want ? `Only search "${String(q).trim()}"` : 'All entries, paid suppliers too'], [],
      ['Date', 'Reference', 'Supplier', 'Description', 'Purchased', 'Paid'],
      ...entries.map((e) => [e.date ? dateStr(e.date) : '', e.reference || '', e.supplierName || '', e.description || '', num(e.credit), num(e.debit)]),
      ['Total', '', '', '', sum(entries, 'credit'), sum(entries, 'debit')]]],
  ];
}

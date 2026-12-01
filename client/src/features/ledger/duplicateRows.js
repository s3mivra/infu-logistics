// The duplicate sales check's rows for its PDF and Excel files.
export const LEVELS = [
  ['certain', 'Almost certain', 'The same reference, or the same customer, items, total and day'],
  ['likely', 'Likely', 'The same customer and items, total within a peso, up to 3 days apart'],
  ['possible', 'Possible', 'The same customer and total up to 7 days apart, or a near name'],
  ['regular', 'Regular orders', 'Looks alike, but it is how this customer always orders'],
];
export const DUPLICATE_COLUMNS = ['Group', 'Level', 'Why', 'Suggested', 'Order', 'Reference', 'Customer', 'Date', 'Payment', 'Total', 'Owed', 'Collected', 'Source', 'Entered by', 'Took stock', 'Items'];
export const duplicateRows = (data) => data.groups.flatMap((g, i) => g.sales.map((s) => [
  i + 1, g.level, g.why, s._id === g.keep ? 'Keep' : 'Check', s.orderNumber, s.importRef, s.customer, s.day, s.paymentMethod, s.total, s.owed, s.collected, s.source, s.enteredBy, s.tookStock ? 'Yes' : 'No', s.items.join(', '),
]));

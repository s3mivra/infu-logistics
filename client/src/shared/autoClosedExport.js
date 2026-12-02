// Auto-closed orders as the sheet Backdated Sales -> Import Excel reads.
import { roundMoney } from './money.js';

export const BACKDATE_COLUMNS = ['TRANSACTION NO.', 'PAYABLE TO', 'CLIENT CODE', 'SUBMITTED DATE', 'TERMS OF PAYMENT', 'PAYMENT REFERENCE', 'ITEM CODE', 'DESCRIPTION', 'QTY', 'UNIT PRICE', 'ORDER DISCOUNT', 'DELIVERY FEE', 'ENTERED AGAIN AS'];

// One row per item; the order's own figures on its first row. Discounts of every
// kind go out as one amount, so the order comes back at exactly what it was.
export function autoClosedRows(orders) {
  return orders.flatMap((o) => {
    const items = (o.items || []).filter((i) => Number(i.quantity) > 0);
    const each = (i) => roundMoney((Number(i.price) || 0) + (i.selectedAddOns || []).reduce((s, a) => s + (Number(a.price) || 0), 0));
    const fee = roundMoney(o.deliveryFee);
    const gross = roundMoney(items.reduce((s, i) => s + each(i) * Number(i.quantity), 0));
    const discount = Math.max(0, roundMoney(gross + fee - (Number(o.total) || 0)));
    return items.map((i, n) => [
      ...(n ? ['', '', '', '', '', ''] : [o.orderNumber, o.customerName || 'Walk-in', o.clientCode || '', o.day, o.paymentMethod || '', o.paymentReference || '']),
      i.productCode || '', i.name, Number(i.quantity), each(i), ...(n ? ['', '', ''] : [discount, fee, o.enteredAgainAs || '']),
    ]);
  });
}
// An order whose total is above its items (VAT added on top, say) cannot come back
// at the same total: say which, rather than bring it back short.
export const cannotMatch = (orders) => orders.filter((o) => {
  const gross = (o.items || []).reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.quantity) || 0) + (i.selectedAddOns || []).reduce((t, a) => t + (Number(a.price) || 0), 0) * (Number(i.quantity) || 0), 0);
  return !(o.items || []).length || (Number(o.total) || 0) - gross - (Number(o.deliveryFee) || 0) > 0.05;
});

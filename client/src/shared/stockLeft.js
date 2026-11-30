// "12 pcs left" / "Out of stock", in the unit an item is counted in (from itemDisplay).
export const stockLeft = (d) => (d.packQty > 0
  ? `${d.packQty.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${d.isPacked ? 'pcs' : d.unit} left`
  : 'Out of stock');

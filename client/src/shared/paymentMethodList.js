// The one list of payment methods staff pick from - the till's manual order,
// backdated sales, partial delivery, change payment, collections and split
// payments. Each screen had its own copy and they had drifted (6 methods on
// backdating, 9 elsewhere; "Credit" on some, "On Account" on others - the
// server treats both as A/R). Change it here and every screen follows.
export const STAFF_METHODS = ['Cash', 'Bank Transfer', 'Check', 'GCash', 'Maya', 'Maribank', 'Other E-Wallet', 'QR', 'On Account'];
export const STAFF_METHODS_WITH_SPLIT = [...STAFF_METHODS, 'Split'];

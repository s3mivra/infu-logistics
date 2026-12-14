// One rule for when money needs a reference number.
//
// Cash in a drawer is counted, so it needs none. Money through a bank, an
// e-wallet / QR or a check only ties out against a statement if it carries the
// transaction id or check number - so those need one, in every place money
// moves: sales, collections, bill and A/P payments, refunds, advances and
// deposits. Each of those places had its own copy of this rule, and several
// had none.

const NON_CASH_METHOD = /\b(bank|transfer|gcash|maya|maribank|e-?wallet|qr|check|cheque|card|online)\b/i;

// accountCode: the account the money goes into / out of (e.g. '112001').
// method: the payment method's name when there is no account (e.g. 'GCash').
export function referenceRequired({ accountCode, method } = {}) {
  const code = String(accountCode || '').trim();
  if (code) return /^11[235]/.test(code);   // 112 Bank, 113 E-wallet / QR, 115 Checks
  return NON_CASH_METHOD.test(String(method || ''));
}

export const isCheck = ({ accountCode, method } = {}) => /^115/.test(String(accountCode || '')) || /\b(check|cheque)\b/i.test(String(method || ''));

// The refusal, or '' when the reference is there or not needed.
export function missingReference({ accountCode, method, reference } = {}) {
  if (String(reference || '').trim()) return '';
  if (!referenceRequired({ accountCode, method })) return '';
  return isCheck({ accountCode, method })
    ? 'A check number is required for a check payment.'
    : 'A reference number is required for a bank, e-wallet or QR payment (the transaction ID), so it can be matched to the statement.';
}

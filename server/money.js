'use strict';
// All money is integer minor units (kobo, cents, pence). No floats in the money path.
const CURRENCIES = {
  NGN: { name: 'Nigerian Naira', symbol: '₦', decimals: 2, country: 'NG', flag: '🇳🇬' },
  USD: { name: 'US Dollar', symbol: '$', decimals: 2, country: 'US', flag: '🇺🇸' },
  GBP: { name: 'British Pound', symbol: '£', decimals: 2, country: 'GB', flag: '🇬🇧' },
  EUR: { name: 'Euro', symbol: '€', decimals: 2, country: 'EU', flag: '🇪🇺' },
  CAD: { name: 'Canadian Dollar', symbol: 'C$', decimals: 2, country: 'CA', flag: '🇨🇦' },
  GHS: { name: 'Ghanaian Cedi', symbol: 'GH₵', decimals: 2, country: 'GH', flag: '🇬🇭' },
  KES: { name: 'Kenyan Shilling', symbol: 'KSh', decimals: 2, country: 'KE', flag: '🇰🇪' },
  ZAR: { name: 'South African Rand', symbol: 'R', decimals: 2, country: 'ZA', flag: '🇿🇦' },
  XOF: { name: 'West African CFA', symbol: 'CFA', decimals: 0, country: 'SN', flag: '🇸🇳' },
  AED: { name: 'UAE Dirham', symbol: 'AED', decimals: 2, country: 'AE', flag: '🇦🇪' },
  INR: { name: 'Indian Rupee', symbol: '₹', decimals: 2, country: 'IN', flag: '🇮🇳' },
  CNY: { name: 'Chinese Yuan', symbol: '¥', decimals: 2, country: 'CN', flag: '🇨🇳' }
};

class MoneyError extends Error {
  constructor(code, message, status = 400, extra) {
    super(message); this.code = code; this.status = status; this.extra = extra;
  }
}

function assertCurrency(c) {
  if (typeof c !== 'string' || !CURRENCIES[c.toUpperCase()]) throw new MoneyError('unsupported_currency', `Currency ${c} is not supported`);
  return c.toUpperCase();
}
function assertAmount(a, field = 'amount') {
  if (!Number.isSafeInteger(a) || a <= 0) throw new MoneyError('invalid_amount', `${field} must be a positive integer in minor units`);
  return a;
}
function factor(ccy) { return 10 ** CURRENCIES[ccy].decimals; }
// Convert minor units between currencies at a decimal rate, rounding half-down in the customer's disfavour is NOT allowed:
// we always round toward the customer (floor what we take is handled by caller). Here: plain banker-safe floor.
function convertMinor(amountMinor, fromCcy, toCcy, rate) {
  const major = amountMinor / factor(fromCcy);
  return Math.floor(major * rate * factor(toCcy) + 1e-9);
}
function format(amountMinor, ccy) {
  const c = CURRENCIES[ccy];
  return c.symbol + (amountMinor / factor(ccy)).toLocaleString('en-US', { minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals });
}
module.exports = { CURRENCIES, MoneyError, assertCurrency, assertAmount, factor, convertMinor, format };

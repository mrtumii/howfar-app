'use strict';
// Payment rails registry + router + sandbox provider adapter.
// Every provider implements the same four methods: fund(), payout(), verify(), reverse(). Routing is data, not code:
// adding a real provider for a corridor means implementing the adapter and pointing the rail at it.
const { MoneyError, CURRENCIES, factor } = require('./money');

const EU = ['AT','BE','CY','DE','EE','ES','FI','FR','GR','HR','IE','IT','LT','LU','LV','MT','NL','PT','SI','SK','EU'];
const AFRICA_CCY = new Set(['NGN', 'GHS', 'KES', 'XOF', 'ZAR']);

const v = {
  digits: (n, min, max = min) => (s) => typeof s === 'string' && new RegExp(`^\\d{${min},${max}}$`).test(s),
  iban: (s) => {
    if (typeof s !== 'string') return false;
    const x = s.replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(x)) return false;
    const r = (x.slice(4) + x.slice(0, 4)).replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
    let m = 0; for (const ch of r) m = (m * 10 + Number(ch)) % 97;
    return m === 1;
  },
  aba: (s) => {
    if (!/^\d{9}$/.test(s || '')) return false;
    const d = s.split('').map(Number);
    return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0;
  },
  bic: (s) => typeof s === 'string' && /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s),
  msisdn: (s) => typeof s === 'string' && /^\+?\d{9,15}$/.test(s.replace(/\s/g, '')),
  email: (s) => typeof s === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s),
  vpa: (s) => typeof s === 'string' && /^[\w.-]{2,}@[a-z]{2,}$/i.test(s),
  handle: (s) => typeof s === 'string' && /^@?[a-z0-9_]{3,20}$/i.test(s)
};

// fee: fixed is in the rail's own currency (major units), pct in basis points of the send amount.
const RAILS = {
  HOWFAR:    { name: 'Howfar instant', currencies: '*', countries: '*', eta: 0, fee: { fixed: 0, ccy: 'USD', bps: 0 }, fields: { handle: v.handle }, internal: true },
  NIP:       { name: 'NIBSS Instant Payment', currencies: ['NGN'], countries: ['NG'], eta: 5, fee: { tiers: [[5000, 10], [50000, 25], [Infinity, 50]], ccy: 'NGN', bps: 0 }, fields: { bank_code: v.digits(0, 3, 6), account_number: v.digits(0, 10) } },
  ENAIRA:    { name: 'eNaira CBDC', currencies: ['NGN'], countries: ['NG'], eta: 3, fee: { fixed: 0, ccy: 'NGN', bps: 0 }, fields: { wallet_id: v.digits(0, 8, 12) } },
  FPS:       { name: 'UK Faster Payments', currencies: ['GBP'], countries: ['GB'], eta: 10, fee: { fixed: 0.25, ccy: 'GBP', bps: 0 }, fields: { sort_code: v.digits(0, 6), account_number: v.digits(0, 8) } },
  SEPA_INST: { name: 'SEPA Instant', currencies: ['EUR'], countries: EU, eta: 10, fee: { fixed: 0.3, ccy: 'EUR', bps: 0 }, fields: { iban: v.iban } },
  ACH:       { name: 'US ACH (same day)', currencies: ['USD'], countries: ['US'], eta: 6 * 3600, fee: { fixed: 0.5, ccy: 'USD', bps: 0 }, fields: { routing_number: v.aba, account_number: v.digits(0, 4, 17) } },
  INTERAC:   { name: 'Interac e-Transfer', currencies: ['CAD'], countries: ['CA'], eta: 30, fee: { fixed: 0.5, ccy: 'CAD', bps: 0 }, fields: { email: v.email } },
  MPESA:     { name: 'M-Pesa', currencies: ['KES'], countries: ['KE'], eta: 5, fee: { fixed: 0, ccy: 'KES', bps: 50 }, fields: { msisdn: v.msisdn } },
  MOMO:      { name: 'Mobile Money (MTN/Telecel)', currencies: ['GHS', 'XOF'], countries: ['GH', 'SN', 'CI', 'BJ', 'TG'], eta: 5, fee: { fixed: 0, ccy: 'GHS', bps: 50 }, fields: { msisdn: v.msisdn } },
  PAPSS:     { name: 'PAPSS (Pan-African)', currencies: ['NGN', 'GHS', 'KES', 'XOF', 'ZAR'], countries: ['NG', 'GH', 'KE', 'SN', 'CI', 'ZA', 'BJ', 'TG'], eta: 120, fee: { fixed: 0, ccy: 'USD', bps: 30 }, fields: { bank_code: v.digits(0, 3, 8), account_number: v.digits(0, 6, 16) }, africaOnly: true },
  UPI:       { name: 'UPI', currencies: ['INR'], countries: ['IN'], eta: 10, fee: { fixed: 0, ccy: 'INR', bps: 40 }, fields: { vpa: v.vpa } },
  SWIFT:     { name: 'SWIFT gpi', currencies: '*', countries: '*', eta: 36 * 3600, fee: { fixed: 8, ccy: 'USD', bps: 10 }, fields: { bic: v.bic, account_number: (s) => typeof s === 'string' && /^[A-Z0-9]{6,34}$/i.test(s.replace(/\s/g, '')) } }
};

// Fee in source-currency minor units. `mid(from, to)` returns the mid rate used to convert fixed fees.
function railFee(rail, sendMinor, sourceCcy, mid) {
  const f = RAILS[rail].fee;
  const sendInFeeCcy = (sendMinor / factor(sourceCcy)) * mid(sourceCcy, f.ccy);
  const fixedMajor = f.tiers ? f.tiers.find(([cap]) => sendInFeeCcy <= cap)[1] : (f.fixed || 0);
  const fixed = fixedMajor ? Math.ceil(fixedMajor * mid(f.ccy, sourceCcy) * factor(sourceCcy) - 1e-9) : 0;
  return fixed + Math.ceil(sendMinor * f.bps / 10_000);
}

function eligibleRails({ destCurrency, destCountry, sourceCurrency }) {
  return Object.entries(RAILS)
    .filter(([, r]) => !r.internal)
    .filter(([, r]) => r.currencies === '*' || r.currencies.includes(destCurrency))
    .filter(([, r]) => r.countries === '*' || r.countries.includes(destCountry))
    // PAPSS settles intra-African cross-currency payments in local currency, avoiding a USD leg.
    .filter(([, r]) => !r.africaOnly || (AFRICA_CCY.has(sourceCurrency) && AFRICA_CCY.has(destCurrency) && sourceCurrency !== destCurrency))
    .map(([k]) => k);
}

function validateBeneficiary(rail, details) {
  const r = RAILS[rail];
  if (!r) throw new MoneyError('unknown_rail', `Unknown rail ${rail}`);
  if (!details || typeof details !== 'object') throw new MoneyError('invalid_beneficiary', 'Beneficiary details are required');
  const bad = Object.entries(r.fields).filter(([f, ok]) => !ok(details[f])).map(([f]) => f);
  if (bad.length) throw new MoneyError('invalid_beneficiary', `Check these beneficiary fields for ${r.name}: ${bad.join(', ')}`, 400, { fields: bad });
  return true;
}

const { SandboxProvider, luhn } = require('./providers/sandbox');

module.exports = { RAILS, eligibleRails, validateBeneficiary, railFee, SandboxProvider, luhn, validators: v, AFRICA_CCY };

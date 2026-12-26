'use strict';
// Sandbox provider: behaves like a real aggregator (async, reference-based, webhook-style confirmation)
// with deterministic failure triggers. Used by default and in tests.
const crypto = require('node:crypto');
const { factor } = require('../money');

function luhn(n) {
  if (!/^\d{12,19}$/.test(n)) return false;
  let sum = 0, alt = false;
  for (let i = n.length - 1; i >= 0; i--) { let d = +n[i]; if (alt) { d *= 2; if (d > 9) d -= 9; } sum += d; alt = !alt; }
  return sum % 10 === 0;
}

const BILLS = {
  airtime: [
    { biller_code: 'MTN', item_code: 'MTN-AIRTIME', name: 'MTN Airtime', amount: 0, label: 'Phone number', fee: 0 },
    { biller_code: 'AIRTEL', item_code: 'AIRTEL-AIRTIME', name: 'Airtel Airtime', amount: 0, label: 'Phone number', fee: 0 },
    { biller_code: 'GLO', item_code: 'GLO-AIRTIME', name: 'Glo Airtime', amount: 0, label: 'Phone number', fee: 0 },
    { biller_code: '9MOBILE', item_code: '9MOBILE-AIRTIME', name: '9mobile Airtime', amount: 0, label: 'Phone number', fee: 0 }
  ],
  data: [
    { biller_code: 'MTN', item_code: 'MTN-1GB', name: 'MTN 1GB · 1 day', amount: 350_00, label: 'Phone number', fee: 0 },
    { biller_code: 'MTN', item_code: 'MTN-5GB', name: 'MTN 5GB · 30 days', amount: 3_500_00, label: 'Phone number', fee: 0 },
    { biller_code: 'AIRTEL', item_code: 'AIRTEL-10GB', name: 'Airtel 10GB · 30 days', amount: 5_000_00, label: 'Phone number', fee: 0 },
    { biller_code: 'GLO', item_code: 'GLO-7GB', name: 'Glo 7.5GB · 30 days', amount: 2_500_00, label: 'Phone number', fee: 0 }
  ],
  electricity: [
    { biller_code: 'IKEDC', item_code: 'IKEDC-PREPAID', name: 'Ikeja Electric · Prepaid', amount: 0, label: 'Meter number', fee: 100_00 },
    { biller_code: 'EKEDC', item_code: 'EKEDC-PREPAID', name: 'Eko Electric · Prepaid', amount: 0, label: 'Meter number', fee: 100_00 },
    { biller_code: 'AEDC', item_code: 'AEDC-PREPAID', name: 'Abuja Electric · Prepaid', amount: 0, label: 'Meter number', fee: 100_00 }
  ],
  tv: [
    { biller_code: 'DSTV', item_code: 'DSTV-COMPACT', name: 'DStv Compact', amount: 15_700_00, label: 'Smartcard number', fee: 0 },
    { biller_code: 'GOTV', item_code: 'GOTV-MAX', name: 'GOtv Max', amount: 7_200_00, label: 'IUC number', fee: 0 },
    { biller_code: 'STARTIMES', item_code: 'STARTIMES-CLASSIC', name: 'StarTimes Classic', amount: 5_500_00, label: 'Smartcard number', fee: 0 }
  ]
};

class SandboxProvider {
  constructor({ timeScale = Number(process.env.HOWFAR_TIME_SCALE ?? 0.002), maxDelayMs = 12_000 } = {}) {
    this.name = 'sandbox'; this.live = false;
    this.timeScale = timeScale; this.maxDelayMs = maxDelayMs; this.calls = []; this.inbound = new Map(); this.declineTokens = new Set();
  }
  delayFor(etaSeconds) { return this.timeScale === 0 ? 0 : Math.min(this.maxDelayMs, Math.max(800, etaSeconds * 1000 * this.timeScale)); }
  pollAfterMs() { return this.timeScale === 0 ? 0 : 1000; }
  ref(prefix) { return prefix + '-' + crypto.randomBytes(5).toString('hex').toUpperCase(); }
  supports() { return true; }

  async nameEnquiry(rail, details) {
    const key = Object.values(details || {}).join('|');
    const names = ['ADAEZE N. OKONKWO', 'KWAME MENSAH', 'SARAH J. COLLINS', 'JEAN-LUC MARTIN', 'WANJIRU KAMAU', 'TUNDE BAKARE'];
    const i = parseInt(crypto.createHash('sha1').update(key).digest('hex').slice(0, 4), 16) % names.length;
    return { account_name: names[i], match: 'sandbox' };
  }
  async fund({ method, amount, currency }) {
    this.calls.push(['fund', method, amount, currency]);
    return { provider_ref: this.ref('CHG'), status: 'pending' };
  }
  async refund() { return { status: 'processed' }; }
  async verifyRefund() { return { status: 'processed' }; }
  async verifyCharge(chg) {
    if (chg.method === 'card_token' && this.declineTokens.has(chg.provider_ref)) return { status: 'failed' };
    return { status: 'successful', amount: chg.amount, currency: chg.currency, card: chg.method === 'card' ? { token: 'flw-t1nf-' + crypto.randomBytes(6).toString('hex'), last4: '4242', brand: 'visa', expiry: '09/30' } : null };
  }
  // ---- static virtual accounts ----
  async createVirtualAccount({ ref, user }) {
    const n = '99' + String(parseInt(crypto.createHash('sha1').update(ref).digest('hex').slice(0, 8), 16)).padStart(8, '0').slice(-8);
    return { account_number: n, bank_name: 'Sandbox MFB', provider_ref: 'URF_' + ref, account_name: user.name };
  }
  async verifyTransaction(id) { const t = this.inbound.get(String(id)); return t ? { status: 'successful', ...t, provider_id: String(id) } : { status: 'failed' }; }
  // Test helper: pretend someone sent a bank transfer into a virtual account (what the Flutterwave webhook would announce).
  recordInbound({ tx_ref, amount, currency = 'NGN', sender = 'SANDBOX SENDER' }) { const id = 'sbx' + crypto.randomBytes(4).toString('hex'); this.inbound.set(id, { tx_ref, amount, currency, sender, payment_type: 'bank_transfer' }); return id; }
  // ---- saved cards and mandates ----
  async chargeToken({ ref, token }) { this.calls.push(['token', token]); if (/decline/.test(token)) this.declineTokens.add(ref); return { provider_ref: ref, status: 'pending' }; }
  async createMandate({ ref }) { return { provider_ref: 'mmc_' + ref, customer_id: 'cus_sbx', status: 'pending', next_action: { type: 'redirect', url: `/return.html?mandate=${encodeURIComponent(ref)}&sandbox=1` } }; }
  async mandateStatus() { return { status: 'active', bank: 'Sandbox Bank', last4: '6789' }; }
  async debit({ ref }) { return { provider_ref: ref, status: 'pending' }; }
  async verifyDebit(chg) { return { status: 'successful', amount: chg.amount, currency: chg.currency }; }
  async cancelMandate() { return { ok: true }; }
  // ---- credit bureau and business registry ----
  async creditReport({ bvn }) {
    // BVN ending 7 = delinquent at another lender, ending 8 = no bureau record (thin file), anything else = clean
    if (String(bvn).endsWith('8')) return { found: false };
    const bad = String(bvn).endsWith('7');
    return { found: true, active_loans: bad ? 3 : 1, delinquent_facilities: bad ? 2 : 0, overdue_accounts: bad ? 1 : 0, non_performing: bad ? 1 : 0, total_overdue_ngn: bad ? 85_000_00 : 0, monthly_installments_ngn: bad ? 60_000_00 : 10_000_00, max_days_overdue: bad ? 120 : 0, enquiries_3m: bad ? 6 : 1 };
  }
  async businessLookup({ rc_number }) { return /^\d{5,8}$/.test(String(rc_number)) ? { found: true, name: 'SANDBOX ENTERPRISES', status: 'ACTIVE', registered_on: '2019-04-01' } : { found: false }; }
  async payout({ rail, amount, currency, details }) {
    this.calls.push(['payout', rail, amount, currency]);
    const ident = String(details.account_number || details.iban || details.msisdn || details.email || details.vpa || details.wallet_id || '');
    const clean = ident.replace(/\s/g, '');
    const reason = /0000$/.test(clean) ? 'Beneficiary account closed' : (amount === 13 * factor(currency) + 13 ? 'Held by correspondent bank compliance' : null);
    // Account numbers ending 9999 never get a final answer from the "bank": used to test delayed-transfer handling.
    const outcome = /9999$/.test(clean) ? 'stuck' : reason ? 'failed' : 'settled';
    return { provider_ref: this.ref(rail), status: 'processing', state: { outcome, reason } };
  }
  async verifyPayout(tr, state) {
    if (tr.settle_at && tr.settle_at > Date.now()) return { status: 'processing' };
    if (state?.outcome === 'stuck') return { status: 'processing' };
    if (state?.outcome === 'failed') return { status: 'failed', reason: state.reason };
    // NIP gives every interbank transfer a 30-digit session ID the receiving bank can trace.
    return { status: 'settled', session_id: tr.rail === 'NIP' ? '090999' + String(Date.now()).slice(-12).padStart(12, '0') + crypto.randomInt(1e11, 1e12) : null };
  }
  chargeCard({ number }) {
    const n = String(number || '').replace(/\s/g, '');
    if (!luhn(n)) return { status: 'failed', reason: 'Card number is invalid' };
    if (n === '4000000000000002') return { status: 'failed', reason: 'Card declined by issuer' };
    if (n === '4000000000009995') return { status: 'failed', reason: 'Insufficient funds on card' };
    if (n === '4000000000003220') return { status: 'requires_action', action: '3ds_otp', provider_ref: this.ref('3DS') };
    return { status: 'succeeded', provider_ref: this.ref('CARD'), brand: n.startsWith('5') ? 'mastercard' : n.startsWith('506') ? 'verve' : 'visa', last4: n.slice(-4) };
  }
  // ---- bills ----
  async billCatalog(category) { return BILLS[category] || []; }
  async validateBill(item, customer) {
    const c = String(customer || '').replace(/\s/g, '');
    const phoneLike = /airtime|data/i.test(item.item_code) || /^(MTN|AIRTEL|GLO|9MOBILE)-/.test(item.item_code);
    if (phoneLike ? !/^(\+?234|0)\d{10}$/.test(c) : !/^\d{10,13}$/.test(c)) return { valid: false, reason: `Enter a valid ${item.label.toLowerCase()}` };
    if (c.endsWith('0000')) return { valid: false, reason: 'Customer not found at biller' };
    return { valid: true, customer_name: phoneLike ? null : ['MUSA ABDULLAHI', 'GRACE EFFIONG', 'IFEOMA NWOSU'][c.length % 3], customer: c };
  }
  // Test triggers: customer ending 9999 = biller never answers; 8888 = paid, but the token arrives only on requery.
  async payBill({ item, amount, customer }) {
    this.calls.push(['bill', item.item_code, amount]);
    const c = String(customer || ''), ref = this.ref('BILL');
    const token = /PREPAID/.test(item.item_code) ? Array.from({ length: 5 }, () => String(crypto.randomInt(1000, 9999))).join('-') : null;
    const units = token ? (amount / 100 / 225).toFixed(1) + ' kWh' : null;
    this.billState = this.billState || new Map();
    if (c.endsWith('9999')) { this.billState.set(ref, { status: 'pending' }); return { provider_ref: ref, status: 'pending' }; }
    if (c.endsWith('8888') && token) { this.billState.set(ref, { status: 'successful', token, units }); return { provider_ref: ref, status: 'successful', token: null, units: null }; }
    return { provider_ref: ref, status: 'successful', token, units };
  }
  async verifyBill(ref) { return (this.billState && this.billState.get(ref)) || { status: 'successful' }; }
  // ---- identity ----
  async identity({ type, value, selfie, selfie_image }) {
    // ending 9 = watch-listed, ending 0 = name mismatch (review); selfie containing OTHERFACE = face does not match the ID photo
    if (value.endsWith('9')) return { status: 'rejected', reason: 'watch_listed' };
    if (value.endsWith('0')) return { status: 'review', reason: 'name_mismatch' };
    if (String(selfie_image || '').includes('OTHERFACE')) return { status: 'verified', confidence: 31.2, selfie_passed: false };
    return { status: 'verified', confidence: selfie ? 96.4 : null };
  }
  // Sandbox images are not analysed. The image text decides the outcome so tests and demos can reach every branch:
  //   contains "SPOOF" = liveness fails, "LOWLIVE" = borderline liveness, "OTHERFACE" = face does not match the document,
  //   "EXPIRED" = expired document, "FAKE" = document fails authenticity. Anything else passes.
  async liveness({ image }) {
    const t = String(image || '');
    if (t.includes('SPOOF')) return { face_detected: true, multiple_faces: false, live: false, probability: 12 };
    if (t.includes('LOWLIVE')) return { face_detected: true, multiple_faces: false, live: true, probability: 71 };
    return { face_detected: true, multiple_faces: false, live: true, probability: 97 };
  }
  async document({ front_image, selfie_image }) {
    const f = String(front_image || ''), s = String(selfie_image || '');
    const num = 'A' + crypto.createHash('sha256').update(f.slice(0, 200)).digest('hex').slice(0, 8).toUpperCase();
    const doc = { valid: !f.includes('FAKE'), reason: f.includes('FAKE') ? 'NOT_VALID' : 'VALID', name: 'Nigeria - Passport', country: 'NGA', number: num, dob: null,
      expiry: f.includes('EXPIRED') ? '2020-01-01' : '2031-06-30' };
    const match = !s.includes('OTHERFACE');
    return { document: doc, face_match: match, face_confidence: match ? 96.8 : 31.2, blurry: false, sunglasses: false };
  }
  async fxRates() { return null; }
}
module.exports = { SandboxProvider, luhn, BILLS };

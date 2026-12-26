'use strict';
// Paystack adapter: wallet top-ups (hosted checkout / mobile SDK), verify, saved cards, NGN payouts,
// account name enquiry and dedicated virtual accounts. Sits next to the Flutterwave adapter; choose it with
// PAYMENTS_PROVIDER=paystack (everything) or FUNDING_PROVIDER=paystack (top-ups only, Flutterwave keeps payouts).
//
// Keys come from the environment on every call, so rotating a key needs no restart:
//   PAYSTACK_SECRET_KEY      sk_test_… / sk_live_…   server only, never shipped in the app
//   PAYSTACK_PUBLIC_KEY      pk_test_… / pk_live_…   safe to give the app (Paystack mobile SDK / Popup)
//   PAYSTACK_WEBHOOK_SECRET  whsec_…                 webhook signing secret (Dashboard > API Configuration)
//   PAYSTACK_DVA_BANK        preferred_bank slug for dedicated accounts (default wema-bank; test-bank in test mode)
//
// Amounts: Paystack takes and returns the currency subunit (kobo, pesewas, cents), which is what Howfar stores.
// Endpoints follow https://paystack.com/docs/api/. Confirm each flow with test keys before switching to live keys.
const crypto = require('node:crypto');
const { client, ProviderError } = require('./http');

const CURRENCIES = ['NGN', 'GHS', 'ZAR', 'KES', 'USD'];
const CHANNELS = { card: ['card'], bank_transfer: ['bank_transfer', 'bank'], ussd: ['ussd'] };
const SIGNATURE_TOLERANCE_S = 300;

class PaystackProvider {
  constructor({ env = process.env, fetchImpl, publicUrl, nowMs = () => Date.now() } = {}) {
    this.name = 'paystack'; this.live = true; this.env = env; this.publicUrl = publicUrl; this.nowMs = nowMs;
    this.api = client('paystack', {
      baseUrl: env.PAYSTACK_BASE_URL || 'https://api.paystack.co', fetchImpl,
      headers: () => {
        if (!this.env.PAYSTACK_SECRET_KEY) throw new ProviderError('paystack', 'PAYSTACK_SECRET_KEY is not set', { retryable: false });
        return { authorization: 'Bearer ' + this.env.PAYSTACK_SECRET_KEY };
      }
    });
  }
  get testMode() { return /_test_/.test(this.env.PAYSTACK_SECRET_KEY || ''); }
  get publicKey() { return this.env.PAYSTACK_PUBLIC_KEY || null; }
  delayFor() { return 30_000; }          // first verify poll; the charge.success webhook usually arrives sooner
  pollAfterMs() { return 60_000; }
  supports(rail) { return rail === 'NIP'; }
  email(customer) { return customer.email || `${customer.id}@users.howfar.com.ng`; }

  // ---------- webhooks ----------
  // Current scheme: `Paystack-Signature: t=<unix>,v1=<key id>:<hex>` = HMAC-SHA512(signing secret, `${t}.${rawBody}`),
  // rejected when t is more than 5 minutes off. During rotation the header carries several v1 values; any match passes.
  // Legacy scheme (only while a secret key exists): `X-Paystack-Signature` = HMAC-SHA512(secret key, rawBody).
  // Both need the raw body bytes exactly as received, never re-serialised JSON.
  verifyWebhook(headers, rawBody) {
    if (typeof rawBody !== 'string' && !Buffer.isBuffer(rawBody)) return false;
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    const signed = String(headers['paystack-signature'] || '');
    const whsec = this.env.PAYSTACK_WEBHOOK_SECRET;
    if (signed && whsec) {
      const parts = signed.split(',').map(s => s.trim());
      const t = parts.find(p => p.startsWith('t='))?.slice(2);
      if (!/^\d+$/.test(t || '') || Math.abs(this.nowMs() / 1000 - Number(t)) > SIGNATURE_TOLERANCE_S) return false;
      const want = crypto.createHmac('sha512', whsec).update(t + '.').update(body).digest('hex');
      return parts.filter(p => p.startsWith('v1=')).some(p => safeEqualHex(p.slice(3).split(':').pop(), want));
    }
    // Once a webhook signing secret is configured, unsigned-by-it webhooks are refused even if the legacy header is valid.
    if (whsec) return false;
    const legacy = String(headers['x-paystack-signature'] || '');
    const sk = this.env.PAYSTACK_SECRET_KEY;
    if (!legacy || !sk) return false;
    return safeEqualHex(legacy, crypto.createHmac('sha512', sk).update(body).digest('hex'));
  }

  // ---------- collections ----------
  // POST /transaction/initialize returns authorization_url (hosted checkout) and access_code (mobile SDK / Popup).
  async fund({ ref, method, amount, currency, customer, order }) {
    const back = `${this.publicUrl}/return.html?ref=${encodeURIComponent(ref)}${order ? '&order=' + encodeURIComponent(order) : ''}`;
    if (!CURRENCIES.includes(currency)) throw unsupported(`${currency} top-ups are not available with this payment provider yet`);
    if (method === 'enaira') throw unsupported('eNaira is not available with this payment provider. Choose card, bank transfer or USSD.');
    const r = await this.api('POST', '/transaction/initialize', {
      email: this.email(customer), amount: String(amount), currency, reference: ref,
      channels: CHANNELS[method] || undefined,
      callback_url: back,
      metadata: { howfar_charge: ref, user_id: customer.id, cancel_action: back + '&cancelled=1' }
    });
    const d = r.data || {};
    if (!d.authorization_url || !d.access_code) throw new ProviderError('paystack', r.message || 'Checkout was not created', { retryable: false });
    return {
      provider_ref: d.reference || ref, status: 'pending',
      next_action: { type: 'redirect', provider: 'paystack', url: d.authorization_url, access_code: d.access_code, reference: d.reference || ref, public_key: this.publicKey }
    };
  }
  // GET /transaction/verify/:reference. Only `success` credits; `failed`/`reversed` fail; anything else (abandoned,
  // ongoing, pending, processing, queued) stays pending and expires with the charge.
  async verifyCharge(chg) {
    let r;
    try { r = await this.api('GET', `/transaction/verify/${encodeURIComponent(chg.provider_ref || chg.id)}`); }
    catch (e) { if (e.status === 400 || e.status === 404) return { status: 'pending' }; throw e; }
    const d = r.data || {};
    const status = d.status === 'success' ? 'successful' : (d.status === 'failed' || d.status === 'reversed') ? 'failed' : 'pending';
    const a = d.authorization || {};
    const card = a.reusable && a.authorization_code && d.channel === 'card'
      ? { token: a.authorization_code, last4: a.last4, brand: String(a.card_type || a.brand || 'card').trim().toLowerCase(), expiry: a.exp_month && a.exp_year ? `${a.exp_month}/${String(a.exp_year).slice(-2)}` : null, email: d.customer?.email || null }
      : null;
    return { status, amount: Number(d.amount ?? 0), currency: d.currency, provider_id: d.id != null ? String(d.id) : null, channel: d.channel, card };
  }

  // ---------- refunds: back to the card or bank the customer paid from ----------
  // `reference` is ours and fixed per order, so asking twice cannot refund twice: Paystack answers 409 and we read the first one.
  async refund({ reference, chargeRef, amount }) {
    let r;
    try { r = await this.api('POST', '/refund', { transaction: chargeRef, amount, reference }); }
    catch (e) { if (e.status === 409) return this.verifyRefund(reference); throw e; }
    return { status: refundStatus(r.data?.status) };
  }
  async verifyRefund(reference) {
    const r = await this.api('GET', `/refund?reference=${encodeURIComponent(reference)}`);
    const d = [].concat(r.data || []).find(x => x.reference === reference || x.refund_reference === reference);
    return { status: refundStatus(d?.status) };
  }

  // ---------- saved cards (reusable authorizations) ----------
  // The email must be the one the authorization was created with.
  async chargeToken({ ref, token, amount, currency, customer }) {
    const r = await this.api('POST', '/transaction/charge_authorization', { authorization_code: token, email: this.email(customer), amount: String(amount), currency, reference: ref, metadata: { howfar_charge: ref, purpose: 'auto_collection' } });
    const s = String(r.data?.status || '').toLowerCase();
    return { provider_ref: r.data?.reference || ref, status: s === 'failed' ? 'failed' : 'pending' };   // always confirmed via verify
  }

  // ---------- payouts (NGN to Nigerian bank accounts) ----------
  async nameEnquiry(rail, details) {
    if (rail !== 'NIP') return { account_name: null, match: 'unavailable' };
    const r = await this.api('GET', `/bank/resolve?account_number=${encodeURIComponent(details.account_number)}&bank_code=${encodeURIComponent(details.bank_code)}`);
    return { account_name: r.data?.account_name || null, match: 'bank' };
  }
  // Two calls: create (or reuse) a transfer recipient, then send. Paystack references must be 16-50 chars of
  // [a-z0-9_-]; Howfar transfer ids (tr_<base36><hex>) already fit.
  async payout({ ref, rail, amount, currency, details }) {
    if (!this.supports(rail) || currency !== 'NGN') throw new ProviderError('paystack', `Rail ${rail} (${currency}) is not enabled for Paystack payouts`, { retryable: false });
    const reference = String(ref).toLowerCase();
    if (!/^[a-z0-9_-]{16,50}$/.test(reference)) throw new ProviderError('paystack', 'Transfer reference must be 16-50 characters of a-z, 0-9, - or _', { retryable: false });
    const rcp = await this.api('POST', '/transferrecipient', { type: 'nuban', name: details.name || 'Howfar beneficiary', account_number: details.account_number, bank_code: details.bank_code, currency: 'NGN', metadata: { howfar_transfer: ref } });
    const recipient = rcp.data?.recipient_code;
    if (!recipient) throw new ProviderError('paystack', rcp.message || 'Recipient was not created', { retryable: false });
    const r = await this.api('POST', '/transfer', { source: 'balance', amount, recipient, reference, currency: 'NGN', reason: 'Howfar transfer' });
    const s = String(r.data?.status || '');
    // `otp` means the Paystack account still has transfer OTP switched on. Turn it off in the dashboard for automated payouts.
    if (s === 'otp') throw new ProviderError('paystack', 'Transfers need OTP on this Paystack account. Disable transfer OTP in the dashboard.', { retryable: false, body: { transfer_code: r.data?.transfer_code } });
    return { provider_ref: reference, status: 'processing', state: { transfer_code: r.data?.transfer_code, recipient } };
  }
  async verifyPayout(tr) {
    let r;
    try { r = await this.api('GET', `/transfer/verify/${encodeURIComponent(tr.provider_ref || String(tr.id).toLowerCase())}`); }
    catch (e) { if (e.status === 404) return { status: 'processing' }; throw e; }
    const s = String(r.data?.status || '').toLowerCase();
    if (s === 'success') return { status: 'settled', session_id: r.data?.session?.id || null };
    if (s === 'failed' || s === 'reversed' || s === 'abandoned' || s === 'rejected') return { status: 'failed', reason: r.data?.failures || r.data?.reason_failed || `Transfer ${s} at Paystack` };
    return { status: 'processing' };
  }

  // ---------- dedicated virtual accounts (bank transfer top-ups) ----------
  // Creates a Paystack customer, then a dedicated NUBAN for it. If Paystack requires customer validation for your
  // business it returns a clear error here; validation (Validate Customer API, needs a bank account + BVN) is a
  // follow-up once Paystack confirms what your account needs. Until then Flutterwave can keep issuing account numbers.
  // The customer_code becomes the virtual account's provider_ref, which is how inbound transfers are matched.
  async createVirtualAccount({ ref, user }) {
    const [first_name, ...rest] = String(user.name || 'Howfar Customer').split(' ');
    const last_name = rest.join(' ') || first_name;
    const c = await this.api('POST', '/customer', { email: this.email(user), first_name, last_name, phone: user.phone || undefined, metadata: { howfar_user: user.id, howfar_va: ref } });
    const customer = c.data?.customer_code;
    if (!customer) throw new ProviderError('paystack', c.message || 'Customer was not created', { retryable: false });
    const preferred_bank = this.env.PAYSTACK_DVA_BANK || (this.testMode ? 'test-bank' : 'wema-bank');
    const r = await this.api('POST', '/dedicated_account', { customer, preferred_bank });
    const d = r.data || {};
    if (!d.account_number) throw new ProviderError('paystack', r.message || 'Dedicated account was not created', { retryable: false });
    return { account_number: d.account_number, bank_name: d.bank?.name || 'Paystack partner bank', provider_ref: d.customer?.customer_code || customer, account_name: d.account_name || user.name };
  }
  // Inbound transfer to a dedicated account (charge.success, channel dedicated_nuban): re-read by reference.
  async verifyTransaction(reference) {
    const r = await this.api('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
    const d = r.data || {};
    const auth = d.authorization || {};
    // Only real transfers into a dedicated account count; anything else (a card top-up, a saved-card charge) is
    // credited through its own charge row, never here.
    const inbound = d.channel === 'dedicated_nuban';
    return {
      status: !inbound ? 'not_inbound' : d.status === 'success' ? 'successful' : d.status === 'failed' ? 'failed' : 'pending', amount: Number(d.amount ?? 0), currency: d.currency,
      tx_ref: null, account_ref: d.customer?.customer_code || null, provider_id: String(d.id ?? reference), payment_type: d.channel,
      sender: auth.sender_name || auth.account_name || null
    };
  }

  // ---------- not offered through Paystack here ----------
  async billCatalog() { return []; }
  async validateBill() { return { valid: false, reason: 'Bills are not available through Paystack. Set BILLS_PROVIDER=vtpass.' }; }
  async payBill() { throw new ProviderError('paystack', 'Bills are not available through Paystack. Set BILLS_PROVIDER=vtpass.', { retryable: false }); }
  async verifyBill() { return { status: 'not_found' }; }
  async fxRates() { return null; }
  chargeCard() { throw new ProviderError('paystack', 'Raw card entry is disabled in live mode; cards go through Paystack checkout', { retryable: false }); }
}

function refundStatus(s) { return { processed: 'processed', failed: 'failed', 'needs-attention': 'needs_attention' }[String(s || '').toLowerCase()] || 'pending'; }
function unsupported(msg) { const e = new ProviderError('paystack', msg, { retryable: false }); e.unsupported = true; return e; }
function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'utf8'), y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
module.exports = { PaystackProvider };

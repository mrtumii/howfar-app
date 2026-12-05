'use strict';
// Flutterwave v3 adapter: collections (hosted payments), payouts (transfers), account resolve, bills and FX rates.
// Keys are read from the environment on every call, so rotating a key needs no restart.
// Endpoints follow Flutterwave's v3 reference. Confirm each flow against your Flutterwave test dashboard
// (FLWSECK_TEST- keys) before switching to live keys; international payouts must be enabled on your account.
const crypto = require('node:crypto');
const { client, ProviderError } = require('./http');
const { factor } = require('../money');

const BILL_CATEGORY = { airtime: 'AIRTIME', data: 'MOBILEDATA', electricity: 'UTILITYBILLS', tv: 'CABLEBILLS' };
const MOMO_BANK = { KES: 'MPS', GHS: 'MTN', XOF: 'FMM', UGX: 'MPS' };

class FlutterwaveProvider {
  constructor({ env = process.env, fetchImpl, publicUrl } = {}) {
    this.name = 'flutterwave'; this.live = true; this.env = env; this.publicUrl = publicUrl;
    this.api = client('flutterwave', {
      baseUrl: env.FLW_BASE_URL || 'https://api.flutterwave.com/v3', fetchImpl,
      headers: () => {
        if (!this.env.FLW_SECRET_KEY) throw new ProviderError('flutterwave', 'FLW_SECRET_KEY is not set', { retryable: false });
        return { authorization: 'Bearer ' + this.env.FLW_SECRET_KEY };
      }
    });
  }
  get testMode() { return /TEST/.test(this.env.FLW_SECRET_KEY || ''); }
  delayFor() { return 30_000; }          // first status poll; webhooks usually arrive sooner
  pollAfterMs() { return 60_000; }
  major(amount, ccy) { return Number((amount / factor(ccy)).toFixed(String(factor(ccy)).length - 1)); }
  supports(rail) { return ['NIP', 'MPESA', 'MOMO', 'ACH', 'SWIFT', 'SEPA_INST', 'FPS'].includes(rail); }

  // Webhook authenticity: Flutterwave sends the secret hash you configured in the dashboard as `verif-hash`.
  verifyWebhook(headers) {
    const got = String(headers['verif-hash'] || ''); const want = String(this.env.FLW_SECRET_HASH || '');
    return !!want && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  }

  // ---------- collections ----------
  async fund({ ref, method, amount, currency, customer }) {
    const options = { card: 'card', bank_transfer: 'banktransfer', ussd: 'ussd', enaira: 'enaira' }[method] || 'card,banktransfer,ussd';
    const r = await this.api('POST', '/payments', {
      tx_ref: ref, amount: this.major(amount, currency), currency, payment_options: options,
      redirect_url: `${this.publicUrl}/return.html?ref=${encodeURIComponent(ref)}`,
      customer: { email: customer.email || `${customer.id}@users.howfar.com.ng`, phonenumber: customer.phone || undefined, name: customer.name || 'Howfar customer' },
      customizations: { title: 'Howfar', description: 'Add money to your Howfar wallet' }
    });
    return { provider_ref: ref, status: 'pending', next_action: { type: 'redirect', url: r.data?.link } };
  }
  async verifyCharge(chg) {
    const r = await this.api('GET', `/transactions/verify_by_reference?tx_ref=${encodeURIComponent(chg.id)}`);
    const d = r.data || {};
    const status = d.status === 'successful' ? 'successful' : d.status === 'failed' ? 'failed' : 'pending';
    // Amount is compared with >= in minor units; any mismatch parks the charge in review (see payments.settleCharge).
    const card = d.card && d.card.token ? { token: d.card.token, last4: d.card.last_4digits, brand: String(d.card.type || 'card').toLowerCase(), expiry: d.card.expiry } : null;
    return { status, amount: Math.round(Number(d.charged_amount ?? d.amount ?? 0) * factor(chg.currency)), currency: d.currency, provider_id: d.id, card };
  }

  // ---------- payouts ----------
  async nameEnquiry(rail, details) {
    if (rail !== 'NIP') return { account_name: null, match: 'unavailable' };
    const r = await this.api('POST', '/accounts/resolve', { account_number: details.account_number, account_bank: details.bank_code });
    return { account_name: r.data?.account_name || null, match: 'bank' };
  }
  payoutBody({ ref, rail, amount, currency, details, sourceCurrency }) {
    const base = { amount: this.major(amount, currency), currency, reference: ref, narration: 'Howfar transfer', debit_currency: currency,
      callback_url: `${this.publicUrl}/v1/callbacks/flutterwave`, beneficiary_name: details.name };
    if (rail === 'NIP') return { ...base, account_bank: details.bank_code, account_number: details.account_number };
    if (rail === 'MPESA' || rail === 'MOMO') return { ...base, account_bank: MOMO_BANK[currency], account_number: String(details.msisdn).replace(/\D/g, '') };
    // International bank payouts carry beneficiary details in `meta`.
    const meta = { BeneficiaryName: details.name, BeneficiaryCountry: details.country, AccountNumber: details.account_number || details.iban, RoutingNumber: details.routing_number || details.sort_code, SwiftCode: details.bic, BankName: details.bank_name || 'Beneficiary bank', BeneficiaryAddress: details.address || 'N/A' };
    return { ...base, account_bank: details.bic || details.routing_number || details.sort_code || 'INTL', account_number: details.account_number || details.iban, meta: [meta] };
  }
  async payout(args) {
    if (!this.supports(args.rail)) throw new ProviderError('flutterwave', `Rail ${args.rail} is not enabled for live payouts`, { retryable: false });
    const r = await this.api('POST', '/transfers', this.payoutBody(args));
    return { provider_ref: String(r.data?.id), status: 'processing', state: { id: r.data?.id } };
  }
  async verifyPayout(tr) {
    const r = await this.api('GET', `/transfers/${encodeURIComponent(tr.provider_ref)}`);
    const s = String(r.data?.status || '').toUpperCase();
    if (s === 'SUCCESSFUL') return { status: 'settled' };
    if (s === 'FAILED') return { status: 'failed', reason: r.data?.complete_message || 'Payout failed at the receiving bank' };
    return { status: 'processing' };
  }

  // ---------- bills (v3 billers API: category -> billers -> items -> validate -> pay) ----------
  // Categories map to Flutterwave's top-level bill category codes.
  async billCatalog(category) {
    const code = BILL_CATEGORY[category]; if (!code) return [];
    const billers = (await this.api('GET', `/bills/${code}/billers?country=NG`)).data || [];
    const out = [];
    for (const b of billers.slice(0, 15)) {
      let items = [];
      try { items = (await this.api('GET', `/billers/${encodeURIComponent(b.biller_code)}/items`)).data || []; } catch (e) { if (e.retryable) throw e; }
      for (const it of items) out.push({ biller_code: b.biller_code, item_code: it.item_code, name: it.name || b.name, amount: Math.round(Number(it.amount || 0) * 100),
        label: it.label_name || 'Customer ID', fee: Math.round(Number(it.fee || 0) * 100), resolvable: it.is_resolvable !== false });
    }
    return out;
  }
  async validateBill(item, customer) {
    try {
      const r = await this.api('GET', `/bill-items/${encodeURIComponent(item.item_code)}/validate?code=${encodeURIComponent(item.biller_code)}&customer=${encodeURIComponent(customer)}`);
      if (r.data?.response_code && r.data.response_code !== '00') return { valid: false, reason: r.data.response_message || 'Customer not found at biller' };
      return { valid: true, customer_name: r.data?.name || null, customer };
    } catch (e) { if (!e.retryable) return { valid: false, reason: 'Customer not found at biller' }; throw e; }
  }
  async payBill({ ref, item, customer, amount }) {
    const r = await this.api('POST', `/billers/${encodeURIComponent(item.biller_code)}/items/${encodeURIComponent(item.item_code)}/payment`,
      { country: 'NG', customer_id: customer, amount: amount / 100, reference: ref, callback_url: `${this.publicUrl}/v1/callbacks/flutterwave` });
    const token = r.data?.recharge_token || null;
    return { provider_ref: ref, status: r.status === 'success' && r.data?.code === '200' ? 'successful' : 'pending', token };
  }
  async verifyBill(ref) {
    try {
      const r = await this.api('GET', `/bills/${encodeURIComponent(ref)}`);
      const s = String(r.data?.status || '').toLowerCase();
      return { status: /success/.test(s) ? 'successful' : /fail/.test(s) ? 'failed' : 'pending', token: r.data?.recharge_token || r.data?.token || null };
    } catch (e) { if (e.status === 404) return { status: 'not_found' }; throw e; }
  }

  // ---------- static virtual accounts (NUBAN per customer / agent float) ----------
  // Permanent accounts need the customer's BVN (or NIN). It is passed straight through and never stored by us.
  async createVirtualAccount({ ref, user, bvn, narration }) {
    const [firstname, ...rest] = String(user.name || 'Howfar Customer').split(' ');
    const r = await this.api('POST', '/virtual-account-numbers', {
      email: user.email || `${user.id}@users.howfar.com.ng`, tx_ref: ref, phonenumber: user.phone || undefined, is_permanent: true,
      firstname, lastname: rest.join(' ') || firstname, narration: narration || `Howfar ${user.name || ''}`.trim(), bvn
    });
    const d = r.data || {};
    if (!d.account_number) throw new ProviderError('flutterwave', d.response_message || 'Virtual account was not created', { retryable: false });
    return { account_number: d.account_number, bank_name: d.bank_name, provider_ref: d.order_ref || d.flw_ref || ref, account_name: narration || user.name };
  }
  // Inbound bank transfer into a static account: re-read the transaction by Flutterwave id before crediting.
  async verifyTransaction(flwId) {
    const r = await this.api('GET', `/transactions/${encodeURIComponent(flwId)}/verify`);
    const d = r.data || {};
    return { status: d.status === 'successful' ? 'successful' : d.status === 'failed' ? 'failed' : 'pending', amount: Math.round(Number(d.amount ?? 0) * factor(d.currency || 'NGN')),
      currency: d.currency, tx_ref: d.tx_ref, provider_id: String(d.id), payment_type: d.payment_type, sender: d.meta?.originatorname || d.customer?.name || null };
  }

  // ---------- saved cards (tokenized charges) for consented auto-collection ----------
  async chargeToken({ ref, token, amount, currency, customer }) {
    const r = await this.api('POST', '/tokenized-charges', { token, currency, country: 'NG', amount: this.major(amount, currency), email: customer.email || `${customer.id}@users.howfar.com.ng`, tx_ref: ref, narration: 'Howfar auto-collection' });
    const s = String(r.data?.status || '').toLowerCase();
    return { provider_ref: ref, status: s === 'successful' ? 'pending' : s === 'failed' ? 'failed' : 'pending' };   // always confirmed via verify_by_reference
  }

  // ---------- FX ----------
  // Mid rates from Flutterwave's transfer-rate endpoint (units of `ccy` per 1 USD).
  async fxRates(currencies) {
    const out = { USD: 1 };
    for (const c of currencies) {
      if (c === 'USD') continue;
      try {
        const r = await this.api('GET', `/transfers/rates?amount=1&destination_currency=USD&source_currency=${c}`);
        const rate = Number(r.data?.rate); if (rate > 0) out[c] = 1 / rate;
      } catch { /* keep the previous rate for this currency */ }
    }
    return out;
  }
  chargeCard() { throw new ProviderError('flutterwave', 'Raw card entry is disabled in live mode; cards go through hosted checkout', { retryable: false }); }
}
module.exports = { FlutterwaveProvider };

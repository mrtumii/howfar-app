'use strict';
// Mono Direct Debit adapter (DIRECT_DEBIT_PROVIDER=mono): bank-account mandates for consented loan and Ajo auto-collection.
// Base https://api.withmono.com, header mono-sec-key. Flow: create customer -> initiate mandate (customer authorises on
// mono_url) -> webhook says approved -> debit the mandate by reference -> confirm the debit status before crediting.
// Endpoint paths follow Mono's published Direct Debit spec; confirm them in your Mono sandbox before going live.
const crypto = require('node:crypto');
const { client, ProviderError } = require('./http');

class MonoProvider {
  constructor({ env = process.env, fetchImpl, publicUrl } = {}) {
    this.name = 'mono'; this.env = env; this.publicUrl = publicUrl;
    this.api = client('mono', {
      baseUrl: env.MONO_BASE_URL || 'https://api.withmono.com', fetchImpl,
      headers: () => { if (!this.env.MONO_SECRET_KEY) throw new ProviderError('mono', 'MONO_SECRET_KEY is not set', { retryable: false }); return { 'mono-sec-key': this.env.MONO_SECRET_KEY }; }
    });
  }
  // Mono sends the webhook secret you set in the dashboard as `mono-webhook-secret`.
  verifyWebhook(headers) {
    const got = String(headers['mono-webhook-secret'] || ''); const want = String(this.env.MONO_WEBHOOK_SECRET || '');
    return !!want && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  }
  async createMandate({ ref, user, bvn, maxAmount, startDate, endDate, description }) {
    const [first_name, ...rest] = String(user.name || 'Howfar Customer').split(' ');
    const cust = await this.api('POST', '/v2/customers', { email: user.email || `${user.id}@users.howfar.com.ng`, phone: user.phone ? user.phone.replace(/^\+234/, '0') : undefined,
      type: 'individual', first_name, last_name: rest.join(' ') || first_name, identity: bvn ? { type: 'bvn', number: bvn } : undefined, address: 'Nigeria' });
    const customerId = cust.data?.id; if (!customerId) throw new ProviderError('mono', 'Customer was not created', { retryable: false });
    const r = await this.api('POST', '/v2/payments/initiate', {
      amount: maxAmount, type: 'recurring-debit', method: 'mandate', mandate_type: 'emandate', debit_type: 'variable', reference: ref,
      description: description || 'Howfar auto-collection', redirect_url: `${this.publicUrl}/return.html?mandate=${encodeURIComponent(ref)}`,
      customer: { id: customerId }, start_date: startDate, end_date: endDate
    });
    return { provider_ref: r.data?.id || ref, customer_id: customerId, status: 'pending', next_action: r.data?.mono_url ? { type: 'redirect', url: r.data.mono_url } : null };
  }
  async mandateStatus(mandateId) {
    const r = await this.api('GET', `/v3/payments/mandates/${encodeURIComponent(mandateId)}`);
    const s = String(r.data?.status || '').toLowerCase();
    return { status: /approved|active/.test(s) && r.data?.ready_to_debit !== false ? 'active' : /cancel|reject|expire/.test(s) ? 'revoked' : 'pending', bank: r.data?.institution?.name || null, last4: String(r.data?.account_number || '').slice(-4) || null };
  }
  async debit({ ref, mandateId, amount }) {
    const r = await this.api('POST', `/v3/payments/mandates/${encodeURIComponent(mandateId)}/debit`, { amount, reference: ref, narration: 'Howfar auto-collection' });
    return { provider_ref: r.data?.id || ref, status: this.map(r.data?.status) };
  }
  async verifyDebit(chg) {
    const r = await this.api('GET', `/v3/payments/verify/${encodeURIComponent(chg.id)}`);
    const st = this.map(r.data?.status);
    return { status: st, amount: Number(r.data?.amount ?? 0), currency: r.data?.currency || 'NGN' };
  }
  map(s) { s = String(s || '').toLowerCase(); return s === 'successful' ? 'successful' : (s === 'failed' || s === 'abandoned') ? 'failed' : 'pending'; }
  async cancelMandate(mandateId) { await this.api('PATCH', `/v3/payments/mandates/${encodeURIComponent(mandateId)}/cancel`); return { ok: true }; }
}
module.exports = { MonoProvider };

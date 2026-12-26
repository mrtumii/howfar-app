'use strict';
// Merchant payment gateway: API keys, payment intents (authorise/capture/refund), hosted checkout,
// payment links, signed webhooks with retries, and multi-currency merchant settlement.
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const net = require('node:net');
const { id, now } = require('./db');
const { MoneyError, CURRENCIES, assertCurrency, assertAmount, factor, format } = require('./money');
const { sha256 } = require('./core');

const PI_STATUSES = ['requires_payment_method', 'requires_action', 'requires_capture', 'processing', 'succeeded', 'canceled'];
const WEBHOOK_BACKOFF_S = [10, 30, 120, 600, 1800, 3600, 6 * 3600, 24 * 3600];

// Merchant pricing. Cheaper than PayPal (3.49% + fixed) and transparent per method.
function merchantFee(method, amount, ccy, fx) {
  if (method === 'wallet') return Math.ceil(amount * 100 / 10_000);                                   // 1.0% Howfar wallet
  if (ccy === 'NGN') return Math.min(Math.ceil(amount * 140 / 10_000) + (amount >= 2500_00 ? 100_00 : 0), 2000_00); // 1.4% + ₦100, cap ₦2,000
  return Math.ceil(amount * 290 / 10_000) + Math.ceil(0.3 * fx.mid('USD', ccy) * factor(ccy));       // 2.9% + $0.30 equivalent
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const x = ip.toLowerCase();
  return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('::ffff:');
}

class Gateway {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.ledger = ctx.ledger; this.fx = ctx.fx; this.core = ctx.core; }

  // ---------- Merchants & keys ----------
  createMerchant(user, { name, settlement_currency = 'NGN', auto_convert = false, webhook_url = null }) {
    if (this.db.one('SELECT 1 FROM merchants WHERE user_id = ?', user.id)) throw new MoneyError('merchant_exists', 'You already have a business account', 409);
    if (!name || String(name).trim().length < 2) throw new MoneyError('invalid_name', 'Business name is required');
    const ccy = assertCurrency(settlement_currency);
    if (webhook_url) this.assertWebhookUrlShape(webhook_url);
    const mid = id('mch');
    const whsec = 'whsec_' + crypto.randomBytes(24).toString('base64url');
    this.db.run('INSERT INTO merchants (id, user_id, name, settlement_ccy, auto_convert, webhook_url, webhook_secret, created_at) VALUES (?,?,?,?,?,?,?,?)', mid, user.id, String(name).trim(), ccy, auto_convert ? 1 : 0, webhook_url, whsec, now());
    const keys = this.issueKeys(mid);
    return { merchant: this.presentMerchant(this.db.one('SELECT * FROM merchants WHERE id = ?', mid)), ...keys, webhook_secret: whsec };
  }
  issueKeys(merchantId) {
    const mode = this.ctx.config.sandbox ? 'test' : 'live';
    const sk = `sk_${mode}_` + crypto.randomBytes(24).toString('base64url');
    const pk = `pk_${mode}_` + crypto.randomBytes(16).toString('base64url');
    this.db.run("UPDATE api_keys SET revoked_at = ? WHERE merchant_id = ? AND revoked_at IS NULL", now(), merchantId);
    this.db.run('INSERT INTO api_keys (id, merchant_id, kind, prefix, key_hash, created_at) VALUES (?,?,?,?,?,?)', id('key'), merchantId, 'secret', sk.slice(0, 12), sha256(sk), now());
    this.db.run('INSERT INTO api_keys (id, merchant_id, kind, prefix, key_hash, created_at) VALUES (?,?,?,?,?,?)', id('key'), merchantId, 'publishable', pk.slice(0, 12), sha256(pk), now());
    // The secret key is shown exactly once. Only its hash is stored.
    return { secret_key: sk, publishable_key: pk };
  }
  merchantForUser(user) {
    const m = this.db.one('SELECT * FROM merchants WHERE user_id = ?', user.id);
    if (!m) throw new MoneyError('not_merchant', 'Set up a business account first', 404);
    return m;
  }
  authenticateKey(bearer, kind = 'secret') {
    if (!bearer || !/^(sk|pk)_(test|live)_/.test(bearer)) return null;
    const k = this.db.one('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL', sha256(bearer));
    if (!k || (kind && k.kind !== kind)) return null;
    return this.db.one('SELECT * FROM merchants WHERE id = ?', k.merchant_id);
  }
  updateMerchant(m, { webhook_url, settlement_currency, auto_convert, name }) {
    if (webhook_url !== undefined) { if (webhook_url) this.assertWebhookUrlShape(webhook_url); this.db.run('UPDATE merchants SET webhook_url = ? WHERE id = ?', webhook_url || null, m.id); }
    if (settlement_currency) this.db.run('UPDATE merchants SET settlement_ccy = ? WHERE id = ?', assertCurrency(settlement_currency), m.id);
    if (auto_convert !== undefined) this.db.run('UPDATE merchants SET auto_convert = ? WHERE id = ?', auto_convert ? 1 : 0, m.id);
    if (name) this.db.run('UPDATE merchants SET name = ? WHERE id = ?', String(name).trim(), m.id);
    return this.presentMerchant(this.db.one('SELECT * FROM merchants WHERE id = ?', m.id));
  }
  presentMerchant(m) {
    const keys = this.db.all('SELECT kind, prefix, created_at FROM api_keys WHERE merchant_id = ? AND revoked_at IS NULL', m.id);
    return { id: m.id, name: m.name, settlement_currency: m.settlement_ccy, auto_convert: !!m.auto_convert, webhook_url: m.webhook_url, keys: keys.map(k => ({ kind: k.kind, prefix: k.prefix + '…', created_at: new Date(k.created_at).toISOString() })), mode: this.ctx.config.sandbox ? 'test' : 'live' };
  }
  merchantAcct(m, ccy, kind) { return this.ledger.ensureAccount(`merchant_${kind}:${m.id}:${ccy}`, 'LIABILITY', ccy, { owner: m.user_id, name: `${m.name} ${kind} ${ccy}` }).id; }
  balances(m) {
    const rows = this.db.all("SELECT * FROM accounts WHERE id LIKE ?", `merchant_%:${m.id}:%`);
    const out = {};
    for (const a of rows) { const k = a.id.startsWith('merchant_pending') ? 'pending' : 'available'; (out[a.currency] ||= { currency: a.currency, pending: 0, available: 0 })[k] = this.ledger.balanceOf(a); }
    return Object.values(out);
  }

  // ---------- Payment intents ----------
  createIntent(m, { amount, currency, description, capture_method = 'automatic', metadata, link_id }) {
    const ccy = assertCurrency(currency); assertAmount(amount);
    if (!['automatic', 'manual'].includes(capture_method)) throw new MoneyError('invalid_capture_method', 'capture_method is automatic or manual');
    if (metadata && (typeof metadata !== 'object' || JSON.stringify(metadata).length > 2000)) throw new MoneyError('invalid_metadata', 'metadata must be an object under 2KB');
    const piId = id('pi');
    const secret = piId + '_secret_' + crypto.randomBytes(16).toString('base64url');
    this.db.run('INSERT INTO payment_intents (id, merchant_id, amount, currency, status, capture_method, description, metadata, client_secret_hash, link_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      piId, m.id, amount, ccy, 'requires_payment_method', capture_method, description ? String(description).slice(0, 200) : null, metadata ? JSON.stringify(metadata) : null, sha256(secret), link_id || null, now(), now());
    const pi = this.presentIntent(this.getIntent(piId));
    this.emit(m, 'payment_intent.created', pi);
    return { ...pi, client_secret: secret, checkout_url: `${this.ctx.config.publicUrl}/checkout.html#${piId}:${secret}` };
  }
  getIntent(piId, merchantId) {
    const pi = this.db.one('SELECT * FROM payment_intents WHERE id = ?' + (merchantId ? ' AND merchant_id = ?' : ''), ...[piId, ...(merchantId ? [merchantId] : [])]);
    if (!pi) throw new MoneyError('not_found', 'Payment intent not found', 404);
    return pi;
  }
  listIntents(m, { limit = 25 } = {}) { return this.db.all('SELECT * FROM payment_intents WHERE merchant_id = ? ORDER BY created_at DESC LIMIT ?', m.id, Math.min(100, limit)).map(p => this.presentIntent(p)); }
  checkSecret(pi, secret) {
    if (!secret || !crypto.timingSafeEqual(Buffer.from(pi.client_secret_hash), Buffer.from(sha256(secret)))) throw new MoneyError('invalid_client_secret', 'Checkout link is invalid', 401);
  }
  // Public checkout view: what a payer sees. Includes a live FX preview for each of the payer's wallets.
  checkoutView(piId, secret, payer) {
    const pi = this.getIntent(piId); this.checkSecret(pi, secret);
    const m = this.db.one('SELECT * FROM merchants WHERE id = ?', pi.merchant_id);
    const view = { id: pi.id, merchant: { name: m.name }, amount: pi.amount, currency: pi.currency, description: pi.description, status: pi.status, test_mode: this.ctx.config.sandbox };
    if (payer) {
      view.wallet_options = this.ctx.payments.wallets(payer).filter(w => w.currency === pi.currency || this.fx.available(w.currency, pi.currency)).map(w => {
        const need = w.currency === pi.currency ? pi.amount : this.payerAmount(pi.amount, pi.currency, w.currency);
        return { currency: w.currency, balance: w.balance, pay_amount: need, rate: w.currency === pi.currency ? 1 : Number(this.fx.rate(w.currency, pi.currency).rate.toPrecision(6)), sufficient: w.balance >= need };
      });
    }
    return view;
  }
  payerAmount(amount, ccy, payerCcy) {
    const { rate } = this.fx.rate(payerCcy, ccy);
    return Math.ceil(amount / factor(ccy) / rate * factor(payerCcy) - 1e-9);
  }

  // Pay a checkout with a Howfar wallet (any currency, converted) or a card (sandbox test cards incl. 3DS).
  async pay(piId, { client_secret, method, wallet_currency, card, otp }, payer, pin) {
    const pi = this.getIntent(piId); this.checkSecret(pi, client_secret);
    if (!['requires_payment_method', 'requires_action'].includes(pi.status)) throw new MoneyError('invalid_state', `This payment is already ${pi.status.replace(/_/g, ' ')}`, 409);
    const m = this.db.one('SELECT * FROM merchants WHERE id = ?', pi.merchant_id);
    const fee = merchantFee(method, pi.amount, pi.currency, this.fx);
    const manual = pi.capture_method === 'manual';

    if (method === 'wallet') {
      if (!payer) throw new MoneyError('auth_required', 'Sign in to pay with Howfar', 401);
      if (payer.id === m.user_id) throw new MoneyError('self_payment', 'You cannot pay your own business');
      this.core.checkPin(payer, pin);
      const pc = assertCurrency(wallet_currency || pi.currency);
      const payAmt = pc === pi.currency ? pi.amount : this.payerAmount(pi.amount, pi.currency, pc);
      this.core.assertCanSpend(payer, payAmt, pc, { international: pc !== pi.currency });
      return this.db.tx(() => {
        if (manual) {
          this.ledger.post({ type: 'AUTH_HOLD', userId: payer.id, ref: pi.id, idempotencyKey: 'hold:' + pi.id, meta: { merchant_name: m.name }, consent: { kind: 'pin' }, entries: [
            { account: this.ledger.wallet(payer.id, pc), dir: 'D', amount: payAmt, currency: pc },
            { account: this.ledger.sys('auth_hold', pc), dir: 'C', amount: payAmt, currency: pc }] });
          this.db.run("UPDATE payment_intents SET status = 'requires_capture', payer_user_id = ?, payment_method = 'wallet', payer_currency = ?, payer_amount = ?, fee = ?, updated_at = ? WHERE id = ?", payer.id, pc, payAmt, fee, now(), pi.id);
          const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.amount_capturable_updated', out); return out;
        }
        const t = this.postCapture(m, pi, { source: this.ledger.wallet(payer.id, pc), payerCcy: pc, payerAmt: payAmt, captureAmt: pi.amount, fee, payerId: payer.id, type: 'CHECKOUT', consent: { kind: 'pin' } });
        this.db.run("UPDATE payment_intents SET status = 'succeeded', payer_user_id = ?, payment_method = 'wallet', payer_currency = ?, payer_amount = ?, fee = ?, amount_captured = amount, txn_id = ?, updated_at = ? WHERE id = ?", payer.id, pc, payAmt, fee, t.id, now(), pi.id);
        this.core.notify(m.user_id, 'sale', 'New payment', `${format(pi.amount, pi.currency)} from ${payer.name || '@' + payer.handle}`, pi.id);
        const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.succeeded', out); return out;
      });
    }

    const prov = this.ctx.providers.payments;
    if (method === 'card' && prov.live) {
      // Live mode: card entry happens on the provider's PCI-certified hosted page. We never see the card number.
      if (pi.status === 'requires_action' && pi.payment_method === 'card_hosted') return { ...this.presentIntent(pi), next_action: { type: 'redirect', url: JSON.parse(pi.last_error || '{}').url } };
      const p = await prov.fund({ ref: pi.id, method: 'card', amount: pi.amount, currency: pi.currency, customer: { id: pi.id, name: 'Customer of ' + m.name } });
      this.db.run("UPDATE payment_intents SET status = 'requires_action', payment_method = 'card_hosted', provider_ref = ?, fee = ?, last_error = ?, updated_at = ? WHERE id = ?", p.provider_ref, fee, JSON.stringify({ url: p.next_action?.url }), now(), pi.id);
      return { ...this.presentIntent(this.getIntent(pi.id)), next_action: p.next_action };
    }
    if (method === 'card') {
      let res;
      if (pi.status === 'requires_action') {
        if (String(otp) !== this.ctx.config.otpSandboxCode) {
          this.db.run("UPDATE payment_intents SET status = 'requires_payment_method', last_error = ?, updated_at = ? WHERE id = ?", '3-D Secure failed', now(), pi.id);
          const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.payment_failed', out);
          throw new MoneyError('authentication_failed', '3-D Secure code was wrong. Try again.', 402);
        }
        res = { status: 'succeeded', provider_ref: pi.provider_ref, brand: pi.card_brand, last4: pi.card_last4 };
      } else {
        if (!card || !card.number) throw new MoneyError('card_required', 'Card details are required');
        if (!/^\d{2}\/\d{2}$/.test(card.exp || '') || !/^\d{3,4}$/.test(card.cvc || '')) throw new MoneyError('invalid_card', 'Check the expiry (MM/YY) and CVC');
        const [mm, yy] = card.exp.split('/').map(Number);
        if (mm < 1 || mm > 12 || new Date(2000 + yy, mm) < new Date()) throw new MoneyError('card_expired', 'This card has expired');
        res = prov.chargeCard({ number: card.number, amount: pi.amount, currency: pi.currency });
        // Raw card data never touches storage; only brand and last4 persist.
      }
      if (res.status === 'failed') {
        this.db.run("UPDATE payment_intents SET last_error = ?, updated_at = ? WHERE id = ?", res.reason, now(), pi.id);
        const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.payment_failed', out);
        throw new MoneyError('card_declined', res.reason, 402);
      }
      if (res.status === 'requires_action') {
        const n = String(card.number).replace(/\s/g, '');
        this.db.run("UPDATE payment_intents SET status = 'requires_action', payment_method = 'card', provider_ref = ?, card_brand = 'visa', card_last4 = ?, updated_at = ? WHERE id = ?", res.provider_ref, n.slice(-4), now(), pi.id);
        return { ...this.presentIntent(this.getIntent(pi.id)), next_action: { type: '3ds_otp', hint: this.ctx.config.sandbox ? 'Sandbox 3-D Secure code is ' + this.ctx.config.otpSandboxCode : undefined } };
      }
      return this.db.tx(() => {
        if (manual) {
          this.db.run("UPDATE payment_intents SET status = 'requires_capture', payment_method = 'card', provider_ref = ?, card_brand = ?, card_last4 = ?, fee = ?, updated_at = ? WHERE id = ?", res.provider_ref, res.brand, res.last4, fee, now(), pi.id);
          const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.amount_capturable_updated', out); return out;
        }
        const t = this.postCapture(m, pi, { source: this.ledger.sys('settlement:CARD', pi.currency), payerCcy: pi.currency, payerAmt: pi.amount, captureAmt: pi.amount, fee, type: 'CHECKOUT' });
        this.db.run("UPDATE payment_intents SET status = 'succeeded', payment_method = 'card', provider_ref = ?, card_brand = ?, card_last4 = ?, fee = ?, amount_captured = amount, txn_id = ?, updated_at = ? WHERE id = ?", res.provider_ref, res.brand, res.last4, fee, t.id, now(), pi.id);
        this.core.notify(m.user_id, 'sale', 'New card payment', `${format(pi.amount, pi.currency)} · ${res.brand} ••${res.last4}`, pi.id);
        const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.succeeded', out); return out;
      });
    }
    throw new MoneyError('invalid_method', 'method must be wallet or card');
  }

  // Ledger posting for a capture: payer source (wallet, hold or card nostro) → merchant pending (+ fee), with FX if needed.
  postCapture(m, pi, { source, payerCcy, payerAmt, captureAmt, fee, payerId = null, type, consent = null }) {
    const entries = [{ account: source, dir: 'D', amount: payerAmt, currency: payerCcy }];
    if (payerCcy !== pi.currency) entries.push(
      { account: this.ledger.sys('fx', payerCcy), dir: 'C', amount: payerAmt, currency: payerCcy },
      { account: this.ledger.sys('fx', pi.currency), dir: 'D', amount: captureAmt, currency: pi.currency });
    entries.push({ account: this.merchantAcct(m, pi.currency, 'pending'), dir: 'C', amount: captureAmt - fee, currency: pi.currency });
    if (fee) entries.push({ account: this.ledger.sys('fees', pi.currency), dir: 'C', amount: fee, currency: pi.currency });
    return this.ledger.post({ type, userId: payerId, ref: pi.id, idempotencyKey: 'capture:' + pi.id, meta: { merchant_name: m.name }, entries, consent });
  }

  capture(m, piId, { amount_to_capture } = {}) {
    const pi = this.getIntent(piId, m.id);
    if (pi.status !== 'requires_capture') throw new MoneyError('invalid_state', 'Only authorised payments can be captured', 409);
    const cap = amount_to_capture == null ? pi.amount : assertAmount(amount_to_capture, 'amount_to_capture');
    if (cap > pi.amount) throw new MoneyError('invalid_amount', 'Cannot capture more than was authorised');
    const fee = Math.min(merchantFee(pi.payment_method, cap, pi.currency, this.fx), cap);
    return this.db.tx(() => {
      let t;
      if (pi.payment_method === 'wallet') {
        const payerCap = cap === pi.amount ? pi.payer_amount : Math.ceil(pi.payer_amount * cap / pi.amount);
        t = this.postCapture(m, pi, { source: this.ledger.sys('auth_hold', pi.payer_currency), payerCcy: pi.payer_currency, payerAmt: payerCap, captureAmt: cap, fee, payerId: pi.payer_user_id, type: 'CHECKOUT' });
        const release = pi.payer_amount - payerCap;
        if (release > 0) this.ledger.post({ type: 'AUTH_RELEASE', userId: pi.payer_user_id, ref: pi.id, idempotencyKey: 'release:' + pi.id, entries: [
          { account: this.ledger.sys('auth_hold', pi.payer_currency), dir: 'D', amount: release, currency: pi.payer_currency },
          { account: this.ledger.wallet(pi.payer_user_id, pi.payer_currency), dir: 'C', amount: release, currency: pi.payer_currency }] });
        this.db.run('UPDATE payment_intents SET payer_amount = ? WHERE id = ?', payerCap, pi.id);
      } else {
        t = this.postCapture(m, pi, { source: this.ledger.sys('settlement:CARD', pi.currency), payerCcy: pi.currency, payerAmt: cap, captureAmt: cap, fee, type: 'CHECKOUT' });
      }
      this.db.run("UPDATE payment_intents SET status = 'succeeded', amount_captured = ?, fee = ?, txn_id = ?, updated_at = ? WHERE id = ?", cap, fee, t.id, now(), pi.id);
      const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.succeeded', out); return out;
    });
  }

  cancel(m, piId) {
    const pi = this.getIntent(piId, m.id);
    if (!['requires_payment_method', 'requires_action', 'requires_capture'].includes(pi.status)) throw new MoneyError('invalid_state', `Cannot cancel a ${pi.status} payment`, 409);
    return this.db.tx(() => {
      if (pi.status === 'requires_capture' && pi.payment_method === 'wallet') {
        this.ledger.post({ type: 'AUTH_RELEASE', userId: pi.payer_user_id, ref: pi.id, idempotencyKey: 'release:' + pi.id, entries: [
          { account: this.ledger.sys('auth_hold', pi.payer_currency), dir: 'D', amount: pi.payer_amount, currency: pi.payer_currency },
          { account: this.ledger.wallet(pi.payer_user_id, pi.payer_currency), dir: 'C', amount: pi.payer_amount, currency: pi.payer_currency }] });
      }
      this.db.run("UPDATE payment_intents SET status = 'canceled', updated_at = ? WHERE id = ?", now(), pi.id);
      const out = this.presentIntent(this.getIntent(pi.id)); this.emit(m, 'payment_intent.canceled', out); return out;
    });
  }

  // Refunds come out of the merchant's balance (pending first, then available). Fees are not returned, as with PayPal/Stripe.
  refund(m, piId, { amount, reason } = {}) {
    const pi = this.getIntent(piId, m.id);
    if (pi.status !== 'succeeded') throw new MoneyError('invalid_state', 'Only succeeded payments can be refunded', 409);
    const amt = amount == null ? pi.amount_captured - pi.amount_refunded : assertAmount(amount);
    if (amt <= 0 || pi.amount_refunded + amt > pi.amount_captured) throw new MoneyError('invalid_amount', 'Refund exceeds the amount left to refund');
    return this.db.tx(() => {
      const pending = this.merchantAcct(m, pi.currency, 'pending'), avail = this.merchantAcct(m, pi.currency, 'available');
      const fromPending = Math.min(amt, Math.max(0, this.ledger.balance(pending)));
      const entries = [];
      if (fromPending) entries.push({ account: pending, dir: 'D', amount: fromPending, currency: pi.currency });
      if (amt - fromPending) entries.push({ account: avail, dir: 'D', amount: amt - fromPending, currency: pi.currency });
      if (pi.payment_method === 'wallet' && pi.payer_currency !== pi.currency) {
        // Refund the payer in the currency they paid, at the original rate (we carry the FX move, not the customer).
        const back = Math.floor(pi.payer_amount * amt / pi.amount_captured);
        entries.push({ account: this.ledger.sys('fx', pi.currency), dir: 'C', amount: amt, currency: pi.currency },
          { account: this.ledger.sys('fx', pi.payer_currency), dir: 'D', amount: back, currency: pi.payer_currency },
          { account: this.ledger.wallet(pi.payer_user_id, pi.payer_currency), dir: 'C', amount: back, currency: pi.payer_currency });
      } else if (pi.payment_method === 'wallet') {
        entries.push({ account: this.ledger.wallet(pi.payer_user_id, pi.currency), dir: 'C', amount: amt, currency: pi.currency });
      } else {
        entries.push({ account: this.ledger.sys('settlement:CARD', pi.currency), dir: 'C', amount: amt, currency: pi.currency });
      }
      const rid = id('re');
      const t = this.ledger.post({ type: 'CHECKOUT_REFUND', userId: pi.payer_user_id, ref: pi.id, entries, meta: { merchant_name: m.name, refund: rid } });
      this.db.run('INSERT INTO refunds (id, intent_id, amount, currency, reason, status, txn_id, created_at) VALUES (?,?,?,?,?,?,?,?)', rid, pi.id, amt, pi.currency, reason || null, 'succeeded', t.id, now());
      this.db.run('UPDATE payment_intents SET amount_refunded = amount_refunded + ?, updated_at = ? WHERE id = ?', amt, now(), pi.id);
      if (pi.payer_user_id) this.core.notify(pi.payer_user_id, 'refund', 'Refund received', `${format(amt, pi.currency)} from ${m.name}`, pi.id);
      const refund = { id: rid, payment_intent: pi.id, amount: amt, currency: pi.currency, reason: reason || null, status: 'succeeded' };
      this.emit(m, 'refund.succeeded', refund);
      return refund;
    });
  }

  presentIntent(p) {
    return {
      id: p.id, object: 'payment_intent', amount: p.amount, currency: p.currency, status: p.status, capture_method: p.capture_method, description: p.description,
      metadata: p.metadata ? JSON.parse(p.metadata) : {}, payment_method: p.payment_method, card: p.card_last4 ? { brand: p.card_brand, last4: p.card_last4 } : null,
      payer_currency: p.payer_currency, payer_amount: p.payer_amount, fee: p.fee, net: p.amount_captured ? p.amount_captured - p.fee : null,
      amount_captured: p.amount_captured, amount_refunded: p.amount_refunded, last_error: p.last_error, settled: !!p.settled, created_at: new Date(p.created_at).toISOString()
    };
  }

  // Complete hosted card payments once the provider confirms them (webhook nudge or polling).
  async tick() {
    const prov = this.ctx.providers.payments;
    if (!prov.live) return;
    for (const pi of this.db.all("SELECT * FROM payment_intents WHERE status = 'requires_action' AND payment_method = 'card_hosted' AND updated_at > ? LIMIT 20", now() - 2 * 3600_000)) {
      try {
        const v = await prov.verifyCharge({ id: pi.id, amount: pi.amount, currency: pi.currency });
        const m = this.db.one('SELECT * FROM merchants WHERE id = ?', pi.merchant_id);
        if (v.status === 'successful' && v.amount >= pi.amount && v.currency === pi.currency) {
          this.db.tx(() => {
            const t = this.postCapture(m, pi, { source: this.ledger.sys('settlement:' + prov.name.toUpperCase(), pi.currency), payerCcy: pi.currency, payerAmt: pi.amount, captureAmt: pi.amount, fee: pi.fee, type: 'CHECKOUT' });
            this.db.run("UPDATE payment_intents SET status = 'succeeded', payment_method = 'card', last_error = NULL, amount_captured = amount, txn_id = ?, updated_at = ? WHERE id = ?", t.id, now(), pi.id);
          });
          this.emit(m, 'payment_intent.succeeded', this.presentIntent(this.getIntent(pi.id)));
        } else if (v.status === 'failed') {
          this.db.run("UPDATE payment_intents SET status = 'requires_payment_method', last_error = 'Card payment failed', updated_at = ? WHERE id = ?", now(), pi.id);
          this.emit(m, 'payment_intent.payment_failed', this.presentIntent(this.getIntent(pi.id)));
        }
      } catch (e) { this.ctx.log('hosted card verify', pi.id, e.message); }
    }
  }

  // ---------- Payment links ----------
  createLink(m, { title, amount, currency }) {
    if (!title) throw new MoneyError('invalid_title', 'Give the link a title');
    const ccy = assertCurrency(currency); assertAmount(amount);
    const lid = 'plink_' + crypto.randomBytes(6).toString('base64url');
    this.db.run('INSERT INTO payment_links (id, merchant_id, title, amount, currency, created_at) VALUES (?,?,?,?,?,?)', lid, m.id, String(title).slice(0, 80), amount, ccy, now());
    return this.presentLink(this.db.one('SELECT * FROM payment_links WHERE id = ?', lid));
  }
  links(m) { return this.db.all('SELECT * FROM payment_links WHERE merchant_id = ? ORDER BY created_at DESC', m.id).map(l => this.presentLink(l)); }
  presentLink(l) {
    const paid = this.db.one("SELECT COUNT(*) c, COALESCE(SUM(amount_captured),0) s FROM payment_intents WHERE link_id = ? AND status = 'succeeded'", l.id);
    return { id: l.id, title: l.title, amount: l.amount, currency: l.currency, active: !!l.active, url: `${this.ctx.config.publicUrl}/pay.html#${l.id}`, payments: paid.c, collected: paid.s };
  }
  openLink(linkId) {
    const l = this.db.one('SELECT * FROM payment_links WHERE id = ? AND active = 1', linkId);
    if (!l) throw new MoneyError('not_found', 'This payment link is not active', 404);
    const m = this.db.one('SELECT * FROM merchants WHERE id = ?', l.merchant_id);
    return this.createIntent(m, { amount: l.amount, currency: l.currency, description: l.title, link_id: l.id });
  }

  // ---------- Settlement: pending → available, optionally auto-converted to the merchant's settlement currency ----------
  runSettlement(m, { olderThanMs = this.ctx.config.settlementDelayMs } = {}) {
    const cutoff = now() - olderThanMs;
    const due = this.db.all("SELECT currency, COUNT(*) c, SUM(amount_captured) gross, SUM(fee) fees FROM payment_intents WHERE merchant_id = ? AND status = 'succeeded' AND settled = 0 AND updated_at <= ? GROUP BY currency", m.id, cutoff);
    const out = [];
    for (const d of due) {
      if (m.auto_convert && m.settlement_ccy !== d.currency && !this.fx.available(d.currency, m.settlement_ccy)) continue;    // stays pending until there is a live rate
      out.push(this.db.tx(() => {
        const pendingAcct = this.merchantAcct(m, d.currency, 'pending');
        const net = Math.min(d.gross - d.fees, this.ledger.balance(pendingAcct));    // refunds may already have drawn on pending
        const sid = id('stl');
        let payoutCcy = d.currency, payoutAmt = net, rate = 1, t = null;
        if (net > 0) {
          const entries = [{ account: pendingAcct, dir: 'D', amount: net, currency: d.currency }];
          if (m.auto_convert && m.settlement_ccy !== d.currency) {
            const r = this.fx.rate(d.currency, m.settlement_ccy); rate = r.rate; payoutCcy = m.settlement_ccy;
            payoutAmt = Math.floor(net / factor(d.currency) * rate * factor(payoutCcy));
            entries.push({ account: this.ledger.sys('fx', d.currency), dir: 'C', amount: net, currency: d.currency },
              { account: this.ledger.sys('fx', payoutCcy), dir: 'D', amount: payoutAmt, currency: payoutCcy });
          }
          entries.push({ account: this.merchantAcct(m, payoutCcy, 'available'), dir: 'C', amount: payoutAmt, currency: payoutCcy });
          t = this.ledger.post({ type: 'SETTLEMENT', ref: sid, entries, meta: { merchant: m.id } });
        }
        this.db.run("UPDATE payment_intents SET settled = 1 WHERE merchant_id = ? AND currency = ? AND status = 'succeeded' AND settled = 0 AND updated_at <= ?", m.id, d.currency, cutoff);
        this.db.run('INSERT INTO settlements (id, merchant_id, currency, gross, fees, net, count, payout_currency, payout_amount, fx_rate, status, txn_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          sid, m.id, d.currency, d.gross, d.fees, net, d.c, payoutCcy, payoutAmt, rate, 'paid', t?.id || null, now());
        const s = this.presentSettlement(this.db.one('SELECT * FROM settlements WHERE id = ?', sid));
        this.emit(m, 'settlement.paid', s);
        return s;
      }));
    }
    return out;
  }
  settlements(m) { return this.db.all('SELECT * FROM settlements WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 50', m.id).map(s => this.presentSettlement(s)); }
  presentSettlement(s) { return { id: s.id, currency: s.currency, gross: s.gross, fees: s.fees, net: s.net, count: s.count, payout_currency: s.payout_currency, payout_amount: s.payout_amount, fx_rate: s.fx_rate, status: s.status, created_at: new Date(s.created_at).toISOString() }; }
  // Move available merchant funds to the owner's personal wallet (instant). From there: any payout rail.
  withdraw(m, user, { currency, amount }, pin) {
    this.core.checkPin(user, pin);
    const ccy = assertCurrency(currency); assertAmount(amount);
    this.core.assertCanReceive(user.id, amount, ccy);
    const t = this.ledger.post({ type: 'MERCHANT_WITHDRAW', userId: user.id, ref: m.id, entries: [
      { account: this.merchantAcct(m, ccy, 'available'), dir: 'D', amount, currency: ccy },
      { account: this.ledger.wallet(user.id, ccy), dir: 'C', amount, currency: ccy }] });
    return { transaction_id: t.id, amount, currency: ccy };
  }

  // ---------- Webhooks: HMAC-SHA256 signed, at-least-once, exponential backoff ----------
  emit(m, type, data) {
    const evId = id('evt');
    const payload = JSON.stringify({ id: evId, type, created: Math.floor(now() / 1000), livemode: !this.ctx.config.sandbox, data: { object: data } });
    this.db.run('INSERT INTO webhook_events (id, merchant_id, type, payload, status, next_attempt_at, created_at) VALUES (?,?,?,?,?,?,?)', evId, m.id, type, payload, m.webhook_url ? 'pending' : 'no_endpoint', now(), now());
    return evId;
  }
  static sign(secret, payload, t = Math.floor(Date.now() / 1000)) {
    return `t=${t},v1=` + crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  }
  // Helper merchants can copy: verify a Howfar-Signature header (constant time, 5 minute tolerance).
  static verifySignature(secret, payload, header, toleranceS = 300) {
    const parts = Object.fromEntries(String(header || '').split(',').map(p => p.split('=')));
    if (!parts.t || !parts.v1) return false;
    if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceS) return false;
    const exp = crypto.createHmac('sha256', secret).update(`${parts.t}.${payload}`).digest('hex');
    return exp.length === parts.v1.length && crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(parts.v1));
  }
  assertWebhookUrlShape(u) {
    let url; try { url = new URL(u); } catch { throw new MoneyError('invalid_webhook_url', 'Webhook URL is not a valid URL'); }
    if (url.protocol !== 'https:' && !(this.ctx.config.allowLocalWebhooks && url.protocol === 'http:')) throw new MoneyError('invalid_webhook_url', 'Webhook URL must use https');
    if (url.username || url.password) throw new MoneyError('invalid_webhook_url', 'Webhook URL must not contain credentials');
  }
  async assertSafeDestination(u) {
    const url = new URL(u);
    if (this.ctx.config.allowLocalWebhooks) return;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map(a => a.address);
    if (!addrs.length || addrs.some(isPrivateIp)) throw new Error('Webhook destination resolves to a private address');
  }
  async deliverDue(fetchImpl = fetch) {
    const due = this.db.all("SELECT e.*, m.webhook_url, m.webhook_secret FROM webhook_events e JOIN merchants m ON m.id = e.merchant_id WHERE e.status IN ('pending','retrying') AND e.next_attempt_at <= ? LIMIT 20", now());
    for (const ev of due) {
      const attempts = ev.attempts + 1;
      try {
        if (!ev.webhook_url) throw new Error('No endpoint configured');
        await this.assertSafeDestination(ev.webhook_url);
        const res = await fetchImpl(ev.webhook_url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
          headers: { 'content-type': 'application/json', 'user-agent': 'Howfar-Webhooks/2.0', 'howfar-signature': Gateway.sign(ev.webhook_secret, ev.payload), 'howfar-event-id': ev.id }, body: ev.payload });
        if (res.status < 200 || res.status >= 300) throw new Error('Endpoint answered HTTP ' + res.status);
        this.db.run("UPDATE webhook_events SET status = 'delivered', attempts = ?, last_error = NULL WHERE id = ?", attempts, ev.id);
      } catch (e) {
        const dead = attempts >= WEBHOOK_BACKOFF_S.length;
        this.db.run('UPDATE webhook_events SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?', dead ? 'failed' : 'retrying', attempts, String(e.message).slice(0, 300), now() + WEBHOOK_BACKOFF_S[Math.min(attempts - 1, WEBHOOK_BACKOFF_S.length - 1)] * 1000, ev.id);
      }
    }
  }
  events(m, limit = 30) { return this.db.all('SELECT id, type, status, attempts, last_error, created_at FROM webhook_events WHERE merchant_id = ? ORDER BY created_at DESC LIMIT ?', m.id, limit).map(e => ({ ...e, created_at: new Date(e.created_at).toISOString() })); }
  resend(m, evId) {
    const r = this.db.run("UPDATE webhook_events SET status = 'pending', next_attempt_at = ? WHERE id = ? AND merchant_id = ?", now(), evId, m.id);
    if (!r.changes) throw new MoneyError('not_found', 'Event not found', 404);
    return { ok: true };
  }
  stats(m) {
    const r = this.db.one("SELECT COUNT(*) c, COALESCE(SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END),0) ok FROM payment_intents WHERE merchant_id = ? AND created_at > ?", m.id, now() - 30 * 86400_000);
    const vol = this.db.all("SELECT currency, SUM(amount_captured) v FROM payment_intents WHERE merchant_id = ? AND status = 'succeeded' GROUP BY currency", m.id);
    return { payments_30d: r.c, succeeded_30d: r.ok, success_rate: r.c ? Math.round(r.ok / r.c * 1000) / 10 : null, volume: vol };
  }
}
module.exports = { Gateway, merchantFee, isPrivateIp };

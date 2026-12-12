'use strict';
// Real-money connections shared by agents, loans and Ajo:
//  - Static virtual accounts (a NUBAN per customer): bank transfers in, used for wallet top-ups and agent float.
//  - Saved cards (Flutterwave card tokens) and bank mandates (Mono Direct Debit) for consented auto-collection.
//  - Credit bureau summaries for loan decisions.
// Raw BVN is passed through to the provider for the one call that needs it and is never stored.
const { id, now } = require('./db');
const { MoneyError, format } = require('./money');
const { sha256 } = require('./core');

const DAY = 86400_000;
const BUREAU_TTL = 30 * DAY;

class Collections {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.ledger = ctx.ledger; this.core = ctx.core; }
  get payments() { return this.ctx.providers.payments; }
  get dd() { return this.ctx.providers.directDebit; }
  get bureau() { return this.ctx.providers.bureau; }
  user(uid) { return this.db.one('SELECT * FROM users WHERE id = ?', uid); }

  // The BVN must be the one this account was verified with (we only hold a peppered hash of it).
  checkBvn(user, bvn, { required }) {
    const v = String(bvn || '').replace(/\D/g, '');
    if (!v) { if (required) throw new MoneyError('bvn_required', 'Enter your BVN to continue', 400); return null; }
    if (v.length !== 11) throw new MoneyError('invalid_identity', 'BVN is 11 digits');
    if (!this.ctx.config.sandbox && user.identity_hash !== sha256('bvn|' + v + '|' + this.ctx.config.identityPepper))
      throw new MoneyError('bvn_mismatch', 'Use the BVN you verified your account with. If you verified with NIN, verify your BVN first.', 403);
    return v;
  }

  // ======================= virtual accounts =======================
  virtualAccounts(user) { return this.db.all("SELECT * FROM virtual_accounts WHERE user_id = ? AND status = 'active'", user.id).map(v => this.vaView(v)); }
  vaView(v) { return { id: v.id, account_number: v.account_number, bank_name: v.bank_name, account_name: v.account_name, currency: v.currency, provider: v.provider, created_at: new Date(v.created_at).toISOString() }; }
  async createVirtualAccount(user, { bvn } = {}) {
    if (user.tier < 2) throw new MoneyError('tier_required', 'Verify your BVN or NIN to get a personal account number', 403);
    const existing = this.db.one("SELECT * FROM virtual_accounts WHERE user_id = ? AND status = 'active'", user.id);
    if (existing) return this.vaView(existing);
    const v = this.checkBvn(user, bvn, { required: this.payments.live });
    const vid = id('va');
    let r;
    try { r = await this.payments.createVirtualAccount({ ref: vid, user, bvn: v, narration: `Howfar/${user.name || user.handle}` }); }
    catch (e) { throw new MoneyError('provider_unavailable', e.retryable ? 'Account number service is busy. Try again shortly.' : 'The bank could not create your account number: ' + e.message.replace(/^\w+: /, ''), e.retryable ? 503 : 422); }
    this.db.run('INSERT INTO virtual_accounts (id, user_id, provider, tx_ref, account_number, bank_name, account_name, currency, provider_ref, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      vid, user.id, this.payments.name, vid, r.account_number, r.bank_name, r.account_name || user.name, 'NGN', r.provider_ref, 'active', now());
    this.core.audit(user.id, 'va.create', vid, { provider: this.payments.name });
    return this.vaView(this.db.one('SELECT * FROM virtual_accounts WHERE id = ?', vid));
  }
  // Called from the provider webhook (a hint only). The transaction is re-read from the provider before any credit.
  // `prov` is the adapter whose webhook announced it (Flutterwave matches by tx_ref, Paystack by customer code).
  async handleInbound(providerTxnId, prov = this.payments) {
    const t = await prov.verifyTransaction(providerTxnId);
    if (t.status !== 'successful') return { credited: false, reason: t.status };
    const va = t.tx_ref ? this.db.one('SELECT * FROM virtual_accounts WHERE tx_ref = ?', t.tx_ref)
      : t.account_ref ? this.db.one("SELECT * FROM virtual_accounts WHERE provider = ? AND provider_ref = ? AND status = 'active'", prov.name, t.account_ref) : null;
    if (!va) return { credited: false, reason: 'unknown_account' };
    if (t.currency !== va.currency || !(t.amount > 0)) return { credited: false, reason: 'mismatch' };
    const key = `va:${prov.name}:${t.provider_id}`;
    if (this.db.one('SELECT 1 FROM transactions WHERE idempotency_key = ?', key)) return { credited: false, reason: 'duplicate' };
    // Over the balance cap: park in review rather than bounce. Ops returns it to the sender.
    let capped = false;
    try { this.core.assertCanReceive(va.user_id, t.amount, 'NGN'); } catch { capped = true; }
    const txn = this.db.tx(() => this.ledger.post({ type: capped ? 'INBOUND_REVIEW' : 'INBOUND', userId: va.user_id, ref: va.id, idempotencyKey: key, meta: { sender_name: t.sender || 'Bank transfer', rail: 'NIP', virtual_account: va.account_number },
      entries: [{ account: this.ledger.sys('settlement:' + prov.name.toUpperCase(), 'NGN'), dir: 'D', amount: t.amount, currency: 'NGN' },
        { account: capped ? this.ledger.sys('review', 'NGN') : this.ledger.wallet(va.user_id, 'NGN'), dir: 'C', amount: t.amount, currency: 'NGN' }] }));
    this.core.notify(va.user_id, 'inbound', capped ? 'Transfer held for review' : 'Money received', capped ? `${format(t.amount, 'NGN')} is above your balance limit. Upgrade your tier or we will return it.` : `${format(t.amount, 'NGN')} from ${t.sender || 'a bank transfer'}`, txn.id);
    return { credited: !capped, transaction_id: txn.id, amount: t.amount };
  }
  async simulateInbound(user, { amount, sender_name }) {
    if (!this.ctx.config.sandbox || this.payments.live) throw new MoneyError('not_found', 'Sandbox only', 404);
    const va = this.db.one("SELECT * FROM virtual_accounts WHERE user_id = ? AND status = 'active'", user.id);
    if (!va) throw new MoneyError('not_found', 'Create your account number first', 404);
    const pid = this.ctx.providers.sandbox.recordInbound({ tx_ref: va.tx_ref, amount, sender: sender_name || 'ADEBAYO TRADERS' });
    return this.handleInbound(pid);
  }

  // ======================= saved cards and mandates =======================
  methods(user) { return this.db.all("SELECT * FROM payment_methods WHERE user_id = ? AND status != 'revoked' ORDER BY created_at DESC", user.id).map(m => this.pmView(m)); }
  pmView(m) { return { id: m.id, kind: m.kind, label: m.label, status: m.status, autocollect: !!m.autocollect, max_amount: m.max_amount, consent_at: m.consent_at ? new Date(m.consent_at).toISOString() : null, created_at: new Date(m.created_at).toISOString() }; }
  // After a successful hosted card payment where the customer ticked "save this card".
  saveCard(userId, card, providerName = this.payments.name) {
    if (!card?.token) return;
    const fp = sha256(userId + '|' + card.token);
    if (this.db.one('SELECT 1 FROM payment_methods WHERE fingerprint = ?', fp)) return;
    this.db.run('INSERT INTO payment_methods (id, user_id, kind, provider, token, fingerprint, label, status, autocollect, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id('pm'), userId, 'card', providerName, card.token, fp, `${(card.brand || 'card').toUpperCase()} •••• ${card.last4 || '????'}`, 'active', 0, now());
  }
  async startMandate(user, { bvn, max_amount, months = 12 }, pin) {
    this.core.checkPin(user, pin);
    if (user.tier < 2) throw new MoneyError('tier_required', 'Verify your identity first', 403);
    const max = Number(max_amount); if (!Number.isSafeInteger(max) || max < 1_000_00 || max > 5_000_000_00) throw new MoneyError('invalid_amount', 'Set a maximum between ₦1,000 and ₦5,000,000');
    const v = this.checkBvn(user, bvn, { required: this.dd.name !== 'sandbox' });
    const pid = id('pm');
    const start = new Date(), end = new Date(Date.now() + Math.min(24, Math.max(1, months)) * 30 * DAY);
    let r;
    try { r = await this.dd.createMandate({ ref: pid, user, bvn: v, maxAmount: max, startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10), description: 'Howfar loan and Ajo auto-collection' }); }
    catch (e) { throw new MoneyError('provider_unavailable', 'Direct debit setup is unavailable. Try again shortly.', 503); }
    this.db.run('INSERT INTO payment_methods (id, user_id, kind, provider, token, label, status, autocollect, max_amount, consent_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      pid, user.id, 'mandate', this.dd.name, r.provider_ref, 'Bank account (direct debit)', 'pending', 1, max, now(), now());
    this.core.audit(user.id, 'mandate.start', pid, { max });
    return { ...this.pmView(this.db.one('SELECT * FROM payment_methods WHERE id = ?', pid)), next_action: r.next_action };
  }
  async refreshMandate(pmId) {
    const m = this.db.one("SELECT * FROM payment_methods WHERE id = ? AND kind = 'mandate'", pmId);
    if (!m || m.status === 'revoked') return null;
    const s = await this.dd.mandateStatus(m.token);
    const label = s.bank ? `${s.bank} •••• ${s.last4 || ''}`.trim() : m.label;
    this.db.run('UPDATE payment_methods SET status = ?, label = ? WHERE id = ?', s.status, label, m.id);
    return this.pmView(this.db.one('SELECT * FROM payment_methods WHERE id = ?', m.id));
  }
  async methodStatus(user, pmId) {
    const m = this.db.one('SELECT * FROM payment_methods WHERE id = ? AND user_id = ?', pmId, user.id);
    if (!m) throw new MoneyError('not_found', 'Not found', 404);
    return m.kind === 'mandate' && m.status === 'pending' ? this.refreshMandate(m.id) : this.pmView(m);
  }
  // Consent is explicit and per method; turning it off takes effect immediately.
  setAutocollect(user, pmId, on, pin) {
    this.core.checkPin(user, pin);
    const m = this.db.one("SELECT * FROM payment_methods WHERE id = ? AND user_id = ? AND status != 'revoked'", pmId, user.id);
    if (!m) throw new MoneyError('not_found', 'Not found', 404);
    this.db.run('UPDATE payment_methods SET autocollect = ?, consent_at = ? WHERE id = ?', on ? 1 : 0, on ? now() : null, m.id);
    this.core.audit(user.id, on ? 'autocollect.on' : 'autocollect.off', m.id, {});
    return this.pmView(this.db.one('SELECT * FROM payment_methods WHERE id = ?', m.id));
  }
  async removeMethod(user, pmId) {
    const m = this.db.one("SELECT * FROM payment_methods WHERE id = ? AND user_id = ? AND status != 'revoked'", pmId, user.id);
    if (!m) throw new MoneyError('not_found', 'Not found', 404);
    if (m.kind === 'mandate') { try { await this.dd.cancelMandate(m.token); } catch (e) { this.ctx.log('mandate cancel', e.message); } }
    this.db.run("UPDATE payment_methods SET status = 'revoked', autocollect = 0, token = NULL WHERE id = ?", m.id);
    return { ok: true };
  }

  // Pull `amount` into the customer's NGN wallet from a consented method. At most one attempt per purpose per day.
  // The money lands as an ordinary verified charge; the loan/Ajo worker then takes it from the wallet.
  async collect(userId, amount, purpose, ref) {
    if (!(amount >= 100_00)) return null;
    const recent = this.db.one('SELECT 1 FROM collection_attempts WHERE purpose = ? AND ref = ? AND created_at > ?', purpose, ref, now() - DAY);
    if (recent) return null;
    const pm = this.db.one("SELECT * FROM payment_methods WHERE user_id = ? AND autocollect = 1 AND status = 'active' ORDER BY CASE kind WHEN 'mandate' THEN 0 ELSE 1 END, created_at DESC LIMIT 1", userId);
    if (!pm) return null;
    const amt = pm.max_amount ? Math.min(amount, pm.max_amount) : amount;
    const u = this.user(userId);
    const chgId = id('chg');
    const isMandate = pm.kind === 'mandate';
    // A saved card is charged by the provider that issued its token (a Paystack authorization code only works at Paystack).
    const cardProv = isMandate ? null : ((this.ctx.providers.byName && this.ctx.providers.byName(pm.provider)) || this.payments);
    this.db.run('INSERT INTO charges (id, user_id, method, currency, amount, fee, status, provider, purpose, purpose_ref, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      chgId, userId, isMandate ? 'direct_debit' : 'card_token', 'NGN', amt, 0, 'pending', isMandate ? 'directDebit' : cardProv.name, purpose, ref, now(), now());
    this.db.run('INSERT INTO collection_attempts (id, user_id, purpose, ref, charge_id, amount, created_at) VALUES (?,?,?,?,?,?,?)', id('col'), userId, purpose, ref, chgId, amt, now());
    try {
      const r = isMandate ? await this.dd.debit({ ref: chgId, mandateId: pm.token, amount: amt })
        : await cardProv.chargeToken({ ref: chgId, token: pm.token, amount: amt, currency: 'NGN', customer: u });
      if (r.status === 'failed') { this.db.run("UPDATE charges SET status = 'failed', updated_at = ? WHERE id = ?", now(), chgId); return null; }
      this.db.run('UPDATE charges SET provider_ref = ?, settle_at = ? WHERE id = ?', r.provider_ref, now() + (this.ctx.config.sandbox && !this.payments.live ? 0 : 30_000), chgId);
      this.core.notify(userId, purpose, 'Auto-collection started', `We are collecting ${format(amt, 'NGN')} from ${pm.label} as you agreed.`, ref);
      return chgId;
    } catch (e) {
      this.db.run("UPDATE charges SET status = 'failed', updated_at = ? WHERE id = ?", now(), chgId);
      this.ctx.log('autocollect', purpose, ref, e.message);
      return null;
    }
  }

  // ======================= credit bureau =======================
  async creditReport(user, bvn) {
    const cached = this.db.one('SELECT * FROM credit_reports WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1', user.id, now() - BUREAU_TTL);
    if (cached) return JSON.parse(cached.summary);
    const v = this.checkBvn(user, bvn, { required: this.bureau.name !== 'sandbox' }) || '22222222221';
    let s;
    try { s = await this.bureau.creditReport({ bvn: v }); }
    catch (e) { throw new MoneyError('bureau_unavailable', 'The credit bureau is unavailable right now. Try again later.', 503); }
    this.db.run('INSERT INTO credit_reports (id, user_id, provider, summary, created_at) VALUES (?,?,?,?,?)', id('crb'), user.id, this.bureau.name, JSON.stringify(s), now());
    this.core.audit(user.id, 'bureau.check', this.bureau.name, { found: s.found, delinquent: s.delinquent_facilities ?? null });
    return s;
  }
  latestReport(userId) { const r = this.db.one('SELECT summary FROM credit_reports WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1', userId, now() - BUREAU_TTL); return r ? JSON.parse(r.summary) : null; }
}
module.exports = { Collections };

'use strict';
// Wallets, funding, FX conversion, P2P, local and cross-border payouts, vaults and virtual cards.
const crypto = require('node:crypto');
const { id, now } = require('./db');
const { MoneyError, CURRENCIES, assertCurrency, assertAmount, factor, convertMinor, format } = require('./money');
const { RAILS, eligibleRails, validateBeneficiary, railFee } = require('./rails');
const { FX } = require('./fx');

// Users read times in Nigerian time, e.g. "19 Dec 2026, 14:05 WAT".
const lagosTime = ms => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WAT';

const FUND_METHODS = {
  bank_transfer: { name: 'Bank transfer', bps: 0, cap: null, eta: 3 },
  enaira: { name: 'eNaira wallet', bps: 0, cap: null, eta: 2 },
  card: { name: 'Debit card', bps: 100, cap: 2000_00, eta: 1 },           // 1% capped at ₦2,000 equivalent
  ussd: { name: 'USSD', bps: 0, cap: null, eta: 4 }
};

function ibanCheck(country, bban) {
  const r = (bban + country + '00').replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  let m = 0; for (const ch of r) m = (m * 10 + Number(ch)) % 97;
  return country + String(98 - m).padStart(2, '0') + bban;
}
function digitsFrom(seed, n) {
  const h = crypto.createHash('sha256').update(seed).digest();
  let s = ''; for (let i = 0; s.length < n; i++) s += (h[i % h.length] % 10);
  return s.slice(0, n);
}

class Payments {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.ledger = ctx.ledger; this.fx = ctx.fx; this.core = ctx.core; }

  // ---------- Wallets ----------
  openWallet(user, ccy) {
    ccy = assertCurrency(ccy);
    this.core.assertCurrencyAllowed(user, ccy);
    this.ledger.wallet(user.id, ccy);
    return this.wallets(user).find(w => w.currency === ccy);
  }
  wallets(user) {
    const rows = this.db.all("SELECT * FROM accounts WHERE owner_id = ? AND id LIKE 'wallet:%' ORDER BY created_at", user.id);
    const holds = {};
    for (const r of this.db.all("SELECT payer_currency c, SUM(payer_amount) s FROM payment_intents WHERE payer_user_id = ? AND status = 'requires_capture' AND payment_method = 'wallet' GROUP BY payer_currency", user.id)) holds[r.c] = r.s;
    return rows.map(a => ({
      currency: a.currency, name: CURRENCIES[a.currency].name, symbol: CURRENCIES[a.currency].symbol, flag: CURRENCIES[a.currency].flag,
      balance: this.ledger.balanceOf(a), on_hold: holds[a.currency] || 0, account_details: this.accountDetails(user, a.currency)
    }));
  }
  // Local receiving details per currency so the user can be paid from abroad like a local (sandbox numbers, valid formats).
  accountDetails(user, ccy) {
    if (!this.ctx.config.sandbox) {
      // Production shows only an account number a bank really issued.
      const va = ccy === 'NGN' && this.db.one("SELECT * FROM virtual_accounts WHERE user_id = ? AND status = 'active'", user.id);
      return va ? { rail: 'NIP', bank_name: va.bank_name, account_number: va.account_number, account_name: va.account_name || user.name } : null;
    }
    const seed = user.id + ccy;
    switch (ccy) {
      case 'NGN': return { rail: 'NIP', bank_name: 'Howfar MFB (sandbox)', bank_code: '090999', account_number: digitsFrom(seed, 10), account_name: user.name };
      case 'USD': return { rail: 'ACH / Fedwire', bank_name: 'Lead Bank (sandbox)', routing_number: '101019644', account_number: '8' + digitsFrom(seed, 11), account_name: user.name, swift: 'LEADUS44' };
      case 'GBP': return { rail: 'Faster Payments', bank_name: 'Howfar UK (sandbox)', sort_code: '040075', account_number: digitsFrom(seed, 8), account_name: user.name };
      case 'EUR': return { rail: 'SEPA Instant', bank_name: 'Howfar EU UAB (sandbox)', iban: ibanCheck('LT', '32500' + digitsFrom(seed, 11)), bic: 'HOWFLT22', account_name: user.name };
      case 'KES': return { rail: 'M-Pesa Paybill', paybill: '4123456', account: digitsFrom(seed, 8) };
      case 'GHS': return { rail: 'MoMo', merchant_id: digitsFrom(seed, 9) };
      default: return { rail: 'SWIFT', bic: 'HOWFNGLA', account_number: digitsFrom(seed, 12), account_name: user.name };
    }
  }

  // ---------- Funding (collections). PENDING row is written before the provider call; credit only after verify. ----------
  get provider() { return this.ctx.providers.payments; }
  // Wallet top-ups can use a different provider from payouts (FUNDING_PROVIDER), e.g. Paystack in, Flutterwave out.
  get funding() { return this.ctx.providers.funding || this.ctx.providers.payments; }
  // Which adapter verifies a charge: the one that created it (stored by name), so changing config never strands a charge.
  verifierFor(chg) {
    const P = this.ctx.providers;
    if (chg.provider === 'directDebit') return P.directDebit;
    if (!chg.provider || chg.provider === 'payments') return P.payments;
    return (P.byName && P.byName(chg.provider)) || P.payments;
  }
  async fund(user, { currency = 'NGN', amount, method = 'bank_transfer', save_card = false }, idemKey) {
    const ccy = assertCurrency(currency); assertAmount(amount);
    const m = FUND_METHODS[method];
    if (!m) throw new MoneyError('invalid_method', `method must be one of ${Object.keys(FUND_METHODS).join(', ')}`);
    if ((method === 'enaira' || method === 'ussd') && ccy !== 'NGN') throw new MoneyError('invalid_method', `${m.name} only funds NGN`);
    this.core.assertCurrencyAllowed(user, ccy);
    this.core.assertCanReceive(user.id, amount, ccy);
    this.ledger.wallet(user.id, ccy);
    const capMinor = m.cap ? Math.round(m.cap / 100 * this.fx.mid('NGN', ccy) * factor(ccy)) : null;
    let fee = Math.ceil(amount * m.bps / 10_000); if (capMinor != null) fee = Math.min(fee, capMinor);
    const chgId = id('chg');
    // The pending row exists before the provider call, so a crash after the call still leaves something to reconcile.
    this.db.run('INSERT INTO charges (id, user_id, method, currency, amount, fee, status, settle_at, provider, save_method, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      chgId, user.id, method, ccy, amount, fee, 'pending', null, this.funding.name, method === 'card' && save_card ? 1 : 0, now(), now());
    let p;
    try { p = await this.funding.fund({ ref: chgId, method, amount, currency: ccy, customer: user }); }
    catch (e) {
      this.db.run("UPDATE charges SET status = 'failed', updated_at = ? WHERE id = ?", now(), chgId);
      if (e.unsupported) throw new MoneyError('invalid_method', e.message.replace(/^\w+: /, ''), 422);
      throw new MoneyError('provider_unavailable', 'Payment provider is unavailable. Nothing was charged. Try again shortly.', 503);
    }
    this.db.run('UPDATE charges SET provider_ref = ?, settle_at = ? WHERE id = ?', p.provider_ref, now() + this.funding.delayFor(m.eta), chgId);
    return { ...this.presentCharge(this.db.one('SELECT * FROM charges WHERE id = ?', chgId)), next_action: p.next_action || null };
  }
  // Provider webhooks only make a charge due for verification; they never credit anything themselves.
  // A payment page can outlive our 2 hour wait, or succeed on a second try after a declined card. When the provider says
  // such a charge was paid after all, look at it again: the money was taken, so it must be credited or delivered.
  reopenCharge(ref) { this.db.run("UPDATE charges SET status = 'pending', settle_at = ? WHERE id = ? AND status IN ('expired','failed') AND provider_ref IS NOT NULL", now(), ref); }
  nudgeCharge(ref) { this.db.run("UPDATE charges SET settle_at = ? WHERE id = ? AND status = 'pending'", now(), ref); }
  // Called by the worker when the (simulated) provider webhook fires. Verifies with the provider before crediting.
  async settleCharge(chg) {
    const verifier = this.verifierFor(chg);
    const verified = chg.provider === 'directDebit' ? await verifier.verifyDebit(chg) : await verifier.verifyCharge(chg);
    if (verified.status === 'pending') {
      // Abandoned hosted payments expire after 2 hours.
      if (now() - chg.created_at > 2 * 3600_000) this.db.run("UPDATE charges SET status = 'expired', updated_at = ? WHERE id = ?", now(), chg.id);
      else this.db.run('UPDATE charges SET settle_at = ? WHERE id = ?', now() + (verifier.pollAfterMs ? verifier.pollAfterMs() : this.provider.pollAfterMs()), chg.id);
      return;
    }
    if (verified.status === 'failed') { this.db.run("UPDATE charges SET status = 'failed', updated_at = ? WHERE id = ?", now(), chg.id); return; }
    if (verified.amount < chg.amount || verified.currency !== chg.currency) {
      this.db.run("UPDATE charges SET status = 'review', updated_at = ? WHERE id = ?", now(), chg.id); return;
    }
    if (this.db.one('SELECT status FROM charges WHERE id = ?', chg.id).status !== 'pending') return;
    const settlement = this.ledger.sys('settlement:' + (verifier.name !== 'sandbox' || chg.purpose === 'bill' ? verifier.name.toUpperCase() : chg.method.toUpperCase()), chg.currency);
    if (chg.purpose === 'bill') {
      this.db.tx(() => { const t = this.ctx.orders.postPaid(chg, settlement); this.db.run("UPDATE charges SET status = 'succeeded', txn_id = ?, updated_at = ? WHERE id = ?", t.id, now(), chg.id); });
      await this.products.deliverBill(chg.purpose_ref);
      return;
    }
    this.db.tx(() => {
      const entries = [
        { account: settlement, dir: 'D', amount: chg.amount, currency: chg.currency },
        { account: this.ledger.wallet(chg.user_id, chg.currency), dir: 'C', amount: chg.amount - chg.fee, currency: chg.currency }
      ];
      if (chg.fee) entries.push({ account: this.ledger.sys('fees', chg.currency), dir: 'C', amount: chg.fee, currency: chg.currency });
      const t = this.ledger.post({ type: chg.purpose ? 'AUTO_COLLECT' : 'FUND', entries, idempotencyKey: 'fund:' + chg.id, userId: chg.user_id, ref: chg.id, meta: { method: chg.method, purpose: chg.purpose || null } });
      this.db.run("UPDATE charges SET status = 'succeeded', txn_id = ?, updated_at = ? WHERE id = ?", t.id, now(), chg.id);
      if (chg.save_method && verified.card && this.collections) this.collections.saveCard(chg.user_id, verified.card, verifier.name);
    });
    this.core.notify(chg.user_id, 'fund', chg.purpose ? 'Auto-collection received' : 'Money added', `${format(chg.amount - chg.fee, chg.currency)} via ${FUND_METHODS[chg.method]?.name || (chg.method === 'direct_debit' ? 'direct debit' : 'saved card')}`, chg.id);
    if (chg.purpose && this.products) await this.products.afterCollection(chg.purpose, chg.purpose_ref, chg.user_id);
  }
  // "Check now": the app calls this after the customer returns from checkout, instead of waiting for the next poll.
  // It runs the same provider verify as the worker; nothing is credited without it.
  async refreshCharge(user, chargeId) {
    const c = this.db.one('SELECT * FROM charges WHERE id = ? AND user_id = ?', chargeId, user.id);
    if (!c) throw new MoneyError('not_found', 'Not found', 404);
    // An order that looked unpaid is asked about again for a day, in case the customer paid after we stopped waiting.
    if (c.purpose === 'bill' && ['failed', 'expired'].includes(c.status) && now() - c.created_at < 24 * 3600_000) { this.reopenCharge(c.id); c.status = 'pending'; }
    if (c.status === 'pending' && c.provider_ref) {
      try { await this.settleCharge(c); } catch (e) { this.ctx.log('charge refresh failed', c.id, e.message); }
    }
    return this.presentCharge(this.db.one('SELECT * FROM charges WHERE id = ?', c.id));
  }
  presentCharge(c) { return { id: c.id, method: c.method, currency: c.currency, amount: c.amount, fee: c.fee, net: c.amount - c.fee, status: c.status, purpose: c.purpose || null, purpose_ref: c.purpose_ref || null, created_at: new Date(c.created_at).toISOString() }; }

  // Sandbox: someone abroad pays your local account details (ACH, SEPA, FPS, SWIFT...). Real life: provider webhook.
  simulateInbound(user, { currency, amount, sender_name = 'Global Sender Ltd', rail }) {
    const ccy = assertCurrency(currency); assertAmount(amount);
    this.core.assertCurrencyAllowed(user, ccy);
    this.core.assertCanReceive(user.id, amount, ccy);
    const r = rail || this.accountDetails(user, ccy).rail.split(' ')[0].toUpperCase();
    const t = this.ledger.post({
      type: 'INBOUND', userId: user.id, ref: id('inb'), meta: { sender_name, rail: r },
      entries: [
        { account: this.ledger.sys('settlement:' + r.replace(/[^A-Z]/g, ''), ccy), dir: 'D', amount, currency: ccy },
        { account: this.ledger.wallet(user.id, ccy), dir: 'C', amount, currency: ccy }
      ]
    });
    this.core.notify(user.id, 'inbound', 'Payment received', `${format(amount, ccy)} from ${sender_name}`, t.id);
    return { transaction_id: t.id, amount, currency: ccy, sender_name, rail: r };
  }

  // ---------- FX conversion between own wallets ----------
  convert(user, { quote_id }, pin) {
    this.core.checkPin(user, pin);
    return this.db.tx(() => {
      const q = this.fx.consume(quote_id, user.id);
      this.core.assertCurrencyAllowed(user, q.buy_ccy);
      this.ledger.wallet(user.id, q.buy_ccy);
      const t = this.ledger.post({
        type: 'FX_CONVERT', userId: user.id, ref: q.id, idempotencyKey: 'fx:' + q.id, meta: { rate: q.rate, mid: q.mid }, consent: { kind: 'pin' },
        entries: [
          { account: this.ledger.wallet(user.id, q.sell_ccy), dir: 'D', amount: q.sell_amount, currency: q.sell_ccy },
          { account: this.ledger.sys('fx', q.sell_ccy), dir: 'C', amount: q.sell_amount, currency: q.sell_ccy },
          { account: this.ledger.sys('fx', q.buy_ccy), dir: 'D', amount: q.buy_amount, currency: q.buy_ccy },
          { account: this.ledger.wallet(user.id, q.buy_ccy), dir: 'C', amount: q.buy_amount, currency: q.buy_ccy }
        ]
      });
      return { transaction_id: t.id, quote: FX.present(q) };
    });
  }

  // ---------- P2P to another Howfar user (instant, free, any currency) ----------
  resolveRecipient(to) {
    const s = String(to || '').trim();
    if (s.startsWith('@') || /^[a-z0-9_]{3,20}$/i.test(s) && !/^\d+$/.test(s)) return this.db.one('SELECT * FROM users WHERE handle = ?', s.replace(/^@/, '').toLowerCase());
    try { const { kind, value } = require('./core').normaliseIdentifier(s); return this.db.one(`SELECT * FROM users WHERE ${kind} = ?`, value); }
    catch { return null; }
  }
  lookup(to) {
    const u = this.resolveRecipient(to);
    if (!u) throw new MoneyError('recipient_not_found', 'No Howfar account found for that Howtag or phone', 404);
    return { handle: u.handle, name: u.name ? u.name.replace(/^(\S+)\s+(\S).*$/, '$1 $2.') : '@' + u.handle };
  }
  p2p(user, { to, amount, currency = 'NGN', note }, pin, idemKey) {
    const ccy = assertCurrency(currency); assertAmount(amount);
    this.core.checkPin(user, pin);
    const rcpt = this.resolveRecipient(to);
    if (!rcpt) throw new MoneyError('recipient_not_found', 'No Howfar account found for that Howtag or phone', 404);
    if (rcpt.id === user.id) throw new MoneyError('self_transfer', 'You cannot send money to yourself');
    this.core.assertCanSpend(user, amount, ccy);
    this.core.assertCanReceive(rcpt.id, amount, ccy);
    return this.db.tx(() => {
      const t = this.ledger.post({
        type: 'P2P', userId: user.id, idempotencyKey: idemKey ? `p2p:${user.id}:${idemKey}` : null, meta: { to: rcpt.id, note }, consent: { kind: 'pin' },
        entries: [
          { account: this.ledger.wallet(user.id, ccy), dir: 'D', amount, currency: ccy },
          { account: this.ledger.wallet(rcpt.id, ccy), dir: 'C', amount, currency: ccy }
        ]
      });
      const trId = t.replayed ? this.db.one('SELECT id FROM transfers WHERE txn_id = ?', t.id)?.id : id('tr');
      if (!t.replayed) {
        const timeline = JSON.stringify([{ status: 'settled', at: now(), note: 'Instant Howfar transfer' }]);
        this.db.run(`INSERT INTO transfers (id, user_id, kind, rail, status, source_ccy, dest_ccy, send_amount, receive_amount, fee, beneficiary, note, eta_seconds, txn_id, timeline, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, trId, user.id, 'p2p', 'HOWFAR', 'settled', ccy, ccy, amount, amount, 0,
          JSON.stringify({ name: rcpt.name || '@' + rcpt.handle, handle: rcpt.handle, user_id: rcpt.id, key: 'howfar:' + rcpt.id }), note || null, 0, t.id, timeline, now(), now());
        this.core.notify(rcpt.id, 'p2p_in', 'Money received', `${format(amount, ccy)} from ${user.name || '@' + user.handle}${note ? ' · ' + note : ''}`, trId);
      }
      return this.presentTransfer(this.db.one('SELECT * FROM transfers WHERE id = ?', trId));
    });
  }

  // ---------- Cross-border / local bank payouts ----------
  quoteTransfer(user, { source_currency = 'NGN', dest_currency, dest_country, amount, receive_amount }) {
    const src = assertCurrency(source_currency), dst = assertCurrency(dest_currency);
    const country = String(dest_country || CURRENCIES[dst].country).toUpperCase();
    const rails = eligibleRails({ destCurrency: dst, destCountry: country, sourceCurrency: src });
    if (!rails.length) throw new MoneyError('no_route', `No payout route to ${country} in ${dst} yet`, 422);
    const mid = (a, b) => (a === b ? 1 : this.fx.mid(a, b));
    const options = rails.map(rail => {
      let send, receive, quote = null;
      if (src === dst) {
        send = amount ?? receive_amount; assertAmount(send); receive = send;
      } else {
        quote = this.fx.quote({ userId: user.id, sell: src, buy: dst, sellAmount: amount ?? undefined, buyAmount: amount == null ? receive_amount : undefined });
        send = quote.sell_amount; receive = quote.buy_amount;
      }
      const fee = railFee(rail, send, src, mid);
      // The fee is locked with the rate, so what the customer approves is exactly what is debited.
      if (quote) this.db.run('UPDATE fx_quotes SET rail = ?, fee = ? WHERE id = ?', rail, fee, quote.id);
      const r = RAILS[rail];
      const midReceive = src === dst ? receive : convertMinor(send, src, dst, this.fx.mid(src, dst));
      return {
        rail, rail_name: r.name, eta_seconds: r.eta, required_fields: Object.keys(r.fields),
        send_amount: send, fee, total_debit: send + fee, receive_amount: receive, source_currency: src, dest_currency: dst,
        fx_quote_id: quote?.id || null, rate: quote?.rate || 1, mid_rate: quote?.mid_rate || 1, markup_bps: quote?.markup_bps || 0,
        // Total cost vs. sending at the mid-market rate with no fee: the honest comparison number.
        total_cost_pct: Number((((send + fee) - (src === dst ? receive : Math.round(receive / factor(dst) / this.fx.mid(src, dst) * factor(src)))) / (send + fee) * 100).toFixed(2)),
        expires_at: quote?.expires_at || null, mid_receive_amount: midReceive
      };
    });
    // Recommend the best mix of cost and speed: cost in USD plus $0.50 per hour of waiting.
    const usd = (minor) => minor / factor(src) * this.fx.mid(src, 'USD');
    const score = o => usd(o.fee) + usd(o.send_amount) * o.markup_bps / 10_000 + o.eta_seconds / 3600 * 0.5;
    const best = options.reduce((a, b) => (score(b) < score(a) ? b : a));
    for (const o of options) o.recommended = o === best;
    options.sort((a, b) => score(a) - score(b));
    return { dest_country: country, options };
  }

  async createTransfer(user, body, pin, idemKey) {
    const created = this.createTransferSync(user, body, pin, idemKey);
    if (created.status === 'queued') await this.dispatch(created.id);
    return this.presentTransfer(this.db.one('SELECT * FROM transfers WHERE id = ?', created.id));
  }
  createTransferSync(user, body, pin, idemKey) {
    const { rail, source_currency = 'NGN', dest_currency, amount, fx_quote_id, beneficiary = {}, note } = body;
    const src = assertCurrency(source_currency), dst = assertCurrency(dest_currency);
    const r = RAILS[rail];
    if (!r || r.internal) throw new MoneyError('unknown_rail', 'Pick a payout rail from the quote');
    const country = String(beneficiary.country || CURRENCIES[dst].country).toUpperCase();
    if (!eligibleRails({ destCurrency: dst, destCountry: country, sourceCurrency: src }).includes(rail)) throw new MoneyError('rail_not_eligible', `${r.name} cannot pay ${dst} to ${country}`);
    if (!this.provider.supports(rail)) throw new MoneyError('rail_not_live', `${r.name} is not enabled on the live payout provider yet`, 422);
    if (!beneficiary.name || String(beneficiary.name).trim().length < 2) throw new MoneyError('invalid_beneficiary', 'Beneficiary name is required');
    validateBeneficiary(rail, beneficiary);
    this.core.checkPin(user, pin);

    if (idemKey) {
      const prev = this.db.one('SELECT t.* FROM transfers t JOIN transactions x ON x.id = t.txn_id WHERE x.idempotency_key = ?', `payout:${user.id}:${idemKey}`);
      if (prev) return this.presentTransfer(prev);
    }

    return this.db.tx(() => {
      let send, receive, rate = 1, quoteId = null, lockedFee = null;
      if (src === dst) { send = assertAmount(amount); receive = send; }
      else {
        if (!fx_quote_id) throw new MoneyError('quote_required', 'Cross-currency transfers need an fx_quote_id from /v1/transfers/quote');
        const q = this.fx.consume(fx_quote_id, user.id);
        if (q.sell_ccy !== src || q.buy_ccy !== dst) throw new MoneyError('quote_mismatch', 'Quote currencies do not match this transfer');
        if (q.rail && q.rail !== rail) throw new MoneyError('quote_mismatch', 'This quote was for a different route');
        send = q.sell_amount; receive = q.buy_amount; rate = q.rate; quoteId = q.id; lockedFee = q.fee;
      }
      const international = country !== 'NG' || dst !== 'NGN';
      this.core.assertCanSpend(user, send, src, { international });
      const fee = lockedFee ?? railFee(rail, send, src, (a, b) => (a === b ? 1 : this.fx.mid(a, b)));
      const detailsKey = rail + ':' + Object.keys(r.fields).map(f => String(beneficiary[f]).replace(/\s/g, '')).join(':');
      const risk = this.ctx.risk.score({ userId: user.id, amountUsd: send / factor(src) * this.fx.mid(src, 'USD'), destCountry: country, beneficiaryName: beneficiary.name, beneficiaryKey: detailsKey, kind: 'payout' });
      if (risk.decision === 'block') {
        this.core.audit(user.id, 'transfer.blocked', rail, risk);
        // No money moves and nothing is held. The reason codes stay internal (no tipping-off), but the user gets a way to a person.
        throw new MoneyError('blocked_by_risk', 'We cannot send this transfer. No money left your wallet and the rest of your account works as normal. Tap Get help and a person will look at it.', 403, { help_topic: 'account_locked' });
      }
      const entries = [
        { account: this.ledger.wallet(user.id, src), dir: 'D', amount: send + fee, currency: src }
      ];
      if (fee) entries.push({ account: this.ledger.sys('fees', src), dir: 'C', amount: fee, currency: src });
      if (src === dst) entries.push({ account: this.ledger.sys('in_flight', dst), dir: 'C', amount: send, currency: src });
      else entries.push(
        { account: this.ledger.sys('fx', src), dir: 'C', amount: send, currency: src },
        { account: this.ledger.sys('fx', dst), dir: 'D', amount: receive, currency: dst },
        { account: this.ledger.sys('in_flight', dst), dir: 'C', amount: receive, currency: dst }
      );
      const t = this.ledger.post({ type: 'PAYOUT', userId: user.id, idempotencyKey: idemKey ? `payout:${user.id}:${idemKey}` : null, status: 'PENDING', entries, meta: { rail, country }, consent: { kind: 'pin' } });
      const trId = id('tr');
      const review = risk.decision === 'review';
      const timeline = [{ status: 'initiated', at: now(), note: `Debited ${format(send + fee, src)}` }];
      const providerRef = null, providerState = null, settleAt = review ? null : now();
      if (review) timeline.push({ status: 'in_review', at: now(), note: 'Held for a check. Only this amount is held; the rest of your money works as normal' });
      const ben = { ...beneficiary, key: detailsKey };
      this.db.run(`INSERT INTO transfers (id, user_id, kind, rail, status, source_ccy, dest_ccy, send_amount, receive_amount, fee, fx_rate, fx_quote_id, beneficiary, note, eta_seconds, settle_at, txn_id, provider_ref, provider_state, risk_score, risk_reasons, timeline, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, trId, user.id, international ? 'international' : 'bank', rail, review ? 'in_review' : 'queued', src, dst, send, receive, fee, rate, quoteId,
        JSON.stringify(ben), note || null, r.eta, settleAt, t.id, providerRef, providerState, risk.score, JSON.stringify(risk.reasons), JSON.stringify(timeline), now(), now());
      if (review) this.ctx.holds?.openForTransfer({ id: trId, user_id: user.id, amount: send + fee, currency: src }, risk.reasons);
      this.saveBeneficiary(user, rail, dst, ben);
      return this.presentTransfer(this.db.one('SELECT * FROM transfers WHERE id = ?', trId));
    });
  }

  saveBeneficiary(user, rail, ccy, ben) {
    if (this.db.one("SELECT 1 FROM beneficiaries WHERE user_id = ? AND json_extract(details, '$.key') = ?", user.id, ben.key)) return;
    this.db.run('INSERT INTO beneficiaries (id, user_id, name, country, currency, rail_hint, details, created_at) VALUES (?,?,?,?,?,?,?,?)', id('ben'), user.id, ben.name, ben.country || CURRENCIES[ccy].country, ccy, rail, JSON.stringify(ben), now());
  }
  beneficiaries(user) {
    return this.db.all('SELECT * FROM beneficiaries WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', user.id).map(b => ({ id: b.id, name: b.name, country: b.country, currency: b.currency, rail: b.rail_hint, details: JSON.parse(b.details) }));
  }

  // Worker: settle or fail due transfers. Failure reverses everything, fee included, at the original rate.
  // Send a queued payout to the provider. The ledger already holds the money in in_flight.
  async dispatch(trId) {
    const tr = this.db.one("SELECT * FROM transfers WHERE id = ? AND status = 'queued'", trId);
    if (!tr) return;
    this.db.run("UPDATE transfers SET status = 'dispatching' WHERE id = ? AND status = 'queued'", trId);   // claim it
    const state = JSON.parse(tr.provider_state || '{}');
    try {
      const p = await this.provider.payout({ ref: tr.id, rail: tr.rail, amount: tr.receive_amount, currency: tr.dest_ccy, sourceCurrency: tr.source_ccy, details: JSON.parse(tr.beneficiary) });
      const timeline = JSON.parse(tr.timeline || '[]');
      timeline.push({ status: 'processing', at: now(), note: `Sent on ${RAILS[tr.rail].name}` });
      this.db.run("UPDATE transfers SET status = 'processing', provider_ref = ?, provider_state = ?, settle_at = ?, timeline = ?, updated_at = ? WHERE id = ?",
        p.provider_ref, JSON.stringify({ ...(p.state || {}), dispatched_at: now() }), now() + this.provider.delayFor(RAILS[tr.rail].eta), JSON.stringify(timeline), now(), tr.id);
    } catch (e) {
      const attempts = (state.attempts || 0) + 1;
      if (e.retryable && attempts < 6) {
        // Unknown outcome or provider down: retry later with the SAME reference, which the provider de-duplicates.
        this.db.run("UPDATE transfers SET status = 'queued', provider_state = ?, settle_at = ? WHERE id = ?", JSON.stringify({ ...state, attempts, last_error: e.message }), now() + 15_000 * 2 ** attempts, tr.id);
      } else {
        this.ctx.log('payout rejected', tr.id, e.message);
        this.db.tx(() => this.reverseTransfer({ ...tr, status: 'dispatching' }, 'The payout provider rejected this transfer'));
      }
    }
  }
  nudgeTransfer(ref) { this.db.run("UPDATE transfers SET settle_at = ? WHERE (id = ? OR provider_ref = ?) AND status = 'processing'", now(), ref, ref); }

  async processTransfer(tr) {
    const p = JSON.parse(tr.provider_state || '{}');
    const v = await this.provider.verifyPayout(tr, p);
    if (v.status === 'processing') { this.noteDelay(tr, p); this.db.run('UPDATE transfers SET settle_at = ? WHERE id = ?', now() + this.provider.pollAfterMs(), tr.id); return; }
    const fresh = this.db.one('SELECT status FROM transfers WHERE id = ?', tr.id);
    if (fresh.status !== 'processing') return;
    const timeline = JSON.parse(tr.timeline || '[]');
    this.db.tx(() => {
      if (v.status === 'settled') {
        this.ledger.post({ type: 'PAYOUT_SETTLE', userId: tr.user_id, ref: tr.id, idempotencyKey: 'settle:' + tr.id, entries: [
          { account: this.ledger.sys('in_flight', tr.dest_ccy), dir: 'D', amount: tr.receive_amount, currency: tr.dest_ccy },
          { account: this.ledger.sys('settlement:' + tr.rail, tr.dest_ccy), dir: 'C', amount: tr.receive_amount, currency: tr.dest_ccy }
        ] });
        const sessionId = v.session_id || null;
        timeline.push({ status: 'settled', at: now(), note: `Credited to ${JSON.parse(tr.beneficiary).name}` + (sessionId ? `. Session ID ${sessionId}` : '') });
        this.db.run("UPDATE transfers SET status = 'settled', provider_state = ?, timeline = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...p, session_id: sessionId }), JSON.stringify(timeline), now(), tr.id);
        this.db.run("UPDATE transactions SET status = 'SETTLED' WHERE id = ?", tr.txn_id);
        this.core.notify(tr.user_id, 'transfer', 'Transfer delivered', `${format(tr.receive_amount, tr.dest_ccy)} reached ${JSON.parse(tr.beneficiary).name}`, tr.id);
      } else {
        this.reverseTransfer(tr, v.reason || 'Payout failed at the receiving bank', timeline);
      }
    });
  }
  // complaints.md #2: never leave a debited transfer on a silent "pending". We do NOT auto-reverse an unconfirmed
  // payout (the bank may have paid it, and reversing would pay twice). Instead the user is told, once, that the bank
  // is late and by when Howfar will confirm delivery or return the money; past that time ops must requery it.
  delayWindows() {
    const c = this.ctx.config || {};
    return { delayAfter: c.transferDelayAfterMs ?? 15 * 60_000, resolveWithin: c.transferResolveWithinMs ?? 24 * 3600_000 };
  }
  noteDelay(tr, p) {
    const since = p.dispatched_at || tr.updated_at || tr.created_at;
    const { delayAfter, resolveWithin } = this.delayWindows();
    const t = now();
    const timeline = JSON.parse(tr.timeline || '[]');
    let changed = false;
    if (!p.delayed_at && t - since >= delayAfter) {
      p.delayed_at = t; p.resolve_by = since + resolveWithin;
      timeline.push({ status: 'delayed', at: t, note: `The receiving bank has not confirmed yet. Your money is safe. We will confirm delivery or return ${format(tr.send_amount + tr.fee, tr.source_ccy)} by ${lagosTime(p.resolve_by)}` });
      this.core.notify(tr.user_id, 'transfer_delayed', 'Transfer taking longer', `The receiving bank has not confirmed your ${format(tr.receive_amount, tr.dest_ccy)} transfer yet. We will confirm delivery or return your money.`, tr.id);
      changed = true;
    }
    if (p.delayed_at && !p.escalated_at && t >= (p.resolve_by || since + resolveWithin)) {
      p.escalated_at = t;
      timeline.push({ status: 'escalated', at: t, note: 'Our team is now chasing the receiving bank directly. You will hear from us within 1 working day.' });
      this.ctx.log('transfer stuck past resolve_by', tr.id);
      changed = true;
    }
    if (changed) this.db.run('UPDATE transfers SET provider_state = ?, timeline = ?, updated_at = ? WHERE id = ?', JSON.stringify(p), JSON.stringify(timeline), t, tr.id);
  }
  stuckTransfers() {
    return this.db.all("SELECT * FROM transfers WHERE status = 'processing' AND json_extract(provider_state, '$.delayed_at') IS NOT NULL ORDER BY created_at")
      .map(t => ({ ...this.presentTransfer(t), delayed_at: new Date(JSON.parse(t.provider_state).delayed_at).toISOString(), escalated: !!JSON.parse(t.provider_state).escalated_at }));
  }
  reverseTransfer(tr, reason, timeline = JSON.parse(tr.timeline || '[]')) {
    const entries = [
      { account: this.ledger.sys('in_flight', tr.dest_ccy), dir: 'D', amount: tr.receive_amount, currency: tr.dest_ccy },
      { account: this.ledger.wallet(tr.user_id, tr.source_ccy), dir: 'C', amount: tr.send_amount + tr.fee, currency: tr.source_ccy }
    ];
    if (tr.fee) entries.push({ account: this.ledger.sys('fees', tr.source_ccy), dir: 'D', amount: tr.fee, currency: tr.source_ccy });
    if (tr.source_ccy === tr.dest_ccy) { /* in_flight debit already balances the principal */ }
    else entries.push(
      { account: this.ledger.sys('fx', tr.dest_ccy), dir: 'C', amount: tr.receive_amount, currency: tr.dest_ccy },
      { account: this.ledger.sys('fx', tr.source_ccy), dir: 'D', amount: tr.send_amount, currency: tr.source_ccy }
    );
    this.ledger.post({ type: 'PAYOUT_REVERSAL', userId: tr.user_id, ref: tr.id, idempotencyKey: 'reverse:' + tr.id, entries, meta: { reason } });
    timeline.push({ status: 'reversed', at: now(), note: `${reason}. ${format(tr.send_amount + tr.fee, tr.source_ccy)} returned to your wallet` });
    this.db.run("UPDATE transfers SET status = 'reversed', failure_reason = ?, timeline = ?, updated_at = ? WHERE id = ?", reason, JSON.stringify(timeline), now(), tr.id);
    this.db.run("UPDATE transactions SET status = 'REVERSED' WHERE id = ?", tr.txn_id);
    this.core.notify(tr.user_id, 'transfer_failed', 'Transfer returned', `${reason}. Your money is back in your wallet.`, tr.id);
  }
  // Ops decision on a transfer held for review.
  async reviewDecision(trId, decision, actor = 'ops') {
    const tr = this.db.one("SELECT * FROM transfers WHERE id = ? AND status = 'in_review'", trId);
    if (!tr) throw new MoneyError('not_found', 'No transfer in review with that id', 404);
    const timeline = JSON.parse(tr.timeline);
    this.core.audit(actor, 'transfer.review.' + decision, trId, {});
    this.ctx.holds?.close('transfer', trId, decision === 'approve' ? 'released' : 'declined', actor);
    if (decision === 'approve') {
      timeline.push({ status: 'approved', at: now(), note: String(actor).startsWith('self:') ? 'You confirmed it was you. Released' : 'Checked by a person and released' });
      this.db.run("UPDATE transfers SET status = 'queued', settle_at = ?, timeline = ?, updated_at = ? WHERE id = ?", now(), JSON.stringify(timeline), now(), trId);
      await this.dispatch(trId);
    } else {
      this.db.tx(() => this.reverseTransfer(tr, 'Declined after compliance review', timeline));
    }
    return this.presentTransfer(this.db.one('SELECT * FROM transfers WHERE id = ?', trId));
  }

  transfer(user, trId) {
    const tr = this.db.one('SELECT * FROM transfers WHERE id = ? AND user_id = ?', trId, user.id);
    if (!tr) throw new MoneyError('not_found', 'Transfer not found', 404);
    return this.presentTransfer(tr);
  }
  // One plain sentence for the user about where their money is, and when the answer is due.
  statusMessage(t, st) {
    const total = format(t.send_amount + t.fee, t.source_ccy), name = JSON.parse(t.beneficiary || '{}').name || 'the recipient';
    switch (t.status) {
      case 'settled': return st.session_id ? `Delivered to ${name}. Give them session ID ${st.session_id} if their bank asks.` : `Delivered to ${name}.`;
      case 'reversed': return `Not delivered. ${total} is back in your wallet.`;
      case 'in_review': { const h = this.ctx.holds?.forRef('transfer', t.id); return h ? this.ctx.holds.view(h).message : 'Held for a check. Your money has not left Howfar.'; }
      case 'processing': return st.escalated_at ? 'Our team is chasing the receiving bank. Your money is safe and you will hear from us within 1 working day.'
        : st.delayed_at ? `The receiving bank is slow to confirm. We will confirm delivery or return ${total} by ${lagosTime(st.resolve_by)}.`
        : `On its way to ${name}.`;
      default: return `On its way to ${name}.`;
    }
  }
  holdFor(t) {
    const h = this.ctx.holds?.forRef('transfer', t.id);
    return h ? this.ctx.holds.view(h) : null;
  }
  presentTransfer(t) {
    const ben = JSON.parse(t.beneficiary || '{}'); delete ben.key;
    const st = JSON.parse(t.provider_state || '{}');
    return {
      id: t.id, kind: t.kind, rail: t.rail, rail_name: RAILS[t.rail]?.name, status: t.status, source_currency: t.source_ccy, dest_currency: t.dest_ccy,
      send_amount: t.send_amount, fee: t.fee, total_debit: t.send_amount + t.fee, receive_amount: t.receive_amount, fx_rate: t.fx_rate, beneficiary: ben, note: t.note,
      eta_seconds: t.eta_seconds, failure_reason: t.failure_reason, timeline: JSON.parse(t.timeline || '[]').map(x => ({ ...x, at: new Date(x.at).toISOString() })),
      tracking_ref: t.provider_ref, session_id: st.session_id || null, status_message: this.statusMessage(t, st),
      resolve_by: st.resolve_by ? new Date(st.resolve_by).toISOString() : null, hold: this.holdFor(t), created_at: new Date(t.created_at).toISOString()
    };
  }

  // ---------- Activity feed (from the ledger itself, so it can never disagree with balances) ----------
  activity(user, { limit = 30, currency } = {}) {
    const rows = this.db.all(`SELECT t.id, t.type, t.status, t.ref, t.meta, t.consent, t.created_at, e.direction, e.amount, e.currency
      FROM entries e JOIN accounts a ON a.id = e.account_id JOIN transactions t ON t.id = e.txn_id
      WHERE a.owner_id = ? AND a.id LIKE 'wallet:%' ${currency ? 'AND e.currency = ?' : ''} ORDER BY e.id DESC LIMIT ?`, ...[user.id, ...(currency ? [currency] : []), Math.min(100, limit)]);
    return rows.map(r => {
      const meta = r.meta ? JSON.parse(r.meta) : {};
      const tr = this.db.one('SELECT id, beneficiary, rail, status FROM transfers WHERE txn_id = ? OR id = ?', r.id, r.ref || '');
      let title = { FUND: 'Money added', INBOUND: 'Received from ' + (meta.sender_name || 'abroad'), FX_CONVERT: 'Currency exchange', PAYOUT: 'Transfer', PAYOUT_REVERSAL: 'Transfer returned', P2P: 'Howfar transfer', CHECKOUT: 'Payment', CHECKOUT_REFUND: 'Refund', AUTH_HOLD: 'Payment hold', AUTH_RELEASE: 'Hold released', CARD_SPEND: 'Card payment', VAULT_IN: 'Moved to vault', VAULT_OUT: 'From vault', MERCHANT_WITHDRAW: 'Business payout', SEED: 'Welcome bonus', AGENT_CASH_IN: 'Cash deposit at agent', AGENT_CASH_OUT_HOLD: 'Cash withdrawal at agent', AGENT_CASH_OUT_VOID: 'Cash withdrawal canceled', AGENT_CASH_OUT: 'Agent cash-out', LOAN_DISBURSE: 'Loan disbursed', LOAN_REPAY: 'Loan repayment', AJO_CONTRIB: 'Ajo contribution', AJO_PAYOUT: 'Ajo payout', BILL: 'Bill payment', BILL_REVERSAL: 'Bill refund', AUTO_COLLECT: 'Auto-collection', INBOUND_REVIEW: 'Transfer held for review' }[r.type] || r.type;
      if (tr && (r.type === 'PAYOUT' || r.type === 'P2P')) title = (r.direction === 'C' ? 'From ' : 'To ') + (r.direction === 'C' && r.type === 'P2P' ? (this.db.one('SELECT name, handle FROM users WHERE id = ?', this.db.one('SELECT user_id FROM transfers WHERE id = ?', tr.id).user_id)?.name || 'Howfar user') : JSON.parse(tr.beneficiary).name);
      if (meta.merchant_name) title = meta.merchant_name;
      if (meta.description && (r.type === 'CARD_SPEND' || r.type === 'BILL')) title = meta.description;
      if (meta.circle) title = (r.type === 'AJO_PAYOUT' ? 'Ajo payout · ' : 'Ajo · ') + meta.circle;
      if (meta.agent) title = (r.direction === 'C' && r.type === 'AGENT_CASH_IN' ? 'Cash deposit · ' : r.type === 'AGENT_CASH_IN' ? 'Agent cash-in · ' : 'Agent cash-out · ') + meta.agent;
      return { transaction_id: r.id, type: r.type, title, status: tr?.status || r.status.toLowerCase(), direction: r.direction === 'C' ? 'in' : 'out', amount: r.amount, currency: r.currency, transfer_id: tr?.id || null, rail: tr?.rail || meta.rail || null, created_at: new Date(r.created_at).toISOString(),
        ...this.explain(r, meta) };
    });
  }
  // complaints.md #5: every naira out has a plain reason, the fee that was shown before confirming, and how the customer agreed.
  explain(r, meta) {
    const fee = r.direction === 'D' ? this.db.one("SELECT COALESCE(SUM(amount), 0) f FROM entries WHERE txn_id = ? AND direction = 'C' AND account_id LIKE 'fees:%'", r.id).f : 0;
    const consent = r.consent ? JSON.parse(r.consent) : null;
    const day = ms => new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric' });
    const REASON = { P2P: 'Money you sent to another Howfar user.', PAYOUT: 'Money you sent to a bank account.', FX_CONVERT: 'Currency you exchanged at the rate you were shown.',
      CHECKOUT: 'A payment you made to a business.', AUTH_HOLD: 'Money set aside for a business payment you approved. Any part they do not take comes back.',
      CARD_SPEND: 'A payment with your Howfar card.', VAULT_IN: 'Money you moved into your vault. It is still yours.', BILL: 'A bill or airtime you paid.',
      AGENT_CASH_OUT_HOLD: 'Cash you asked to withdraw at an agent. It comes back if the code is not used.', AGENT_CASH_IN: 'Your agent float paid a customer’s cash deposit.',
      LOAN_REPAY: 'A repayment on your loan.', AJO_CONTRIB: 'Your contribution to an Ajo circle.' };
    let agreed = null;
    if (r.direction === 'D') {
      if (!consent) agreed = 'Recorded before we started showing how each payment was agreed. Tap Question this if you do not recognise it.';
      else if (consent.kind === 'pin') agreed = 'You approved this with your PIN.';
      else if (consent.kind === 'card') agreed = `You paid with your Howfar card${meta.card ? ' ending ' + meta.card : ''}.`;
      else if (consent.kind === 'user') agreed = 'You moved this yourself in the app.';
      else if (consent.kind === 'hold') agreed = 'Taken from an amount you already approved with your PIN.';
      else if (consent.kind === 'mandate') agreed = String(consent.ref).startsWith('loan:') ? `Automatic loan repayment. You agreed to it when you took the loan${consent.since ? ' on ' + day(consent.since) : ''}.`
        : `Automatic Ajo contribution. You turned auto-debit on${consent.since ? ' on ' + day(consent.since) : ''}. You can turn it off in the circle.`;
    }
    return { reason: r.direction === 'D' ? (REASON[r.type] || 'Money out of your wallet.') : null, fee, fee_note: fee ? 'This fee was shown to you before you confirmed.' : null, how_agreed: agreed, automatic: consent?.kind === 'mandate' };
  }
  // One activity line by transaction id, for "Question this" and the staff screen.
  activityItem(userId, txnId) {
    const r = this.db.one(`SELECT t.id, t.type, t.status, t.ref, t.meta, t.consent, t.created_at, e.direction, e.amount, e.currency FROM entries e JOIN accounts a ON a.id = e.account_id JOIN transactions t ON t.id = e.txn_id
      WHERE a.owner_id = ? AND a.id LIKE 'wallet:%' AND t.id = ? ORDER BY e.direction LIMIT 1`, userId, txnId);
    if (!r) return null;
    const meta = r.meta ? JSON.parse(r.meta) : {};
    return { transaction_id: r.id, type: r.type, status: r.status.toLowerCase(), direction: r.direction === 'C' ? 'in' : 'out', amount: r.amount, currency: r.currency, created_at: new Date(r.created_at).toISOString(), ...this.explain(r, meta) };
  }

  // ---------- Vaults (savings) ----------
  createVault(user, { name, currency = 'NGN', target }) {
    const ccy = assertCurrency(currency); this.core.assertCurrencyAllowed(user, ccy);
    if (!name || String(name).length > 40) throw new MoneyError('invalid_name', 'Give the vault a short name');
    const vid = id('vlt');
    const apy = ccy === 'NGN' ? 1400 : ccy === 'USD' ? 450 : 300;
    this.db.run('INSERT INTO vaults (id, user_id, name, currency, target, apy_bps, created_at) VALUES (?,?,?,?,?,?,?)', vid, user.id, String(name), ccy, target || null, apy, now());
    this.ledger.ensureAccount('vault:' + vid, 'LIABILITY', ccy, { owner: user.id, name });
    return this.vaults(user).find(v => v.id === vid);
  }
  vaults(user) {
    return this.db.all('SELECT * FROM vaults WHERE user_id = ? ORDER BY created_at', user.id).map(v => ({ id: v.id, name: v.name, currency: v.currency, target: v.target, apy_bps: v.apy_bps, balance: this.ledger.balance('vault:' + v.id) }));
  }
  moveVault(user, vaultId, { amount, direction }, pin) {
    const v = this.db.one('SELECT * FROM vaults WHERE id = ? AND user_id = ?', vaultId, user.id);
    if (!v) throw new MoneyError('not_found', 'Vault not found', 404);
    assertAmount(amount);
    if (direction === 'out') this.core.checkPin(user, pin);
    const w = this.ledger.wallet(user.id, v.currency), va = 'vault:' + v.id;
    this.ledger.post({ type: direction === 'out' ? 'VAULT_OUT' : 'VAULT_IN', userId: user.id, ref: v.id, consent: { kind: 'user' }, entries: [
      { account: direction === 'out' ? va : w, dir: 'D', amount, currency: v.currency },
      { account: direction === 'out' ? w : va, dir: 'C', amount, currency: v.currency }
    ] });
    return this.vaults(user).find(x => x.id === v.id);
  }

  // ---------- Virtual cards (sandbox issuing). The full PAN is never stored. ----------
  createCard(user, { currency = 'USD', monthly_limit }) {
    const ccy = assertCurrency(currency);
    if (!this.ctx.config.sandbox) throw new MoneyError('feature_disabled', 'Virtual cards are not available yet', 403);     // no card issuer is connected
    this.core.assertCurrencyAllowed(user, ccy);
    this.ledger.wallet(user.id, ccy);
    const cid = id('card');
    const last4 = String(crypto.randomInt(1000, 9999));
    const d = new Date(); const exp = String(d.getMonth() + 1).padStart(2, '0') + '/' + String((d.getFullYear() + 3) % 100);
    this.db.run('INSERT INTO cards (id, user_id, currency, brand, last4, exp, status, monthly_limit, created_at) VALUES (?,?,?,?,?,?,?,?,?)', cid, user.id, ccy, 'visa', last4, exp, 'active', monthly_limit || null, now());
    return this.cards(user).find(c => c.id === cid);
  }
  cards(user) { return this.db.all('SELECT * FROM cards WHERE user_id = ? ORDER BY created_at', user.id).map(c => ({ id: c.id, currency: c.currency, brand: c.brand, last4: c.last4, exp: c.exp, status: c.status, monthly_limit: c.monthly_limit })); }
  setCardStatus(user, cardId, status) {
    if (!['active', 'frozen'].includes(status)) throw new MoneyError('invalid_status', 'status must be active or frozen');
    const r = this.db.run('UPDATE cards SET status = ? WHERE id = ? AND user_id = ?', status, cardId, user.id);
    if (!r.changes) throw new MoneyError('not_found', 'Card not found', 404);
    return this.cards(user).find(c => c.id === cardId);
  }
  // Sandbox: an online merchant charges the card (an authorisation from the card network).
  simulateCardSpend(user, cardId, { amount, merchant = 'Online store', currency }) {
    const c = this.db.one('SELECT * FROM cards WHERE id = ? AND user_id = ?', cardId, user.id);
    if (!c) throw new MoneyError('not_found', 'Card not found', 404);
    if (c.status !== 'active') throw new MoneyError('card_frozen', 'Card is frozen, the payment was declined', 402);
    assertAmount(amount);
    const ccy = currency ? assertCurrency(currency) : c.currency;
    let debit = amount;
    const entries = [];
    if (ccy !== c.currency) { // cross-border card spend: convert at our transparent rate, not a 3% card FX fee
      const { rate } = this.fx.rate(c.currency, ccy);
      debit = Math.ceil(amount / factor(ccy) / rate * factor(c.currency) - 1e-9);
      entries.push({ account: this.ledger.sys('fx', c.currency), dir: 'C', amount: debit, currency: c.currency }, { account: this.ledger.sys('fx', ccy), dir: 'D', amount, currency: ccy }, { account: this.ledger.sys('settlement:CARD_NETWORK', ccy), dir: 'C', amount, currency: ccy });
    } else entries.push({ account: this.ledger.sys('settlement:CARD_NETWORK', ccy), dir: 'C', amount, currency: ccy });
    entries.push({ account: this.ledger.wallet(user.id, c.currency), dir: 'D', amount: debit, currency: c.currency });
    this.core.assertCanSpend(user, debit, c.currency);
    const t = this.ledger.post({ type: 'CARD_SPEND', userId: user.id, ref: c.id, entries, meta: { description: merchant, card: c.last4 }, consent: { kind: 'card', ref: c.id } });
    this.core.notify(user.id, 'card', 'Card payment', `${format(amount, ccy)} at ${merchant}`, t.id);
    return { transaction_id: t.id, debited: debit, debit_currency: c.currency, amount, currency: ccy, merchant };
  }

  // ---------- Background worker ----------
  async tick() {
    if (this._ticking) return; this._ticking = true;
    try {
      for (const c of this.db.all("SELECT * FROM charges WHERE status = 'pending' AND settle_at IS NOT NULL AND settle_at <= ? LIMIT 50", now())) {
        try { await this.settleCharge(c); }
        catch (e) { this.ctx.log('charge verify failed', c.id, e.message); this.db.run('UPDATE charges SET settle_at = ? WHERE id = ?', now() + 30_000, c.id); }
      }
      for (const tr of this.db.all("SELECT id FROM transfers WHERE status = 'queued' AND settle_at <= ? LIMIT 50", now())) await this.dispatch(tr.id);
      for (const tr of this.db.all("SELECT * FROM transfers WHERE status = 'processing' AND settle_at <= ? LIMIT 50", now())) {
        try { await this.processTransfer(tr); }
        catch (e) { this.ctx.log('transfer verify failed', tr.id, e.message); this.db.run('UPDATE transfers SET settle_at = ? WHERE id = ?', now() + 30_000, tr.id); }
      }
      if (this.ctx.orders) await this.ctx.orders.tick();
      if (this.products) await this.products.tick();
      if (this.gateway) await this.gateway.tick();
      if (this.ctx.support) this.ctx.support.tick();
      if (this.ctx.holds) this.ctx.holds.tick();
    } finally { this._ticking = false; }
  }
}
module.exports = { Payments, FUND_METHODS, ibanCheck };

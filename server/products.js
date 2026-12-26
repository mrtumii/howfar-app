'use strict';
// Agent cash in/out, loans, Ajo rotating savings and bill payments. All money moves through the ledger.
const crypto = require('node:crypto');
const { id, now } = require('./db');
const { MoneyError, assertAmount, format } = require('./money');

const DAY = 86400_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';     // no 0/O/1/I: codes are read aloud at the counter
const AGENT_LEVELS = { STARTER: 50_000_00, STANDARD: 250_000_00, SUPER: 2_000_000_00 };
const CASH_IN_FEE_BPS = 50;       // 0.5%, capped
const CASH_OUT_FEE_BPS = 100;     // 1.0%, capped
const FEE_CAP = 500_00;
const AGENT_SHARE = 0.6;          // agents keep 60% of the fee as commission
// Terms start at 90 days and the true APR stays under 36%: Google Play bans personal loans repayable in 60 days or less,
// and FCCPC's digital lending rules expect total cost to be shown before acceptance (we show APR on every offer).
// APR here is the effective annual rate of the actual instalment cash flows (IRR), not flat rate x 365/term,
// which understates the cost of an instalment loan by about half. v2.1 used the simple formula; rates were cut in v2.2.
const LOAN_PRODUCTS = {
  90: { flat_bps: 475, installments: 3 },
  120: { flat_bps: 600, installments: 4 },
  180: { flat_bps: 850, installments: 6 }
};
function trueApr(flatBps, days, n) {
  const pay = (1 + flatBps / 10_000) / n, t = Array.from({ length: n }, (_, i) => days / n * (i + 1) / 365);
  let lo = 0, hi = 10;
  for (let k = 0; k < 100; k++) { const r = (lo + hi) / 2; const pv = t.reduce((s, ti) => s + pay / (1 + r) ** ti, 0); if (pv > 1) lo = r; else hi = r; }
  return Math.round(lo * 1000) / 10;
}
const LOAN_TIER_CAP = { 1: 20_000_00, 2: 150_000_00, 3: 1_000_000_00 };
const AJO_PERIOD = { daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sha256 = sha;

function haversineKm(a, b, c, d) {
  const r = (x) => x * Math.PI / 180;
  const dLat = r(c - a), dLng = r(d - b);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
function code6() { let s = ''; for (let i = 0; i < 6; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]; return s.slice(0, 3) + '-' + s.slice(3); }

class Products {
  constructor(ctx) {
    this.ctx = ctx; this.db = ctx.db; this.ledger = ctx.ledger; this.core = ctx.core;
    this.codeFailures = new Map(); this.catalogCache = new Map();
  }
  user(uid) { return this.db.one('SELECT * FROM users WHERE id = ?', uid); }
  get collections() { return this.ctx.collections; }
  // Features can be switched off server-side without a store release (and are off in production without a licence reference).
  feature(name) { if (!this.ctx.config.features[name]) throw new MoneyError('feature_disabled', `${{ agents: 'Cash agents', loans: 'Loans', ajo: 'Ajo', bills: 'Bill payments' }[name]} are not available yet`, 403); }
  fee(amount, bps) { return Math.min(FEE_CAP, Math.ceil(amount * bps / 10_000)); }

  // ======================= AGENTS =======================
  async registerAgent(user, { business_name, address, lat, lng, rc_number }) {
    this.feature('agents');
    if (user.tier < 3 && !this.ctx.config.sandbox) throw new MoneyError('tier_required', 'Agents must complete Tier 3 verification', 403);
    // CBN agent banking due diligence: registered business (CAC) where available, shop location, then manual approval in production.
    let registered = null;
    if (rc_number) {
      try { registered = await this.ctx.providers.identity.businessLookup({ rc_number: String(rc_number).replace(/\D/g, '') }); }
      catch (e) { throw new MoneyError('identity_unavailable', 'Business registry check is unavailable. Try again shortly.', 503); }
      if (!registered.found) throw new MoneyError('cac_not_found', 'We could not find that CAC registration number');
    } else if (!this.ctx.config.sandbox) throw new MoneyError('cac_required', 'Enter your CAC business registration number');
    return this.createAgent(user, { business_name, address, lat, lng, rc_number, registered });
  }
  createAgent(user, { business_name, address, lat, lng, rc_number, registered }) {
    if (!user.pin_hash) throw new MoneyError('pin_not_set', 'Set a PIN first', 403);
    if (!business_name || String(business_name).trim().length < 2) throw new MoneyError('invalid_name', 'Enter the shop or business name');
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) throw new MoneyError('invalid_location', 'Share the shop location');
    if (this.db.one('SELECT 1 FROM agents WHERE user_id = ?', user.id)) throw new MoneyError('agent_exists', 'You are already an agent', 409);
    const aid = id('agt');
    const status = this.ctx.config.sandbox ? 'active' : 'pending_review';
    this.db.run('INSERT INTO agents (id, user_id, business_name, address, lat, lng, status, rc_number, registered_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', aid, user.id, String(business_name).trim(), address || null, Number(lat), Number(lng), status,
      rc_number ? String(rc_number) : null, registered?.name || null, now());
    this.core.audit(user.id, 'agent.register', aid, { status, registered: registered?.name || null });
    return this.agentView(this.db.one('SELECT * FROM agents WHERE id = ?', aid));
  }
  agentForUser(user) {
    const a = this.db.one("SELECT * FROM agents WHERE user_id = ? AND status = 'active'", user.id);
    if (!a) {
      if (this.db.one("SELECT 1 FROM agents WHERE user_id = ? AND status = 'pending_review'", user.id)) throw new MoneyError('agent_pending', 'Your agent application is being reviewed. We will notify you.', 403);
      throw new MoneyError('not_agent', 'Register as a Howfar agent first', 404);
    }
    return a;
  }
  agentView(a) {
    const float = this.ledger.balance(`wallet:${a.user_id}:NGN`);
    return { id: a.id, business_name: a.business_name, address: a.address, lat: a.lat, lng: a.lng, level: a.level, status: a.status, registered_name: a.registered_name || null, single_limit: AGENT_LEVELS[a.level], float };
  }
  agentDashboard(user) {
    const a = this.agentForUser(user);
    const today = this.db.one("SELECT COUNT(*) n, COALESCE(SUM(commission),0) c, COALESCE(SUM(amount),0) v FROM agent_codes WHERE agent_id = ? AND status = 'completed' AND updated_at > ?", a.id, now() - DAY);
    const pending = this.db.all("SELECT id, kind, amount, expires_at FROM agent_codes WHERE agent_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC", a.id, now());
    const va = this.db.one("SELECT * FROM virtual_accounts WHERE user_id = ? AND status = 'active'", user.id);
    return { agent: this.agentView(a), float_account: va ? this.collections.vaView(va) : null, today: { count: today.n, volume: today.v, commission: today.c }, pending: pending.map(p => ({ ...p, expires_at: new Date(p.expires_at).toISOString() })) };
  }
  nearby({ lat, lng, radius_km = 10, amount = 0, kind = 'cash_in' }) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) throw new MoneyError('invalid_location', 'lat and lng are required');
    return this.db.all("SELECT * FROM agents WHERE status = 'active'").map(a => ({ ...this.agentView(a), distance_km: Math.round(haversineKm(+lat, +lng, a.lat, a.lng) * 10) / 10 }))
      .filter(a => a.distance_km <= Number(radius_km))
      // Cash-in needs live float (the agent's e-money funds the credit). Hide exact float from customers.
      .map(a => ({ id: a.id, business_name: a.business_name, address: a.address, distance_km: a.distance_km, level: a.level, available: kind === 'cash_in' ? a.float >= Number(amount || 0) && Number(amount || 0) <= a.single_limit : Number(amount || 0) <= a.single_limit }))
      .sort((a, b) => (b.available - a.available) || a.distance_km - b.distance_km).slice(0, 20);
  }
  approveAgent(agentId, decision) {
    const a = this.db.one("SELECT * FROM agents WHERE id = ? AND status = 'pending_review'", agentId);
    if (!a) throw new MoneyError('not_found', 'No pending agent with that id', 404);
    this.db.run('UPDATE agents SET status = ? WHERE id = ?', decision === 'approve' ? 'active' : 'rejected', a.id);
    this.core.notify(a.user_id, 'agent', decision === 'approve' ? 'You are now a Howfar agent' : 'Agent application not approved', decision === 'approve' ? 'Customers near you can now find your shop.' : 'Contact support for details.', a.id);
    return { id: a.id, status: decision === 'approve' ? 'active' : 'rejected' };
  }
  pendingAgents() { return this.db.all("SELECT a.*, u.name, u.tier FROM agents a JOIN users u ON u.id = a.user_id WHERE a.status = 'pending_review' ORDER BY a.created_at").map(a => ({ id: a.id, business_name: a.business_name, registered_name: a.registered_name, rc_number: a.rc_number, address: a.address, lat: a.lat, lng: a.lng, owner: a.name, tier: a.tier, created_at: new Date(a.created_at).toISOString() })); }
  initiateAgent(user, { agent_id, amount, kind }, pin) {
    this.feature('agents');
    if (!['cash_in', 'cash_out'].includes(kind)) throw new MoneyError('invalid_kind', 'kind is cash_in or cash_out');
    assertAmount(amount);
    const a = this.db.one("SELECT * FROM agents WHERE id = ? AND status = 'active'", agent_id);
    if (!a) throw new MoneyError('agent_not_found', 'Agent not found', 404);
    if (a.user_id === user.id) throw new MoneyError('self_agent', 'Use another agent for your own cash');
    if (amount > AGENT_LEVELS[a.level]) throw new MoneyError('agent_limit', `This agent can handle up to ${format(AGENT_LEVELS[a.level], 'NGN')} per transaction`);
    const fee = this.fee(amount, kind === 'cash_in' ? CASH_IN_FEE_BPS : CASH_OUT_FEE_BPS);
    const commission = Math.floor(fee * AGENT_SHARE);
    const code = code6(); const cid = id('agc');
    return this.db.tx(() => {
      let txnId = null;
      if (kind === 'cash_out') {
        // Debit the customer now so the money cannot be spent on the walk to the counter.
        this.core.checkPin(user, pin);
        this.core.assertCanSpend(user, amount + fee, 'NGN');
        txnId = this.ledger.post({ type: 'AGENT_CASH_OUT_HOLD', userId: user.id, ref: cid, consent: { kind: 'pin' }, entries: [
          { account: this.ledger.wallet(user.id, 'NGN'), dir: 'D', amount: amount + fee, currency: 'NGN' },
          { account: this.ledger.sys('agent_hold', 'NGN'), dir: 'C', amount: amount + fee, currency: 'NGN' }] }).id;
      } else {
        this.core.assertCanReceive(user.id, amount - fee, 'NGN');
      }
      this.db.run('INSERT INTO agent_codes (code_hash, id, kind, user_id, agent_id, amount, fee, commission, status, txn_id, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        sha(a.id + ':' + code), cid, kind, user.id, a.id, amount, fee, commission, 'pending', txnId, now() + 5 * 60_000, now(), now());
      return { id: cid, code, kind, amount, fee, you_get: kind === 'cash_in' ? amount - fee : amount, debited: kind === 'cash_out' ? amount + fee : 0, agent: a.business_name, expires_in: 300 };
    });
  }
  confirmAgent(agentUser, { code }, pin) {
    const a = this.agentForUser(agentUser);
    this.core.checkPin(agentUser, pin);
    const fails = this.codeFailures.get(a.id) || { n: 0, t: now() };
    if (now() - fails.t > 10 * 60_000) { fails.n = 0; fails.t = now(); }
    if (fails.n >= 5) throw new MoneyError('too_many_attempts', 'Too many wrong codes. Wait 10 minutes.', 429);
    const norm = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const row = this.db.one("SELECT * FROM agent_codes WHERE code_hash = ? AND status = 'pending'", sha(a.id + ':' + norm.slice(0, 3) + '-' + norm.slice(3)));
    if (!row || row.expires_at < now()) { fails.n++; this.codeFailures.set(a.id, fails); throw new MoneyError('invalid_code', 'Code is wrong or expired', 400); }
    return this.db.tx(() => {
      let t;
      if (row.kind === 'cash_in') {
        // Agent received cash, so their e-float pays the customer. Fee splits between agent and Howfar.
        t = this.ledger.post({ type: 'AGENT_CASH_IN', userId: row.user_id, ref: row.id, idempotencyKey: 'agent:' + row.id, meta: { agent: a.business_name }, consent: { kind: 'pin', by: 'agent' }, entries: [
          { account: this.ledger.wallet(a.user_id, 'NGN'), dir: 'D', amount: row.amount - row.commission, currency: 'NGN' },
          { account: this.ledger.wallet(row.user_id, 'NGN'), dir: 'C', amount: row.amount - row.fee, currency: 'NGN' },
          ...(row.fee - row.commission ? [{ account: this.ledger.sys('fees', 'NGN'), dir: 'C', amount: row.fee - row.commission, currency: 'NGN' }] : [])] });
      } else {
        t = this.ledger.post({ type: 'AGENT_CASH_OUT', userId: row.user_id, ref: row.id, idempotencyKey: 'agent:' + row.id, meta: { agent: a.business_name }, entries: [
          { account: this.ledger.sys('agent_hold', 'NGN'), dir: 'D', amount: row.amount + row.fee, currency: 'NGN' },
          { account: this.ledger.wallet(a.user_id, 'NGN'), dir: 'C', amount: row.amount + row.commission, currency: 'NGN' },
          ...(row.fee - row.commission ? [{ account: this.ledger.sys('fees', 'NGN'), dir: 'C', amount: row.fee - row.commission, currency: 'NGN' }] : [])] });
      }
      this.db.run("UPDATE agent_codes SET status = 'completed', txn_id = ?, updated_at = ? WHERE id = ?", t.id, now(), row.id);
      const cust = this.user(row.user_id);
      this.core.notify(row.user_id, 'agent', row.kind === 'cash_in' ? 'Cash deposited' : 'Cash withdrawn', `${format(row.amount, 'NGN')} at ${a.business_name}`, row.id);
      return { id: row.id, kind: row.kind, amount: row.amount, commission: row.commission, customer: cust.name || '@' + cust.handle, instruction: row.kind === 'cash_out' ? `Hand over ${format(row.amount, 'NGN')} in cash` : `Collect ${format(row.amount, 'NGN')} in cash` };
    });
  }
  cancelAgentCode(user, codeId) {
    const row = this.db.one("SELECT * FROM agent_codes WHERE id = ? AND user_id = ? AND status = 'pending'", codeId, user.id);
    if (!row) throw new MoneyError('not_found', 'No pending code', 404);
    this.db.tx(() => this.voidCode(row, 'canceled'));
    return { ok: true };
  }
  voidCode(row, status) {
    if (row.kind === 'cash_out') this.ledger.post({ type: 'AGENT_CASH_OUT_VOID', userId: row.user_id, ref: row.id, idempotencyKey: 'agentvoid:' + row.id, entries: [
      { account: this.ledger.sys('agent_hold', 'NGN'), dir: 'D', amount: row.amount + row.fee, currency: 'NGN' },
      { account: this.ledger.wallet(row.user_id, 'NGN'), dir: 'C', amount: row.amount + row.fee, currency: 'NGN' }] });
    this.db.run('UPDATE agent_codes SET status = ?, updated_at = ? WHERE id = ?', status, now(), row.id);
  }

  // ======================= LOANS =======================
  creditProfile(user) {
    this.feature('loans');
    const u = this.user(user.id);
    const ageDays = (now() - u.created_at) / DAY;
    const inflow = this.db.one(`SELECT COALESCE(SUM(e.amount),0) s FROM entries e JOIN transactions t ON t.id = e.txn_id
      WHERE e.account_id = ? AND e.direction = 'C' AND e.created_at > ? AND t.type IN ('FUND','INBOUND','P2P','AGENT_CASH_IN','MERCHANT_WITHDRAW','AJO_PAYOUT')`, `wallet:${u.id}:NGN`, now() - 90 * DAY).s;
    const loans = this.db.all('SELECT status, installments FROM loans WHERE user_id = ?', u.id);
    const defaulted = loans.some(l => l.status === 'defaulted');
    const repaidOnTime = loans.filter(l => l.status === 'repaid' && JSON.parse(l.installments).every(i => i.paid_at && i.paid_at <= i.due_at + DAY)).length;
    const factors = [];
    let score = 20; factors.push({ factor: 'base', points: 20 });
    const add = (p, f) => { score += p; factors.push({ factor: f, points: p }); };
    add(u.tier === 3 ? 20 : u.tier === 2 ? 10 : 0, 'identity_tier');
    add(ageDays >= 90 ? 20 : ageDays >= 30 ? 10 : this.ctx.config.sandbox ? 10 : 0, 'account_age');
    const monthly = inflow / 3;
    add(monthly >= 300_000_00 ? 25 : monthly >= 100_000_00 ? 18 : monthly >= 30_000_00 ? 10 : monthly > 0 ? 5 : 0, 'income_signal');
    add(Math.min(15, repaidOnTime * 5), 'repayment_history');
    // Credit bureau (CRC / CreditRegistry / FirstCentral via the bureau provider), when a check has been run.
    const bureau = this.collections.latestReport(u.id);
    let bureauBlock = null;
    if (bureau) {
      if (!bureau.found) add(0, 'bureau_no_record');
      else if (bureau.non_performing > 0 || bureau.delinquent_facilities > 0 || bureau.max_days_overdue > 90) { add(-40, 'bureau_delinquent'); bureauBlock = 'A lender has reported an overdue loan on your credit file'; }
      else add(10, 'bureau_clean');
    }
    score = Math.max(0, Math.min(100, score));
    const active = this.db.one("SELECT id FROM loans WHERE user_id = ? AND status IN ('active','overdue')", u.id);
    // Affordability: existing bureau instalments come out of the income signal before sizing the limit.
    const capacity = Math.max(0, monthly * 0.5 - (bureau?.monthly_installments_ngn || 0));
    let limit = Math.floor(Math.min(LOAN_TIER_CAP[u.tier], Math.max(capacity, this.ctx.config.sandbox ? 50_000_00 : 0) * (score / 70)) / 1000_00) * 1000_00;
    if (bureau && !bureau.found) limit = Math.min(limit, 20_000_00);            // thin file: start small
    const eligible = !defaulted && !active && !bureauBlock && score >= 40 && limit >= 5_000_00;
    if (!eligible) limit = 0;
    return {
      score, eligible, limit, bureau_checked: !!bureau, needs_bureau_check: !bureau,
      reason: defaulted ? 'Previous loan in default' : active ? 'Repay your current loan first' : bureauBlock || (score < 40 ? 'Keep using Howfar to build your score' : limit < 5_000_00 ? 'Not enough account activity yet' : null),
      lender: this.ctx.config.lender,
      factors, products: Object.entries(LOAN_PRODUCTS).map(([d, p]) => ({ term_days: +d, flat_rate_pct: p.flat_bps / 100, installments: p.installments, apr_pct: trueApr(p.flat_bps, +d, p.installments) }))
    };
  }
  async creditCheck(user, { bvn }, pin) {
    this.feature('loans');
    this.core.checkPin(user, pin);
    await this.collections.creditReport(user, bvn);
    return this.creditProfile(user);
  }
  // FCCPC key facts: every cost shown before the customer accepts. The same numbers are used to book the loan.
  loanQuote(user, { amount, term_days = 90 }) {
    this.feature('loans');
    assertAmount(amount);
    const prod = LOAN_PRODUCTS[term_days]; if (!prod) throw new MoneyError('invalid_term', 'Choose 90, 120 or 180 days');
    const interest = Math.ceil(amount * prod.flat_bps / 10_000);
    const n = prod.installments, per = Math.floor(amount / n), perInt = Math.floor(interest / n);
    const schedule = Array.from({ length: n }, (_, i) => ({ n: i + 1, due_in_days: Math.round(term_days / n * (i + 1)),
      principal: i === n - 1 ? amount - per * (n - 1) : per, interest: i === n - 1 ? interest - perInt * (n - 1) : perInt }));
    return { amount, term_days, interest, fees: 0, total_repayable: amount + interest, apr_pct: trueApr(prod.flat_bps, term_days, prod.installments),
      schedule: schedule.map(x => ({ ...x, amount: x.principal + x.interest })), late_fees: 'Late fees: none. We never charge penalty interest or contact your friends or family.',
      cooling_off: 'Repay in full within 3 days at no interest.', lender: this.ctx.config.lender, schedule_raw: schedule };
  }
  async applyLoan(user, { amount, term_days = 90, purpose, accept_terms, bvn }, pin) {
    this.feature('loans');
    assertAmount(amount);
    const prod = LOAN_PRODUCTS[term_days]; if (!prod) throw new MoneyError('invalid_term', 'Choose 90, 120 or 180 days');
    if (accept_terms !== true) throw new MoneyError('terms_required', 'Read and accept the loan key facts first');
    this.core.checkPin(user, pin);
    if (!this.collections.latestReport(user.id)) await this.collections.creditReport(user, bvn);
    const prof = this.creditProfile(user);
    if (!prof.eligible) throw new MoneyError('not_eligible', prof.reason || 'Not eligible yet', 403);
    if (amount > prof.limit) throw new MoneyError('above_limit', `Your current limit is ${format(prof.limit, 'NGN')}`, 403);
    // Loan book cap: total principal outstanding can never exceed the capital the lender has funded.
    const book = this.db.one("SELECT COALESCE(SUM(principal),0) p FROM loans WHERE status IN ('active','overdue')").p;
    if (book + amount > this.ctx.config.loanBookLimit) throw new MoneyError('lending_paused', 'We have reached today\'s lending capacity. Try again tomorrow.', 503);
    const q = this.loanQuote(user, { amount, term_days });
    const interest = q.interest, n = prod.installments, lid = id('loan');
    const installments = q.schedule_raw.map(x => ({ n: x.n, due_at: now() + (term_days / n) * x.n * DAY, principal: x.principal, interest: x.interest, paid_principal: 0, paid_interest: 0, paid_at: null }));
    return this.db.tx(() => {
      this.ledger.ensureAccount('loan:' + lid, 'ASSET', 'NGN', { owner: user.id, name: 'Loan receivable' });
      const t = this.ledger.post({ type: 'LOAN_DISBURSE', userId: user.id, ref: lid, idempotencyKey: 'loan:' + lid, entries: [
        { account: 'loan:' + lid, dir: 'D', amount, currency: 'NGN' },
        { account: this.ledger.wallet(user.id, 'NGN'), dir: 'C', amount, currency: 'NGN' }] });
      this.db.run('INSERT INTO loans (id, user_id, principal, interest, term_days, installments, status, purpose, score, txn_id, bureau, consent_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        lid, user.id, amount, interest, term_days, JSON.stringify(installments), 'active', purpose ? String(purpose).slice(0, 60) : null, prof.score, t.id, this.ctx.providers.bureau.name, now(), now(), now());
      this.core.audit(user.id, 'loan.accept', lid, { amount, interest, term_days, apr_pct: q.apr_pct });
      this.core.notify(user.id, 'loan', 'Loan disbursed', `${format(amount, 'NGN')} is in your wallet. Total to repay ${format(amount + interest, 'NGN')}.`, lid);
      return this.loanView(this.db.one('SELECT * FROM loans WHERE id = ?', lid));
    });
  }
  loans(user) { return this.db.all('SELECT * FROM loans WHERE user_id = ? ORDER BY created_at DESC', user.id).map(l => this.loanView(l)); }
  loanView(l) {
    const ins = JSON.parse(l.installments);
    const owed = ins.reduce((s, i) => s + i.principal + i.interest - i.paid_principal - i.paid_interest, 0);
    const next = ins.find(i => i.paid_principal + i.paid_interest < i.principal + i.interest);
    return { id: l.id, status: l.status, principal: l.principal, interest: l.interest, total: l.principal + l.interest, outstanding: owed, term_days: l.term_days, purpose: l.purpose,
      next_due: next ? { amount: next.principal + next.interest - next.paid_principal - next.paid_interest, due_at: new Date(next.due_at).toISOString() } : null,
      installments: ins.map(i => ({ n: i.n, due_at: new Date(i.due_at).toISOString(), amount: i.principal + i.interest, paid: i.paid_principal + i.paid_interest, paid_at: i.paid_at ? new Date(i.paid_at).toISOString() : null })),
      created_at: new Date(l.created_at).toISOString() };
  }
  // Allocates a repayment to the oldest instalment, interest first. Returns the amount applied.
  applyRepayment(l, userId, amount, auto = false) {
    const ins = JSON.parse(l.installments);
    let left = amount, pPrin = 0, pInt = 0;
    for (const i of ins) {
      if (!left) break;
      const di = Math.min(left, i.interest - i.paid_interest); i.paid_interest += di; left -= di; pInt += di;
      const dp = Math.min(left, i.principal - i.paid_principal); i.paid_principal += dp; left -= dp; pPrin += dp;
      if (i.paid_interest === i.interest && i.paid_principal === i.principal && !i.paid_at) i.paid_at = now();
    }
    const applied = pPrin + pInt; if (!applied) return 0;
    const entries = [{ account: this.ledger.wallet(userId, 'NGN'), dir: 'D', amount: applied, currency: 'NGN' }];
    if (pPrin) entries.push({ account: 'loan:' + l.id, dir: 'C', amount: pPrin, currency: 'NGN' });
    if (pInt) entries.push({ account: this.ledger.sys('interest', 'NGN'), dir: 'C', amount: pInt, currency: 'NGN' });
    const lt = this.ledger.post({ type: 'LOAN_REPAY', userId, ref: l.id, entries, meta: { auto }, consent: auto ? { kind: 'mandate', ref: 'loan:' + l.id, since: l.consent_at } : { kind: 'pin' } });
    if (auto) this.core.notify(userId, 'debit', `${format(applied, 'NGN')} loan repayment taken`, `Your instalment was due. You agreed to automatic repayment when you took the loan on ${lagosDate(l.consent_at || l.created_at)}. Tap Question this in your history if it looks wrong.`, lt.id);
    const done = ins.every(i => i.paid_at);
    const overdue = !done && ins.some(i => !i.paid_at && i.due_at < now());
    this.db.run('UPDATE loans SET installments = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(ins), done ? 'repaid' : overdue ? 'overdue' : 'active', now(), l.id);
    if (done) this.core.notify(userId, 'loan', 'Loan repaid', 'Thank you. Your limit grows with every on-time repayment.', l.id);
    return applied;
  }
  repayLoan(user, loanId, { amount }, pin) {
    this.core.checkPin(user, pin);
    let l = this.db.one("SELECT * FROM loans WHERE id = ? AND user_id = ? AND status IN ('active','overdue')", loanId, user.id);
    if (!l) throw new MoneyError('not_found', 'No open loan with that id', 404);
    // Cooling-off: full repayment within 3 days of disbursement waives all interest.
    if (now() - l.created_at < 3 * DAY && (amount == null || amount >= this.loanView(l).outstanding)) {
      const ins = JSON.parse(l.installments).map(i => ({ ...i, interest: i.paid_interest }));
      this.db.run('UPDATE loans SET installments = ?, interest = ? WHERE id = ?', JSON.stringify(ins), ins.reduce((s, i) => s + i.interest, 0), l.id);
      l = this.db.one('SELECT * FROM loans WHERE id = ?', l.id);
    }
    const owed = this.loanView(l).outstanding;
    const amt = amount == null ? owed : Math.min(assertAmount(amount), owed);
    this.db.tx(() => this.applyRepayment(l, user.id, amt));
    return this.loanView(this.db.one('SELECT * FROM loans WHERE id = ?', loanId));
  }

  // ======================= AJO =======================
  createCircle(user, { name, contribution, frequency = 'weekly', size, auto_debit } = {}, pin) {
    this.feature('ajo');
    if (!name || String(name).trim().length < 2) throw new MoneyError('invalid_name', 'Name the circle');
    assertAmount(contribution, 'contribution');
    if (!AJO_PERIOD[frequency]) throw new MoneyError('invalid_frequency', 'frequency is daily, weekly or monthly');
    size = Number(size); if (!Number.isInteger(size) || size < 2 || size > 30) throw new MoneyError('invalid_size', 'A circle has 2 to 30 members');
    if (user.tier < 2 && !this.ctx.config.sandbox) throw new MoneyError('tier_required', 'Verify your BVN or NIN to join Ajo circles', 403);
    const autoAt = this.ajoAutoConsent(user, auto_debit, pin);
    const cid = id('ajo');
    let code; do { code = code6().replace('-', ''); } while (this.db.one('SELECT 1 FROM ajo_circles WHERE join_code = ?', code));
    this.db.tx(() => {
      this.db.run('INSERT INTO ajo_circles (id, owner_id, name, contribution, frequency, size, join_code, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)', cid, user.id, String(name).trim(), contribution, frequency, size, code, 'forming', now());
      this.ledger.ensureAccount('ajo:' + cid, 'LIABILITY', 'NGN', { name: 'Ajo pot ' + name });
      this.db.run('INSERT INTO ajo_members (circle_id, user_id, position, joined_at, auto_debit_at) VALUES (?,?,?,?,?)', cid, user.id, 1, now(), autoAt);
    });
    return this.circleView(cid, user.id);
  }
  // complaints.md #5: every standing permission to take money, in one place, with the day it was given and how to stop it.
  consents(user) {
    const day = ms => new Date(ms).toISOString();
    const out = [];
    for (const l of this.db.all("SELECT * FROM loans WHERE user_id = ? AND status IN ('active','overdue')", user.id))
      out.push({ kind: 'loan_auto_repay', ref: l.id, label: `Loan repayments (${format(l.principal + l.interest, 'NGN')} total)`, since: day(l.consent_at || l.created_at),
        takes: 'Each instalment on its due date, from your wallet.', can_turn_off: false, note: 'Part of the loan you accepted. Repay early any time to stop it.' });
    for (const m of this.db.all("SELECT m.*, c.name, c.contribution, c.frequency, c.status FROM ajo_members m JOIN ajo_circles c ON c.id = m.circle_id WHERE m.user_id = ? AND m.auto_debit_at IS NOT NULL AND c.status IN ('forming','active')", user.id))
      out.push({ kind: 'ajo_auto_debit', ref: m.circle_id, label: `Ajo: ${m.name}`, since: day(m.auto_debit_at), takes: `${format(m.contribution, 'NGN')} ${m.frequency} when due.`, can_turn_off: true, note: null });
    for (const pm of this.db.all("SELECT * FROM payment_methods WHERE user_id = ? AND autocollect = 1 AND status != 'revoked'", user.id))
      out.push({ kind: 'auto_collect', ref: pm.id, label: `Top up from ${pm.label}`, since: day(pm.consent_at || pm.created_at), takes: `Only to cover a loan or Ajo payment you owe${pm.max_amount ? ', up to ' + format(pm.max_amount, 'NGN') : ''}.`, can_turn_off: true, note: null });
    return out;
  }
  // Auto-debit for Ajo is opt-in, given with the PIN, and recorded with its time. Without it the member gets a reminder to pay.
  ajoAutoConsent(user, on, pin) {
    if (on !== true) return null;
    this.core.checkPin(user, pin);
    this.core.audit(user.id, 'consent.ajo_auto_debit', null, { on: true });
    return now();
  }
  setAjoAutoDebit(user, cid, { on }, pin) {
    const mem = this.db.one('SELECT * FROM ajo_members WHERE circle_id = ? AND user_id = ?', cid, user.id);
    if (!mem) throw new MoneyError('not_member', 'You are not in this circle', 403);
    const at = on === true ? this.ajoAutoConsent(user, true, pin) : null;
    if (on !== true) this.core.audit(user.id, 'consent.ajo_auto_debit', cid, { on: false });
    this.db.run('UPDATE ajo_members SET auto_debit_at = ? WHERE circle_id = ? AND user_id = ?', at, cid, user.id);
    return this.circleView(cid, user.id);
  }
  joinCircle(user, { code, auto_debit } = {}, pin) {
    this.feature('ajo');
    const c = this.db.one('SELECT * FROM ajo_circles WHERE join_code = ?', String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!c) throw new MoneyError('not_found', 'No circle with that code', 404);
    if (c.status !== 'forming') throw new MoneyError('circle_closed', 'This circle has already started');
    if (this.db.one('SELECT 1 FROM ajo_members WHERE circle_id = ? AND user_id = ?', c.id, user.id)) throw new MoneyError('already_member', 'You are already in this circle', 409);
    const autoAt = this.ajoAutoConsent(user, auto_debit, pin);
    const n = this.db.one('SELECT COUNT(*) n FROM ajo_members WHERE circle_id = ?', c.id).n;
    this.db.tx(() => {
      this.db.run('INSERT INTO ajo_members (circle_id, user_id, position, joined_at, auto_debit_at) VALUES (?,?,?,?,?)', c.id, user.id, n + 1, now(), autoAt);
      if (n + 1 === c.size) {
        this.db.run("UPDATE ajo_circles SET status = 'active', cycle = 1, next_due_at = ? WHERE id = ?", now() + AJO_PERIOD[c.frequency], c.id);
        for (const m of this.members(c.id)) this.core.notify(m.user_id, 'ajo', `${c.name} has started`, `Contribute ${format(c.contribution, 'NGN')} each ${c.frequency.replace('ly', '').replace('dai', 'day')}. You collect in round ${m.position}.`, c.id);
      }
    });
    return this.circleView(c.id, user.id);
  }
  members(cid) { return this.db.all('SELECT m.*, u.name, u.handle FROM ajo_members m JOIN users u ON u.id = m.user_id WHERE circle_id = ? ORDER BY position', cid); }
  circles(user) { return this.db.all('SELECT circle_id FROM ajo_members WHERE user_id = ? ORDER BY joined_at DESC', user.id).map(r => this.circleView(r.circle_id, user.id)); }
  circleView(cid, viewerId) {
    const c = this.db.one('SELECT * FROM ajo_circles WHERE id = ?', cid);
    const paid = new Set(this.db.all('SELECT user_id FROM ajo_contributions WHERE circle_id = ? AND cycle = ?', cid, c.cycle).map(r => r.user_id));
    const payouts = this.db.all('SELECT * FROM ajo_payouts WHERE circle_id = ?', cid);
    const mem = this.members(cid);
    return { id: c.id, name: c.name, contribution: c.contribution, frequency: c.frequency, size: c.size, pot: c.contribution * c.size, status: c.status, cycle: c.cycle,
      join_code: c.status === 'forming' ? c.join_code : null, next_due_at: c.next_due_at ? new Date(c.next_due_at).toISOString() : null, is_owner: c.owner_id === viewerId,
      you_contributed_this_round: paid.has(viewerId), collected_this_round: paid.size,
      your_auto_debit: !!mem.find(m => m.user_id === viewerId)?.auto_debit_at,
      members: mem.map(m => ({ name: m.name || '@' + m.handle, handle: m.handle, position: m.position, you: m.user_id === viewerId, paid_this_round: paid.has(m.user_id), received: payouts.some(p => p.user_id === m.user_id) })) };
  }
  contribute(user, cid, pin, auto = false) {
    const c = this.db.one("SELECT * FROM ajo_circles WHERE id = ? AND status = 'active'", cid);
    if (!c) throw new MoneyError('not_found', 'No active circle', 404);
    if (!this.db.one('SELECT 1 FROM ajo_members WHERE circle_id = ? AND user_id = ?', cid, user.id)) throw new MoneyError('not_member', 'You are not in this circle', 403);
    const mem = this.db.one('SELECT * FROM ajo_members WHERE circle_id = ? AND user_id = ?', cid, user.id);
    if (!auto) this.core.checkPin(user, pin);
    // complaints.md #5: an automatic Ajo debit needs the member's own recorded yes, given with their PIN.
    else if (!mem.auto_debit_at) throw new MoneyError('no_consent', 'Auto-debit is off for this circle', 403);
    if (this.db.one('SELECT 1 FROM ajo_contributions WHERE circle_id = ? AND cycle = ? AND user_id = ?', cid, c.cycle, user.id)) throw new MoneyError('already_paid', 'You have paid this round', 409);
    this.db.tx(() => {
      const t = this.ledger.post({ type: 'AJO_CONTRIB', userId: user.id, ref: cid, idempotencyKey: `ajo:${cid}:${c.cycle}:${user.id}`, meta: { circle: c.name, auto }, consent: auto ? { kind: 'mandate', ref: 'ajo:' + cid, since: mem.auto_debit_at } : { kind: 'pin' }, entries: [
        { account: this.ledger.wallet(user.id, 'NGN'), dir: 'D', amount: c.contribution, currency: 'NGN' },
        { account: 'ajo:' + cid, dir: 'C', amount: c.contribution, currency: 'NGN' }] });
      this.db.run('INSERT INTO ajo_contributions (circle_id, cycle, user_id, amount, txn_id, created_at) VALUES (?,?,?,?,?,?)', cid, c.cycle, user.id, c.contribution, t.id, now());
      if (auto) this.core.notify(user.id, 'debit', `${format(c.contribution, 'NGN')} paid to ${c.name}`, `Taken automatically, as you turned on for this circle on ${lagosDate(mem.auto_debit_at)}. Turn it off in the circle, or tap Question this in your history.`, t.id);
      this.maybePayout(c);
    });
    return this.circleView(cid, user.id);
  }
  // When everyone has paid the round, the pot goes to the member whose turn it is.
  maybePayout(c) {
    const n = this.db.one('SELECT COUNT(*) n FROM ajo_contributions WHERE circle_id = ? AND cycle = ?', c.id, c.cycle).n;
    if (n < c.size) return;
    const who = this.db.one('SELECT * FROM ajo_members WHERE circle_id = ? AND position = ?', c.id, c.cycle);
    const pot = c.contribution * c.size;
    const t = this.ledger.post({ type: 'AJO_PAYOUT', userId: who.user_id, ref: c.id, idempotencyKey: `ajopay:${c.id}:${c.cycle}`, meta: { circle: c.name }, entries: [
      { account: 'ajo:' + c.id, dir: 'D', amount: pot, currency: 'NGN' },
      { account: this.ledger.wallet(who.user_id, 'NGN'), dir: 'C', amount: pot, currency: 'NGN' }] });
    this.db.run('INSERT INTO ajo_payouts (circle_id, cycle, user_id, amount, txn_id, created_at) VALUES (?,?,?,?,?,?)', c.id, c.cycle, who.user_id, pot, t.id, now());
    this.core.notify(who.user_id, 'ajo', 'Your Ajo payout arrived', `${format(pot, 'NGN')} from ${c.name}`, c.id);
    if (c.cycle >= c.size) this.db.run("UPDATE ajo_circles SET status = 'completed', next_due_at = NULL WHERE id = ?", c.id);
    else this.db.run('UPDATE ajo_circles SET cycle = cycle + 1, next_due_at = ? WHERE id = ?', Math.max(now(), c.next_due_at || now()) + AJO_PERIOD[c.frequency], c.id);
  }

  // ======================= BILLS =======================
  get billsProvider() { return this.ctx.providers.bills; }
  async billCatalog(category) {
    this.feature('bills');
    if (!['airtime', 'data', 'electricity', 'tv'].includes(category)) throw new MoneyError('invalid_category', 'category is airtime, data, electricity or tv');
    const hit = this.catalogCache.get(category);
    if (hit && now() - hit.at < 10 * 60_000) return hit.items;
    const items = await this.billsProvider.billCatalog(category);
    this.catalogCache.set(category, { at: now(), items });
    return items;
  }
  async findItem(category, item_code) {
    const item = (await this.billCatalog(category)).find(i => i.item_code === item_code);
    if (!item) throw new MoneyError('invalid_item', 'Pick a product from the list');
    return item;
  }
  async validateBill(category, { item_code, customer }) {
    const item = await this.findItem(category, item_code);
    return this.billsProvider.validateBill(item, String(customer || '').trim());
  }
  billAmount(item, amount) {
    const amt = item.amount || assertAmount(amount);
    if (!item.amount && (amt < 50_00 || amt > 500_000_00)) throw new MoneyError('invalid_amount', 'Amount must be between ₦50 and ₦500,000');
    return amt;
  }
  async payBill(user, { category, item_code, customer, amount }, pin, idemKey) {
    const item = await this.findItem(category, item_code);
    const amt = this.billAmount(item, amount);
    this.core.checkPin(user, pin);
    const v = await this.billsProvider.validateBill(item, String(customer || '').trim());
    if (!v.valid) throw new MoneyError('invalid_customer', v.reason || 'Customer not found');
    this.core.assertCanSpend(user, amt + item.fee, 'NGN');
    const bid = id('bill');
    if (idemKey) { const prev = this.db.one('SELECT b.* FROM bill_payments b JOIN transactions t ON t.id = b.txn_id WHERE t.idempotency_key = ?', `bill:${user.id}:${idemKey}`); if (prev) return this.billView(prev); }
    this.db.tx(() => {
      const t = this.ledger.post({ type: 'BILL', userId: user.id, ref: bid, idempotencyKey: idemKey ? `bill:${user.id}:${idemKey}` : null, status: 'PENDING', meta: { description: item.name }, consent: { kind: 'pin' }, entries: [
        { account: this.ledger.wallet(user.id, 'NGN'), dir: 'D', amount: amt + item.fee, currency: 'NGN' },
        { account: this.ledger.sys('in_flight', 'NGN'), dir: 'C', amount: amt, currency: 'NGN' },
        ...(item.fee ? [{ account: this.ledger.sys('fees', 'NGN'), dir: 'C', amount: item.fee, currency: 'NGN' }] : [])] });
      this.db.run('INSERT INTO bill_payments (id, user_id, category, biller_code, item_code, item_name, customer, customer_name, amount, fee, status, txn_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        bid, user.id, category, item.biller_code, item.item_code, item.name, v.customer, v.customer_name || null, amt, item.fee, 'processing', t.id, now(), now());
    });
    return this.deliverBill(bid);
  }
  // Buys a bill whose money is already set aside. Called once per bill, right after the money is posted.
  async deliverBill(bid) {
    const b = this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid), user = this.db.one('SELECT * FROM users WHERE id = ?', b.user_id);
    const item = { item_code: b.item_code, biller_code: b.biller_code, name: b.item_name, fee: b.fee };
    // Store the provider's reference before paying: after a crash the worker must requery the real purchase, not refund an unknown id.
    this.db.run('UPDATE bill_payments SET provider_ref = ?, settle_at = ? WHERE id = ?', this.billsProvider.requestId ? this.billsProvider.requestId(bid, b.created_at) : bid, now() + 60_000, bid);
    try {
      const r = await this.billsProvider.payBill({ ref: bid, item, customer: b.customer, amount: b.amount, phone: user.phone, createdAt: b.created_at });
      this.db.run('UPDATE bill_payments SET provider_ref = ?, token = ?, units = ?, settle_at = ? WHERE id = ?', r.provider_ref, r.token || null, r.units || null, now() + 30_000, bid);
      if (r.status === 'successful') this.db.tx(() => this.settleBill(this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid)));
      else if (r.status === 'failed') this.db.tx(() => this.reverseBill(this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid), 'Biller rejected the payment'));
    } catch (e) {
      this.ctx.log('bill payment refused', bid, e.message);     // e.g. low VTpass wallet, product not whitelisted: staff must fix
      if (!e.retryable) this.db.tx(() => this.reverseBill(this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid), 'Biller rejected the payment'));
      else this.db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', now() + 30_000, bid);
    }
    const done = this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid);
    if (done.refund_status === 'due') await this.ctx.orders.refund(bid);
    return this.billView(this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid));
  }
  settleBill(b) {
    if (b.status !== 'processing') return;
    this.ledger.post({ type: 'BILL_SETTLE', userId: b.user_id, ref: b.id, idempotencyKey: 'billsettle:' + b.id, entries: [
      { account: this.ledger.sys('in_flight', 'NGN'), dir: 'D', amount: b.amount, currency: 'NGN' },
      { account: this.ledger.sys('settlement:BILLS', 'NGN'), dir: 'C', amount: b.amount, currency: 'NGN' }] });
    // A prepaid meter payment without a token is not "done" for the user: keep asking the biller for the token.
    const awaitingToken = this.needsToken(b) && !this.db.one('SELECT token FROM bill_payments WHERE id = ?', b.id).token;
    this.db.run("UPDATE bill_payments SET status = 'successful', settle_at = ?, updated_at = ? WHERE id = ?", awaitingToken ? now() + 60_000 : null, now(), b.id);
    this.db.run("UPDATE transactions SET status = 'SETTLED' WHERE id = ?", b.txn_id);
  }
  reverseBill(b, reason) {
    if (b.status !== 'processing') return;
    if (b.charge_id) return this.ctx.orders.reverse(b, reason);      // paid at checkout: refund the card or bank, there is no wallet
    this.ledger.post({ type: 'BILL_REVERSAL', userId: b.user_id, ref: b.id, idempotencyKey: 'billrev:' + b.id, meta: { reason }, entries: [
      { account: this.ledger.sys('in_flight', 'NGN'), dir: 'D', amount: b.amount, currency: 'NGN' },
      ...(b.fee ? [{ account: this.ledger.sys('fees', 'NGN'), dir: 'D', amount: b.fee, currency: 'NGN' }] : []),
      { account: this.ledger.wallet(b.user_id, 'NGN'), dir: 'C', amount: b.amount + b.fee, currency: 'NGN' }] });
    this.db.run("UPDATE bill_payments SET status = 'reversed', updated_at = ? WHERE id = ?", now(), b.id);
    this.db.run("UPDATE transactions SET status = 'REVERSED' WHERE id = ?", b.txn_id);
    this.core.notify(b.user_id, 'bill', 'Bill payment refunded', `${reason}. ${format(b.amount + b.fee, 'NGN')} is back in your wallet.`, b.id);
  }
  needsToken(b) { return /PREPAID/i.test(b.item_code || ''); }
  // complaints.md #2: one plain sentence on where the user's money is, and when they will have an answer.
  billStatus(b) {
    const total = format(b.amount + b.fee, 'NGN');
    const own = b.charge_id && this.ctx.orders.status(b);
    if (own) return { message: own, resolve_by: null };
    if (b.status === 'reversed') return { message: `Not completed. ${total} is back in your wallet.`, resolve_by: null };
    if (b.status === 'successful') return this.needsToken(b) && !b.token
      ? { message: `Paid to the biller. Your meter token has not arrived yet. We keep asking and will notify you; if it is not here by ${lagosTime(b.created_at + BILL_RESOLVE_MS)}, our team chases the biller or refunds you.`, resolve_by: b.created_at + BILL_RESOLVE_MS }
      : { message: b.token ? `Done. Your token is ${b.token}.` : 'Done. The biller has your payment.', resolve_by: null };
    return { message: b.delayed_at ? `The biller is slow to confirm. Your money is safe: you will get your ${this.needsToken(b) ? 'token' : 'value'} or a full refund of ${total} by ${lagosTime(b.created_at + BILL_RESOLVE_MS)}.` : 'Sent to the biller. This usually takes under a minute.', resolve_by: b.created_at + BILL_RESOLVE_MS };
  }
  stuckBills() {
    return this.db.all("SELECT * FROM bill_payments WHERE (status = 'processing' AND delayed_at IS NOT NULL) OR (status = 'successful' AND token IS NULL AND item_code LIKE '%PREPAID%') ORDER BY created_at").map(b => ({ ...this.billView(b), user_id: b.user_id, provider_ref: b.provider_ref, overdue: now() > b.created_at + BILL_RESOLVE_MS }));
  }
  bills(user) { return this.db.all('SELECT * FROM bill_payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', user.id).map(b => this.billView(b)); }
  billView(b) {
    const st = this.billStatus(b);
    return { id: b.id, category: b.category, item: b.item_name, customer: b.customer, customer_name: b.customer_name, amount: b.amount, fee: b.fee, status: b.status, token: b.token, units: b.units,
      status_message: st.message, resolve_by: st.resolve_by ? new Date(st.resolve_by).toISOString() : null, created_at: new Date(b.created_at).toISOString() };
  }

  // An auto-collection landed in the wallet: apply it straight away instead of waiting for the next due check.
  async afterCollection(purpose, ref, userId) {
    if (purpose === 'loan') {
      const l = this.db.one("SELECT * FROM loans WHERE id = ? AND status IN ('active','overdue')", ref); if (!l) return;
      const due = JSON.parse(l.installments).filter(i => !i.paid_at && i.due_at <= now()).reduce((s, i) => s + i.principal + i.interest - i.paid_principal - i.paid_interest, 0);
      const amt = Math.min(due, Math.max(0, this.ledger.balance(`wallet:${l.user_id}:NGN`)));
      if (amt) this.db.tx(() => this.applyRepayment(l, l.user_id, amt, true));
    } else if (purpose === 'ajo') {
      const [cid] = String(ref).split(':');
      const c = this.db.one("SELECT * FROM ajo_circles WHERE id = ? AND status = 'active'", cid); if (!c) return;
      if (!this.db.one('SELECT 1 FROM ajo_contributions WHERE circle_id = ? AND cycle = ? AND user_id = ?', cid, c.cycle, userId)) {
        try { this.contribute(this.user(userId), cid, null, true); } catch (e) { this.ctx.log('ajo after collection', e.message); }
      }
    }
  }

  // ======================= worker =======================
  async tick() {
    // expire agent codes (cash-out holds go back to the customer)
    for (const row of this.db.all("SELECT * FROM agent_codes WHERE status = 'pending' AND expires_at < ?", now())) this.db.tx(() => this.voidCode(row, 'expired'));
    // loan auto-debit on due instalments, from whatever the wallet holds
    for (const l of this.db.all("SELECT * FROM loans WHERE status IN ('active','overdue')")) {
      const due = JSON.parse(l.installments).filter(i => !i.paid_at && i.due_at <= now()).reduce((s, i) => s + i.principal + i.interest - i.paid_principal - i.paid_interest, 0);
      if (!due) continue;
      const bal = this.ledger.balance(`wallet:${l.user_id}:NGN`);
      const amt = Math.min(due, Math.max(0, bal));
      if (amt < due && this.collections) await this.collections.collect(l.user_id, due - amt, 'loan', l.id);
      this.db.tx(() => {
        if (amt) this.applyRepayment(l, l.user_id, amt, true);
        const fresh = this.db.one('SELECT * FROM loans WHERE id = ?', l.id);
        if (fresh.status === 'active' && JSON.parse(fresh.installments).some(i => !i.paid_at && i.due_at < now())) {
          this.db.run("UPDATE loans SET status = 'overdue' WHERE id = ?", l.id);
          this.core.notify(l.user_id, 'loan', 'Loan payment overdue', 'Add money so we can collect your instalment. We never charge hidden penalties.', l.id);
        }
      });
    }
    // Ajo auto-debit for members who have not paid by the due time
    for (const c of this.db.all("SELECT * FROM ajo_circles WHERE status = 'active' AND next_due_at <= ?", now())) {
      for (const m of this.members(c.id)) {
        if (this.db.one('SELECT 1 FROM ajo_contributions WHERE circle_id = ? AND cycle = ? AND user_id = ?', c.id, c.cycle, m.user_id)) continue;
        try { this.contribute(this.user(m.user_id), c.id, null, true); }
        catch (e) { if (e.code === 'no_consent') { this.core.notify(m.user_id, 'ajo', `${c.name}: your ${format(c.contribution, 'NGN')} is due`, 'Auto-debit is off, so nothing was taken. Open the circle and tap Pay.', c.id); continue; }
          if (e.code === 'insufficient_funds' && this.collections && await this.collections.collect(m.user_id, c.contribution - Math.max(0, this.ledger.balance(`wallet:${m.user_id}:NGN`)), 'ajo', `${c.id}:${c.cycle}`)) continue;
          if (e.code === 'insufficient_funds') this.core.notify(m.user_id, 'ajo', `${c.name}: contribution due`, `Add ${format(c.contribution, 'NGN')} so the round can pay out.`, c.id); }
      }
      const fresh = this.db.one('SELECT * FROM ajo_circles WHERE id = ?', c.id);
      if (fresh.status === 'active' && fresh.cycle === c.cycle) this.db.run('UPDATE ajo_circles SET next_due_at = ? WHERE id = ?', now() + 6 * 3600_000, c.id); // retry in 6h
    }
    // bills still waiting on the biller
    for (const b of this.db.all("SELECT * FROM bill_payments WHERE status = 'processing' AND settle_at <= ? LIMIT 20", now())) {
      try {
        const v = await this.billsProvider.verifyBill(b.provider_ref || b.id);
        if (v.status === 'successful') this.db.tx(() => { if (v.token) this.db.run('UPDATE bill_payments SET token = ?, units = COALESCE(?, units) WHERE id = ?', v.token, v.units || null, b.id); this.settleBill(b); });
        else if (v.status === 'failed' || (v.status === 'not_found' && now() - b.created_at > 15 * 60_000)) this.db.tx(() => this.reverseBill(b, 'Biller could not complete the payment'));
        // Still pending after a day: leave it processing for ops (money may have reached the biller); never refund blind.
        else if (now() - b.created_at > DAY) { this.db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', now() + 3600_000, b.id); this.ctx.log('bill still pending at biller', b.id); }
        else this.db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', now() + 60_000, b.id);
      } catch (e) { this.db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', now() + 60_000, b.id); }
      // Tell the user once if the biller is slow, instead of a silent "pending".
      const cur = this.db.one('SELECT * FROM bill_payments WHERE id = ?', b.id);
      if (cur.status === 'processing' && !cur.delayed_at && now() - cur.created_at >= (this.ctx.config.billDelayAfterMs ?? 10 * 60_000)) {
        this.db.run('UPDATE bill_payments SET delayed_at = ? WHERE id = ?', now(), b.id);
        this.core.notify(b.user_id, 'bill_delayed', 'Bill payment taking longer', `${b.item_name}: the biller has not confirmed yet. You will get it or a full refund by ${lagosTime(b.created_at + BILL_RESOLVE_MS)}.`, b.id);
      }
    }
    // Paid prepaid meters still missing a token: keep asking the biller for it.
    for (const b of this.db.all("SELECT * FROM bill_payments WHERE status = 'successful' AND token IS NULL AND item_code LIKE '%PREPAID%' AND settle_at IS NOT NULL AND settle_at <= ? LIMIT 20", now())) {
      try {
        const v = await this.billsProvider.verifyBill(b.provider_ref || b.id);
        if (v.token) {
          this.db.run('UPDATE bill_payments SET token = ?, units = COALESCE(?, units), settle_at = NULL, updated_at = ? WHERE id = ?', v.token, v.units || null, now(), b.id);
          this.core.notify(b.user_id, 'bill', 'Your meter token', `${b.item_name}: ${v.token}`, b.id);
        } else this.db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', now() + (now() - b.created_at > DAY ? 3600_000 : 60_000), b.id);
      } catch (e) { this.db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', now() + 60_000, b.id); }
    }
  }
}
const BILL_RESOLVE_MS = 24 * 3600_000;
const lagosTime = ms => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WAT';
const lagosDate = ms => ms ? new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric' }) : 'the day you joined';
module.exports = { Products, AGENT_LEVELS, LOAN_PRODUCTS, trueApr, haversineKm, sha256 };

'use strict';
// complaints.md #3 "Account locked, my money trapped, no reason given".
// When Howfar holds money it creates a visible hold: what is held, a plain reason the user can act on, exactly what
// would release it, and the time by which a person decides. Only the held amount is frozen; the rest of the wallet
// keeps working. Holds never release themselves on a timer (that would hand fraudsters a waiting game); a late
// decision escalates to a team lead and the user is told.
const { id, now } = require('./db');
const { MoneyError, format } = require('./money');

// User-facing reasons. Compliance signals (sanctions, mule patterns) map to a neutral "routine check" on purpose:
// telling a suspect exactly which rule fired is tipping-off, and it teaches fraudsters how to dodge it.
const REASONS = {
  new_device: { text: 'This transfer came soon after your account was opened on a new phone. We check this to protect you if a phone is stolen or a SIM is swapped.', self: true },
  new_account_large_amount: { text: 'This is a large transfer from a new account. We check these to stop fraud against new customers.', self: true },
  velocity: { text: 'There have been many transfers from your account in a short time. We check this in case someone else is using it.', self: true },
  large_amount: { text: 'This transfer is larger than usual, so a person checks it before it goes.', self: false },
  routine: { text: 'This transfer needs a routine compliance check by a person before it goes.', self: false }
};
const NEUTRAL = new Set(['sanctions_screening_hit', 'sanctioned_country', 'elevated_risk_country', 'device_shared', 'device_shared_by_many_accounts']);
function userReason(riskReasons = []) {
  const codes = riskReasons.map(r => r.code || r);
  if (codes.some(c => NEUTRAL.has(c))) return 'routine';            // never self-serve, never explained in detail
  if (codes.includes('new_device')) return 'new_device';
  if (codes.includes('new_account_large_amount')) return 'new_account_large_amount';
  if (codes.some(c => c.startsWith('velocity'))) return 'velocity';
  if (codes.some(c => c === 'large_amount' || c === 'elevated_amount')) return 'large_amount';
  return 'routine';
}
const lagosTime = ms => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WAT';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS holds (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, scope TEXT NOT NULL, ref_id TEXT NOT NULL, reason TEXT NOT NULL,
  amount INTEGER NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, decide_by INTEGER NOT NULL, escalated_at INTEGER,
  decided_at INTEGER, decided_by TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS holds_user ON holds(user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS holds_ref ON holds(scope, ref_id);`;

class Holds {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.core = ctx.core; this.db.exec(SCHEMA); }
  window() { return this.ctx.config?.holdDecideMs ?? 60 * 60_000; }

  openForTransfer(tr, riskReasons) {
    const reason = userReason(riskReasons), t = now();
    const hid = id('hold');
    this.db.run('INSERT OR IGNORE INTO holds (id, user_id, scope, ref_id, reason, amount, currency, status, decide_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      hid, tr.user_id, 'transfer', tr.id, reason, tr.amount, tr.currency, 'open', t + this.window(), t);
    this.core.notify(tr.user_id, 'hold', 'Transfer held for a check', `${format(tr.amount, tr.currency)} is held, the rest of your money is free to use. ${REASONS[reason].self ? 'You can release it yourself with a quick face check.' : `A person decides by ${lagosTime(t + this.window())}.`}`, tr.id);
    return this.forRef('transfer', tr.id);
  }
  forRef(scope, refId) { return this.db.one('SELECT * FROM holds WHERE scope = ? AND ref_id = ?', scope, refId); }
  close(scope, refId, status, by) {
    const h = this.db.one("SELECT * FROM holds WHERE scope = ? AND ref_id = ? AND status = 'open'", scope, refId);
    if (!h) return;
    this.db.run('UPDATE holds SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?', status, now(), by, h.id);
    // Declines already tell the customer (money back). A person's release must too, or the customer is left guessing.
    if (status === 'released' && !String(by).startsWith('self:')) this.core.notify(h.user_id, 'hold', 'Check passed', `Your held ${format(h.amount, h.currency)} was checked and released. It is on its way.`, h.ref_id);
  }
  open(user) { return this.db.all("SELECT * FROM holds WHERE user_id = ? AND status = 'open' ORDER BY created_at", user.id).map(h => this.view(h)); }
  view(h) {
    const r = REASONS[h.reason] || REASONS.routine;
    const late = h.status === 'open' && (h.escalated_at || now() > h.decide_by);
    return {
      id: h.id, scope: h.scope, ref_id: h.ref_id, status: h.status, amount: h.amount, currency: h.currency,
      reason: r.text, can_self_release: h.status === 'open' && r.self,
      next_step: h.status !== 'open' ? null : r.self
        ? 'Confirm it is you: enter your BVN or NIN and take a live selfie. If it matches the photo on your ID, the transfer goes straight away.'
        : 'Nothing to do. A person is checking it.',
      decide_by: new Date(h.decide_by).toISOString(),
      message: h.status === 'released' ? 'Checked and released.' : h.status === 'declined' ? `Declined after review. ${format(h.amount, h.currency)} is back in your wallet.`
        : late ? `We are late deciding, sorry. A team lead now has it. ${format(h.amount, h.currency)} is safe and the rest of your money works as normal.`
        : `${format(h.amount, h.currency)} is held until ${lagosTime(h.decide_by)} at the latest. The rest of your money works as normal.`,
      escalated: !!late
    };
  }

  // Self-serve release: the owner proves it is them by matching a live selfie to the photo behind the BVN/NIN
  // already linked to the account. A thief with the phone and PIN still cannot pass this.
  async selfRelease(user, holdId, { type, value, selfie_image } = {}, pin) {
    const h = this.db.one("SELECT * FROM holds WHERE id = ? AND user_id = ?", holdId, user.id);
    if (!h) throw new MoneyError('not_found', 'Hold not found', 404);
    if (h.status !== 'open') throw new MoneyError('hold_closed', 'This hold is already decided', 409);
    if (!REASONS[h.reason]?.self) throw new MoneyError('needs_person', 'A person needs to check this one. Nothing to do on your side.', 403);
    this.core.checkPin(user, pin);
    const u = this.db.one('SELECT * FROM users WHERE id = ?', user.id);
    if (!u.identity_hash) throw new MoneyError('no_identity', 'Your account has no BVN or NIN linked yet, so a person will check this one.', 403);
    if (!['nin', 'bvn'].includes(type)) throw new MoneyError('invalid_type', 'Choose BVN or NIN');
    const v = String(value || '').replace(/\D/g, '');
    if (v.length !== 11) throw new MoneyError('invalid_identity', `${type.toUpperCase()} is 11 digits`);
    if (!selfie_image) throw new MoneyError('invalid_selfie', 'Take a live selfie');
    this.core.kycAttempt(user);
    const fail = (reason, msg) => { this.core.audit(user.id, 'identity.verify', 'hold_release', { status: 'rejected', reason, hold: h.id }); throw new MoneyError('release_failed', msg, 403); };
    if (require('node:crypto').createHash('sha256').update(type + '|' + v + '|' + this.ctx.config.identityPepper).digest('hex') !== u.identity_hash)
      fail('identity_mismatch', 'That does not match the BVN or NIN on your account. A person will check the transfer instead.');
    const live = await this.core.checkLiveness(user, selfie_image);
    if (live.decision !== 'passed') fail('liveness_' + live.decision, 'We could not confirm a live selfie. Try again in good light, or wait for a person to check it.');
    let r;
    try { r = await this.ctx.providers.identity.identity({ type, value: v, selfie: true, selfie_image: String(selfie_image).replace(/^data:image\/\w+;base64,/, '') }); }
    catch (e) { throw new MoneyError('identity_unavailable', 'Face check is unavailable right now. A person will check the transfer.', 503); }
    if (r.status !== 'verified' || r.selfie_passed === false || (r.confidence != null && r.confidence < 80)) fail('face_mismatch', 'Your selfie did not match the photo on your ID. A person will check the transfer instead.');
    this.core.audit(user.id, 'identity.verify', 'hold_release', { status: 'verified', hold: h.id, confidence: r.confidence ?? null, liveness: live.probability });
    this.core.audit(user.id, 'hold.self_release', h.id, {});
    if (h.scope === 'transfer') await this.ctx.payments.reviewDecision(h.ref_id, 'approve', 'self:' + user.id);
    return this.view(this.db.one('SELECT * FROM holds WHERE id = ?', h.id));
  }

  // Staff view. Carries the internal risk codes the customer never sees, and a masked phone only.
  queue() {
    return this.db.all("SELECT * FROM holds WHERE status = 'open' ORDER BY decide_by").map(h => this.forOps(h));
  }
  forOps(h) {
    const u = this.db.one('SELECT id, name, phone, tier, created_at FROM users WHERE id = ?', h.user_id) || {};
    const phone = String(u.phone || '');
    const t = h.scope === 'transfer' ? this.db.one('SELECT * FROM transfers WHERE id = ?', h.ref_id) : null;
    const c = this.db.one("SELECT id, number FROM support_cases WHERE ref_kind = ? AND ref_id = ? AND status != 'resolved' ORDER BY created_at DESC LIMIT 1", h.scope, h.ref_id);
    return {
      ...this.view(h), user_id: h.user_id, internal_reason: h.reason, decided_by: h.decided_by || null,
      user: { name: u.name || null, phone: phone ? phone.slice(0, 4) + '****' + phone.slice(-3) : null, tier: u.tier, joined: u.created_at ? new Date(u.created_at).toISOString() : null },
      transfer: t ? { ...this.ctx.payments.presentTransfer(t), risk_score: t.risk_score, risk_reasons: JSON.parse(t.risk_reasons || '[]') } : null,
      support_case: c || null
    };
  }
  // A named person decides. Release sends the money; decline returns it. Both are recorded against that person.
  async decide(holdId, { decision, agent, note } = {}) {
    const h = this.db.one('SELECT * FROM holds WHERE id = ?', holdId);
    if (!h) throw new MoneyError('not_found', 'Hold not found', 404);
    if (h.status !== 'open') throw new MoneyError('hold_closed', 'Someone already decided this hold', 409);
    if (!['release', 'decline'].includes(decision)) throw new MoneyError('invalid_decision', 'Choose release or decline');
    const who = String(agent || '').trim().slice(0, 60);
    if (!who) throw new MoneyError('invalid_agent', 'Sign the decision with your name');
    const why = String(note || '').trim().slice(0, 500);
    if (decision === 'decline' && why.length < 5) throw new MoneyError('invalid_note', 'Write why you are declining. It stays internal.');
    this.core.audit('ops:' + who, 'hold.' + decision, h.id, { note: why || null, ref: h.ref_id });
    if (h.scope === 'transfer') await this.ctx.payments.reviewDecision(h.ref_id, decision === 'release' ? 'approve' : 'reject', 'ops:' + who);
    return this.forOps(this.db.one('SELECT * FROM holds WHERE id = ?', h.id));
  }
  tick() {
    for (const h of this.db.all("SELECT * FROM holds WHERE status = 'open' AND escalated_at IS NULL AND decide_by <= ? LIMIT 50", now())) {
      this.db.run('UPDATE holds SET escalated_at = ? WHERE id = ?', now(), h.id);
      this.core.notify(h.user_id, 'hold', 'Sorry, we are late', `Your held ${format(h.amount, h.currency)} is now with a team lead. The rest of your money works as normal.`, h.ref_id);
      this.ctx.log('hold overdue, escalated', h.id);
    }
  }
}
module.exports = { Holds, userReason, REASONS };

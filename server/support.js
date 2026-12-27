'use strict';
// complaints.md #1 "Support never answers": every request gets a case number, a named owner and a promised reply time
// the moment it is sent, and stays attached to the transaction it is about until it is closed.
const crypto = require('node:crypto');
const { id, now } = require('./db');
const { MoneyError } = require('./money');

const TOPICS = {
  money_missing: { label: 'Money debited but not received', money: true },
  account_locked: { label: 'My account or money is held', money: true },
  login: { label: "I can't get into my account", money: true },
  charge: { label: "A charge I don't understand", money: true },
  other: { label: 'Something else', money: false }
};
const REF_KINDS = { transfer: 'transfers', bill: 'bill_payments', charge: 'charges', txn: 'transactions' };
const MAX_OPEN = 5, MAX_BODY = 2000, ALERT_GAP = 5 * 60_000;
const lagosTime = ms => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WAT';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS support_cases (id TEXT PRIMARY KEY, number TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL, topic TEXT NOT NULL,
  ref_kind TEXT, ref_id TEXT, status TEXT NOT NULL, owner TEXT, reply_by INTEGER NOT NULL, first_reply_at INTEGER, overdue_at INTEGER,
  resolved_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS support_cases_user ON support_cases(user_id, status);
CREATE TABLE IF NOT EXISTS support_messages (id TEXT PRIMARY KEY, case_id TEXT NOT NULL, author TEXT NOT NULL, author_name TEXT, body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS support_messages_case ON support_messages(case_id, created_at);`;

class Support {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.core = ctx.core; this.db.exec(SCHEMA); this.waiting = 0; this.alertedAt = 0; }
  // ---- texts ----
  get alertsOn() { return this.ctx.notifier?.name !== 'none' && !!this.ctx.config.supportAlertPhones?.length; }
  text(to, msg) { this.ctx.notifier.sendText(to, msg).catch(e => this.ctx.log('support sms failed', e.message)); }
  // Texts the people on duty. Never says who the customer is or what they wrote: that stays behind the staff sign-in.
  alertTeam(msg) { if (this.alertsOn) for (const p of this.ctx.config.supportAlertPhones) this.text(p, `Howfar support: ${msg} Open ${this.ctx.config.publicUrl}/staff/`); }
  // At most one text in 5 minutes for new requests, so a busy hour or a prankster cannot run up the SMS bill.
  flushAlerts(t = now()) {
    if (!this.waiting || t - this.alertedAt < ALERT_GAP) return;
    const n = this.waiting; this.waiting = 0; this.alertedAt = t;
    const next = this.db.one("SELECT number, topic, reply_by FROM support_cases WHERE status = 'open' ORDER BY reply_by LIMIT 1");
    if (next) this.alertTeam(`${n === 1 ? 'a customer is' : n + ' customers are'} waiting. First: ${next.number}, ${TOPICS[next.topic]?.label}, reply by ${lagosTime(next.reply_by)}.`);
  }
  // A reply nobody sees is no reply. Someone who has the app open right now sees it there, so they get no text.
  textCustomer(c, who, resolved) {
    if (this.ctx.notifier?.name === 'none') return;
    const u = this.db.one('SELECT phone, email FROM users WHERE id = ?', c.user_id);
    if (!u?.phone || !this.core.canText(u)) return;
    if (this.db.one('SELECT MAX(last_seen) t FROM devices WHERE user_id = ? AND revoked_at IS NULL', c.user_id)?.t > now() - 2 * 60_000) return;
    this.text(u.phone, `Howfar: ${who.slice(0, 40)} ${resolved ? 'closed' : 'replied to'} your request ${c.number}. Open the Howfar app and tap Help to read it. We never ask for your PIN or code.`);
  }
  replyWindow(topic) {
    const c = this.ctx.config || {};
    return TOPICS[topic].money ? (c.supportReplyMoneyMs ?? 2 * 3600_000) : (c.supportReplyOtherMs ?? 8 * 3600_000);
  }
  topics() { return Object.entries(TOPICS).map(([k, v]) => ({ id: k, label: v.label })); }

  open(user, { topic = 'other', message, ref_kind, ref_id } = {}) {
    if (!TOPICS[topic]) throw new MoneyError('invalid_topic', 'Choose what your request is about');
    const body = String(message || '').trim();
    if (body.length < 5) throw new MoneyError('invalid_message', 'Tell us what happened in a few words');
    if (body.length > MAX_BODY) throw new MoneyError('invalid_message', `Keep it under ${MAX_BODY} characters`);
    let ref = null;
    if (ref_kind || ref_id) {
      if (!REF_KINDS[ref_kind] || !ref_id) throw new MoneyError('invalid_ref', 'Unknown transaction');
      ref = this.db.one(`SELECT * FROM ${REF_KINDS[ref_kind]} WHERE id = ? AND user_id = ?`, String(ref_id), user.id);
      if (!ref) throw new MoneyError('not_found', 'Transaction not found', 404);
      // One open case per transaction: a second tap adds to the same case instead of starting over.
      const existing = this.db.one("SELECT * FROM support_cases WHERE user_id = ? AND ref_kind = ? AND ref_id = ? AND status != 'resolved'", user.id, ref_kind, ref.id);
      if (existing) { this.addMessage(existing, 'user', user.name || 'You', body); return this.view(this.get(existing.id)); }
    }
    if (this.db.one("SELECT COUNT(*) c FROM support_cases WHERE user_id = ? AND status != 'resolved'", user.id).c >= MAX_OPEN)
      throw new MoneyError('too_many_cases', 'You already have 5 open requests. Add to one of those and we will answer there.', 429);
    const t = now(), cid = id('case');
    const number = 'HF-' + crypto.randomInt(100000, 999999);
    const replyBy = t + this.replyWindow(topic);
    this.db.tx(() => {
      this.db.run('INSERT INTO support_cases (id, number, user_id, topic, ref_kind, ref_id, status, owner, reply_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        cid, number, user.id, topic, ref ? ref_kind : null, ref ? ref.id : null, 'open', 'Howfar Support', replyBy, t, t);
      this.addMessage({ id: cid }, 'user', user.name || 'You', body, t);
      // An honest automatic acknowledgement, signed as the system, never dressed up as a person.
      this.addMessage({ id: cid }, 'system', 'Howfar', `We have your request ${number}. A person from Howfar Support will reply here by ${lagosTime(replyBy)}.` +
        (ref ? ' We have attached the transaction, so you do not need to send screenshots or account details.' : '') + ' Never share your PIN or OTP with anyone, including us.', t + 1);
    });
    this.core.notify(user.id, 'support', `Request ${number} received`, `A person will reply by ${lagosTime(replyBy)}.`, cid);
    this.waiting++; this.flushAlerts();
    return this.view(this.get(cid));
  }
  addMessage(c, author, name, body, at = now()) {
    this.db.run('INSERT INTO support_messages (id, case_id, author, author_name, body, created_at) VALUES (?,?,?,?,?,?)', id('msg'), c.id, author, name, body, at);
    if (author === 'user' && c.status === 'waiting_on_customer') {
      // Their turn is over and ours starts, with a new deadline that can be missed (and flagged) again.
      this.db.run("UPDATE support_cases SET status = 'open', reply_by = ?, overdue_at = NULL, updated_at = ? WHERE id = ?", at + this.replyWindow(c.topic), at, c.id);
      this.waiting++; this.flushAlerts();
    }
    else this.db.run('UPDATE support_cases SET updated_at = ? WHERE id = ?', at, c.id);
  }
  get(caseId) { return this.db.one('SELECT * FROM support_cases WHERE id = ?', caseId); }
  mine(user, caseId) {
    const c = this.db.one('SELECT * FROM support_cases WHERE id = ? AND user_id = ?', caseId, user.id);
    if (!c) throw new MoneyError('not_found', 'Request not found', 404);
    return c;
  }
  list(user) { return this.db.all('SELECT * FROM support_cases WHERE user_id = ? ORDER BY updated_at DESC LIMIT 30', user.id).map(c => this.view(c, false)); }
  reply(user, caseId, message) {
    const c = this.mine(user, caseId);
    const body = String(message || '').trim();
    if (!body) throw new MoneyError('invalid_message', 'Write a message');
    if (body.length > MAX_BODY) throw new MoneyError('invalid_message', `Keep it under ${MAX_BODY} characters`);
    if (c.status === 'resolved') throw new MoneyError('case_closed', 'This request is closed. Start a new one if you still need help.', 409);
    this.addMessage(c, 'user', user.name || 'You', body);
    return this.view(this.get(caseId));
  }

  // ---- ops ----
  queue({ status } = {}) {
    const rows = status === 'all' ? this.db.all('SELECT * FROM support_cases ORDER BY reply_by LIMIT 200')
      : this.db.all("SELECT * FROM support_cases WHERE status = 'open' ORDER BY reply_by LIMIT 200");
    return rows.map(c => ({ ...this.view(c, false), user_id: c.user_id }));
  }
  // Staff view of one case: the conversation plus the facts of the transaction, so staff never ask for screenshots.
  caseForOps(caseId) {
    const c = this.get(caseId);
    if (!c) throw new MoneyError('not_found', 'Request not found', 404);
    const u = this.db.one('SELECT id, name, phone, tier FROM users WHERE id = ?', c.user_id) || {};
    let transaction = null;
    if (c.ref_kind === 'transfer') { const t = this.db.one('SELECT * FROM transfers WHERE id = ?', c.ref_id); if (t) transaction = { type: 'transfer', ...this.ctx.payments.presentTransfer(t) }; }
    else if (c.ref_kind === 'bill') { const b = this.db.one('SELECT * FROM bill_payments WHERE id = ?', c.ref_id); if (b) transaction = { type: 'bill', ...this.ctx.products.billView(b), provider_ref: b.provider_ref }; }
    else if (c.ref_kind === 'txn') { const it = this.ctx.payments.activityItem(c.user_id, c.ref_id); if (it) transaction = { ...it, type: 'txn', kind: it.type, total_debit: it.amount }; }
    else if (c.ref_kind === 'charge') { const ch = this.db.one('SELECT * FROM charges WHERE id = ?', c.ref_id); if (ch) transaction = { type: 'charge', ...this.ctx.payments.presentCharge(ch) }; }
    const phone = String(u.phone || '');
    return { ...this.view(c), user: { id: u.id, name: u.name, phone: phone ? phone.slice(0, 4) + '****' + phone.slice(-3) : null, tier: u.tier }, transaction };
  }
  agentReply(caseId, { body, agent, resolve = false } = {}) {
    const c = this.get(caseId);
    if (!c) throw new MoneyError('not_found', 'Request not found', 404);
    const text = String(body || '').trim(), who = String(agent || '').trim();
    if (!text) throw new MoneyError('invalid_message', 'Write a reply');
    if (!who) throw new MoneyError('invalid_agent', 'Sign the reply with your name');
    const t = now();
    this.db.tx(() => {
      this.db.run('INSERT INTO support_messages (id, case_id, author, author_name, body, created_at) VALUES (?,?,?,?,?,?)', id('msg'), c.id, 'agent', who, text, t);
      this.db.run('UPDATE support_cases SET status = ?, owner = ?, first_reply_at = COALESCE(first_reply_at, ?), resolved_at = ?, updated_at = ? WHERE id = ?',
        resolve ? 'resolved' : 'waiting_on_customer', who, t, resolve ? t : null, t, c.id);
    });
    this.core.audit('ops:' + who, resolve ? 'support.resolve' : 'support.reply', c.id, {});
    this.core.notify(c.user_id, 'support', resolve ? `Request ${c.number} resolved` : `Reply on ${c.number}`, text.slice(0, 140), c.id);
    this.textCustomer(c, who, resolve);
    return this.view(this.get(c.id));
  }
  // Worker: flag cases nobody answered in time, once, and tell the user plainly.
  tick() {
    this.flushAlerts();
    const late = [];
    for (const c of this.db.all("SELECT * FROM support_cases WHERE status = 'open' AND overdue_at IS NULL AND reply_by <= ? LIMIT 50", now())) {
      const t = now();
      this.db.run('UPDATE support_cases SET overdue_at = ?, updated_at = ? WHERE id = ?', t, t, c.id);
      this.db.run('INSERT INTO support_messages (id, case_id, author, author_name, body, created_at) VALUES (?,?,?,?,?,?)', id('msg'), c.id, 'system', 'Howfar',
        'We are late replying, sorry. Your request is now at the front of the queue' + (this.alertsOn ? ' and we have texted the team again.' : '.'), t);
      late.push(c.number);
      this.ctx.log('support case overdue', c.number);
    }
    if (late.length) this.alertTeam(`LATE. ${late.slice(0, 3).join(', ')}${late.length > 3 ? ` and ${late.length - 3} more` : ''} passed the promised reply time.`);
  }
  stats() {
    const r = this.db.one("SELECT COUNT(*) total, SUM(CASE WHEN first_reply_at IS NOT NULL AND first_reply_at <= reply_by THEN 1 ELSE 0 END) on_time, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) open, SUM(CASE WHEN status = 'open' AND overdue_at IS NOT NULL THEN 1 ELSE 0 END) overdue FROM support_cases");
    return { total: r.total, answered_on_time: r.on_time || 0, open: r.open || 0, overdue: r.overdue || 0 };
  }

  view(c, withMessages = true) {
    const ref = c.ref_kind && c.ref_id ? { kind: c.ref_kind, id: c.ref_id } : null;
    const promise = c.status === 'resolved' ? 'Resolved.'
      : c.status === 'waiting_on_customer' ? `${c.owner} replied. Reply here if you still need help.`
      : c.overdue_at ? 'We are late replying, sorry. Your request is at the front of the queue.'
      : `A person will reply by ${lagosTime(c.reply_by)}.`;
    const out = { id: c.id, number: c.number, topic: c.topic, topic_label: TOPICS[c.topic]?.label, status: c.status, owner: c.owner, ref,
      reply_by: new Date(c.reply_by).toISOString(), overdue: !!c.overdue_at && c.status === 'open', promise,
      created_at: new Date(c.created_at).toISOString(), updated_at: new Date(c.updated_at).toISOString() };
    if (withMessages) out.messages = this.db.all('SELECT author, author_name, body, created_at FROM support_messages WHERE case_id = ? ORDER BY created_at', c.id)
      .map(m => ({ author: m.author, name: m.author_name, body: m.body, at: new Date(m.created_at).toISOString() }));
    return out;
  }
}
module.exports = { Support, TOPICS };

'use strict';
// Bills-only mode (LAUNCH_MODE=bills): airtime and bills paid one purchase at a time. The customer pays on the payment
// provider's page, we buy from the biller, and a purchase that fails is refunded to the card or bank it was paid from.
// No customer balance is ever held: money sits in in_flight until delivered, or in refunds_due until it is sent back.
//   awaiting_payment -> processing -> successful | reversed (refund_status: due -> pending -> processed)
//   awaiting_payment -> canceled   (never paid)
const { id, now } = require('./db');
const { MoneyError, format } = require('./money');
const { TIERS } = require('./core');

const HOUR = 3600_000;
class Orders {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.ledger = ctx.ledger; }
  get(bid) { return this.db.one('SELECT * FROM bill_payments WHERE id = ?', bid); }

  async create(user, { category, item_code, customer, amount }, idemKey = null) {
    const P = this.ctx.products;
    const item = await P.findItem(category, item_code);
    const amt = P.billAmount(item, amount);
    const v = await this.ctx.providers.bills.validateBill(item, String(customer || '').trim());
    if (!v.valid) throw new MoneyError('invalid_customer', v.reason || 'Customer not found');
    // From here to the insert nothing awaits, so a double tap finds the first order instead of making a second.
    if (idemKey) { const prev = this.db.one('SELECT * FROM bill_payments WHERE user_id = ? AND idem_key = ?', user.id, idemKey); if (prev) return this.view(prev); }
    this.assertWithinLimit(user, amt + item.fee);
    const bid = id('bill'), chgId = id('chg'), t = now(), funding = this.ctx.providers.funding;
    this.db.tx(() => {
      this.db.run('INSERT INTO bill_payments (id, user_id, category, biller_code, item_code, item_name, customer, customer_name, amount, fee, status, charge_id, idem_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        bid, user.id, category, item.biller_code, item.item_code, item.name, v.customer, v.customer_name || null, amt, item.fee, 'awaiting_payment', chgId, idemKey, t, t);
      this.db.run('INSERT INTO charges (id, user_id, method, currency, amount, fee, status, provider, purpose, purpose_ref, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        chgId, user.id, 'checkout', 'NGN', amt + item.fee, 0, 'pending', funding.name, 'bill', bid, t, t);
    });
    try {
      const p = await funding.fund({ ref: chgId, amount: amt + item.fee, currency: 'NGN', customer: user, order: bid });
      this.db.run('UPDATE charges SET provider_ref = ?, settle_at = ? WHERE id = ?', p.provider_ref, now() + funding.delayFor(5), chgId);
      this.db.run('UPDATE bill_payments SET checkout_url = ? WHERE id = ?', p.next_action?.url || null, bid);
    } catch (e) {
      this.ctx.log('order checkout failed', bid, e.message);
      this.db.run("UPDATE charges SET status = 'failed' WHERE id = ?", chgId);
      this.db.run("UPDATE bill_payments SET status = 'canceled', updated_at = ? WHERE id = ?", now(), bid);
      throw new MoneyError('provider_unavailable', 'We could not open the payment page. Nothing was charged. Try again shortly.', 503);
    }
    return this.view(this.get(bid));
  }

  // Airtime is a favourite way to cash out stolen cards, so purchases are capped per person per day.
  assertWithinLimit(user, total) {
    const max = TIERS[user.tier].daily;
    const used = this.db.one(`SELECT COALESCE(SUM(amount + fee), 0) s FROM bill_payments WHERE user_id = ? AND created_at > ?
      AND (status IN ('processing','successful') OR (status = 'awaiting_payment' AND created_at > ?))`, user.id, now() - 24 * HOUR, now() - 15 * 60_000).s;
    if (used + total > max) throw new MoneyError('limit_daily', `You can buy up to ${format(max, 'NGN')} a day. You have ${format(Math.max(0, max - used), 'NGN')} left today.`, 403, { limit_ngn: max });
  }

  // Called inside the transaction that marks a verified charge as paid. The money goes to the purchase, never to a wallet.
  postPaid(chg, settlementAccount) {
    const b = this.get(chg.purpose_ref);
    const t = this.ledger.post({ type: 'BILL', userId: b.user_id, ref: b.id, idempotencyKey: 'fund:' + chg.id, status: 'PENDING', meta: { description: b.item_name, paid_by: 'checkout' }, entries: [
      { account: settlementAccount, dir: 'D', amount: chg.amount, currency: 'NGN' },
      { account: this.ledger.sys('in_flight', 'NGN'), dir: 'C', amount: b.amount, currency: 'NGN' },
      ...(b.fee ? [{ account: this.ledger.sys('fees', 'NGN'), dir: 'C', amount: b.fee, currency: 'NGN' }] : [])] });
    // Paid orders are timed from the payment, not from when the page was opened: the biller's reference must carry today's date.
    this.db.run("UPDATE bill_payments SET status = 'processing', txn_id = ?, created_at = ?, updated_at = ? WHERE id = ?", t.id, now(), now(), b.id);
    return t;
  }

  // ---------- refunds: back to the card or bank the customer paid from ----------
  // The debt to the customer is on the ledger before the provider is asked, so a crash can never lose a refund.
  reverse(b, reason) {
    const total = b.amount + b.fee;
    this.ledger.post({ type: 'BILL_REVERSAL', userId: b.user_id, ref: b.id, idempotencyKey: 'billrev:' + b.id, meta: { reason }, entries: [
      { account: this.ledger.sys('in_flight', 'NGN'), dir: 'D', amount: b.amount, currency: 'NGN' },
      ...(b.fee ? [{ account: this.ledger.sys('fees', 'NGN'), dir: 'D', amount: b.fee, currency: 'NGN' }] : []),
      { account: this.ledger.sys('refunds_due', 'NGN'), dir: 'C', amount: total, currency: 'NGN' }] });
    this.db.run("UPDATE bill_payments SET status = 'reversed', refund_status = 'due', refund_at = ?, updated_at = ? WHERE id = ?", now(), now(), b.id);
    this.db.run("UPDATE transactions SET status = 'REVERSED' WHERE id = ?", b.txn_id);
    this.ctx.core.notify(b.user_id, 'bill', 'We are refunding you', `${reason}. ${format(total, 'NGN')} is going back to the card or bank you paid with.`, b.id);
  }
  async refund(bid) {
    const b = this.get(bid);
    if (!b || !['due', 'pending', 'needs_attention'].includes(b.refund_status)) return;
    const chg = this.db.one('SELECT * FROM charges WHERE id = ?', b.charge_id);
    const prov = this.ctx.payments.verifierFor(chg), reference = 'rf_' + b.id;
    this.db.run('UPDATE bill_payments SET refund_at = ? WHERE id = ?', now() + (b.refund_status === 'due' ? 10 * 60_000 : 6 * HOUR), b.id);
    let r;
    try { r = b.refund_status === 'due' ? await prov.refund({ reference, chargeRef: chg.provider_ref || chg.id, amount: chg.amount }) : await prov.verifyRefund(reference); }
    catch (e) { this.ctx.log('refund not accepted yet', b.id, e.message); return; }      // e.g. provider balance too low: tried again, listed for staff
    this.db.tx(() => {
      if (this.get(bid).refund_status === 'processed') return;
      if (r.status === 'processed') this.ledger.post({ type: 'BILL_REFUND', userId: b.user_id, ref: b.id, idempotencyKey: 'billrefund:' + b.id, entries: [
        { account: this.ledger.sys('refunds_due', 'NGN'), dir: 'D', amount: chg.amount, currency: 'NGN' },
        { account: this.ledger.sys('settlement:' + prov.name.toUpperCase(), 'NGN'), dir: 'C', amount: chg.amount, currency: 'NGN' }] });
      this.db.run('UPDATE bill_payments SET refund_status = ?, updated_at = ? WHERE id = ?', r.status, now(), b.id);
    });
    if (['failed', 'needs_attention'].includes(r.status) && r.status !== b.refund_status) this.ctx.log('refund needs a person', b.id, r.status);
  }
  nudgeRefund(reference) { this.db.run("UPDATE bill_payments SET refund_at = ? WHERE id = ? AND refund_status IN ('pending','needs_attention')", now(), String(reference).replace(/^rf_/, '')); }

  async tick() {
    this.db.run(`UPDATE bill_payments SET status = 'canceled', updated_at = ? WHERE status = 'awaiting_payment'
      AND charge_id IN (SELECT id FROM charges WHERE status IN ('failed','expired'))`, now());
    // Paid but not sent to the biller: the server stopped in between. provider_ref is written just before the biller is called.
    for (const b of this.db.all("SELECT id FROM bill_payments WHERE charge_id IS NOT NULL AND status = 'processing' AND provider_ref IS NULL AND updated_at < ? LIMIT 20", now() - 30_000)) await this.ctx.products.deliverBill(b.id);
    for (const b of this.db.all("SELECT id FROM bill_payments WHERE refund_status IN ('due','pending','needs_attention') AND refund_at <= ? LIMIT 20", now())) await this.refund(b.id);
  }

  // One plain sentence on where the money is (complaints.md #2). null: the usual bill wording applies.
  status(b) {
    const total = format(b.amount + b.fee, 'NGN');
    if (b.status === 'awaiting_payment') {
      const review = this.db.one('SELECT status FROM charges WHERE id = ?', b.charge_id)?.status === 'review';
      return review ? 'The amount paid does not match this order. A person is checking it and will reply in Help.' : `Waiting for your payment of ${total}.`;
    }
    if (b.status === 'canceled') return 'Not paid, so nothing was bought. If your bank did debit you, tap Get help.';
    if (b.status !== 'reversed') return null;
    return {
      processed: `Not completed. Your refund of ${total} has been sent to the card or bank you paid with. Banks can take up to 10 working days to show it.`,
      needs_attention: `Not completed. We need your bank details to return ${total}. Tap Get help and a person will sort it out.`,
      failed: `Not completed. Your refund of ${total} did not go through the first time. We still owe it to you and a person is on it.`
    }[b.refund_status] || `Not completed. Your refund of ${total} is on its way to the card or bank you paid with. Banks can take up to 10 working days to show it.`;
  }
  view(b) { return { ...this.ctx.products.billView(b), charge_id: b.charge_id, checkout_url: b.status === 'awaiting_payment' ? b.checkout_url : null, refund_status: b.refund_status }; }
  mine(user, bid) {
    const b = this.db.one('SELECT * FROM bill_payments WHERE id = ? AND user_id = ?', bid, user.id);
    if (!b) throw new MoneyError('not_found', 'Not found', 404);
    return b;
  }
  // Refunds a person has to look at.
  openRefunds() { return this.db.all("SELECT * FROM bill_payments WHERE refund_status IS NOT NULL AND refund_status != 'processed' ORDER BY updated_at").map(b => ({ ...this.view(b), user_id: b.user_id, refund_reference: 'rf_' + b.id })); }
}

// In bills-only mode everything not listed here is refused by the server, whatever the app shows. New endpoints start refused.
const OPEN_ROUTES = [/^\/v1\/(health|meta|activity|notifications(\/read)?|me|me\/close|me\/devices)$/, /^\/v1\/auth\//, /^\/v1\/charges\//, /^\/v1\/bills\/(orders|[a-z]+\/(items|validate)|orders\/[^/]+)$/,
  /^\/v1\/bills$/, /^\/v1\/callbacks\//, /^\/v1\/support\//, /^\/v1\/ops\//];
function allowedInBillsMode(method, path) { return OPEN_ROUTES.some(rx => rx.test(path)) && !(method === 'POST' && path === '/v1/bills'); }

module.exports = { Orders, allowedInBillsMode };

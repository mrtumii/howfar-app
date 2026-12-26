'use strict';
// Double-entry, append-only ledger. The only component allowed to change a balance.
// Balances are maintained in the same DB transaction as the entries, so reads never lag writes.
const { id, now } = require('./db');
const { MoneyError, assertCurrency } = require('./money');

const NORMAL_DEBIT = new Set(['ASSET', 'EXPENSE']);

// How a customer agreed to a wallet debit. pin: they entered their PIN for this payment. mandate: a standing consent
// they set up (auto-pay, loan auto-repay, Ajo) with its record id. card: they used their Howfar card at a merchant.
// hold: settling an amount they already approved with their PIN. user: an in-app move between their own pockets.
const CONSENT_KINDS = new Set(['pin', 'mandate', 'card', 'hold', 'user']);
class Ledger {
  constructor(db) { this.db = db; }

  ensureAccount(accountId, type, currency, { owner = null, name = null, allowNegative = false } = {}) {
    const a = this.db.one('SELECT * FROM accounts WHERE id = ?', accountId);
    if (a) return a;
    this.db.run('INSERT INTO accounts (id, type, currency, owner_id, name, allow_negative, created_at) VALUES (?,?,?,?,?,?,?)',
      accountId, type, assertCurrency(currency), owner, name, allowNegative ? 1 : 0, now());
    return this.db.one('SELECT * FROM accounts WHERE id = ?', accountId);
  }

  balanceOf(acc) {
    if (!acc) return 0;
    return NORMAL_DEBIT.has(acc.type) ? acc.debits - acc.credits : acc.credits - acc.debits;
  }
  balance(accountId) { return this.balanceOf(this.db.one('SELECT * FROM accounts WHERE id = ?', accountId)); }

  // System accounts are created lazily per currency.
  sys(kind, ccy) {
    const map = {
      fees: ['INCOME', 'Fee revenue'],
      fx: ['EQUITY', 'FX position'],            // per-currency treasury position used for conversions
      treasury: ['EQUITY', 'Treasury capital'],
      in_flight: ['SUSPENSE', 'Payouts in flight'],
      auth_hold: ['SUSPENSE', 'Card/wallet authorisation holds'],
      review: ['SUSPENSE', 'Held for review'],
      refunds_due: ['SUSPENSE', 'Refunds owed to customers'],
      agent_hold: ['SUSPENSE', 'Agent cash-out codes awaiting the counter'],
      interest: ['INCOME', 'Loan interest income']
    };
    if (kind.startsWith('settlement:')) return this.ensureAccount(`${kind}:${ccy}`, 'ASSET', ccy, { name: `Nostro ${kind.slice(11)} ${ccy}`, allowNegative: true }).id;
    const [type, name] = map[kind];
    return this.ensureAccount(`${kind}:${ccy}`, type, ccy, { name, allowNegative: true }).id;
  }
  wallet(userId, ccy) { return this.ensureAccount(`wallet:${userId}:${ccy}`, 'LIABILITY', ccy, { owner: userId, name: `Wallet ${ccy}` }).id; }

  /**
   * post({ type, entries: [{ account, dir: 'D'|'C', amount, currency }], idempotencyKey, userId, ref, meta, status })
   * Enforces: positive integer amounts, debits == credits per currency, no overdraft on non-negative accounts,
   * currency of entry == currency of account, and idempotency (replay returns the original transaction).
   */
  post({ type, entries, idempotencyKey = null, userId = null, ref = null, meta = null, status = 'SETTLED', consent = null }) {
    return this.db.tx(() => {
      if (idempotencyKey) {
        const prev = this.db.one('SELECT * FROM transactions WHERE idempotency_key = ?', idempotencyKey);
        if (prev) return { ...prev, replayed: true };
      }
      // complaints.md #5 "money deducted that I didn't approve". No money leaves a customer wallet without a recorded
      // reason the customer can see: their PIN now, a standing consent they gave, their card, or a hold they approved.
      if (entries?.some(e => e.dir === 'D' && String(e.account).startsWith('wallet:'))) {
        if (!consent || !CONSENT_KINDS.has(consent.kind)) throw new MoneyError('no_consent', `Refused: ${type} debits a customer wallet without a consent record`, 500);
      }
      if (!Array.isArray(entries) || entries.length < 2) throw new MoneyError('unbalanced', 'A transaction needs at least two entries', 500);
      const sums = {};
      for (const e of entries) {
        if (!Number.isSafeInteger(e.amount) || e.amount <= 0) throw new MoneyError('invalid_amount', 'Entry amounts must be positive integers', 500);
        if (e.dir !== 'D' && e.dir !== 'C') throw new MoneyError('bad_entry', 'Entry direction must be D or C', 500);
        sums[e.currency] = (sums[e.currency] || 0) + (e.dir === 'D' ? e.amount : -e.amount);
      }
      for (const [ccy, s] of Object.entries(sums)) if (s !== 0) throw new MoneyError('unbalanced', `Debits and credits differ in ${ccy} by ${s}`, 500);

      const txnId = id('txn');
      const t = now();
      this.db.run('INSERT INTO transactions (id, type, status, idempotency_key, user_id, ref, meta, created_at, consent) VALUES (?,?,?,?,?,?,?,?,?)',
        txnId, type, status, idempotencyKey, userId, ref, meta ? JSON.stringify(meta) : null, t, consent ? JSON.stringify(consent) : null);
      // Lock order by account id to keep behaviour deterministic.
      const sorted = [...entries].sort((a, b) => a.account.localeCompare(b.account));
      for (const e of sorted) {
        const acc = this.db.one('SELECT * FROM accounts WHERE id = ?', e.account);
        if (!acc) throw new MoneyError('no_account', `Account ${e.account} does not exist`, 500);
        if (acc.currency !== e.currency) throw new MoneyError('currency_mismatch', `Account ${e.account} is ${acc.currency}, entry is ${e.currency}`, 500);
        this.db.run('INSERT INTO entries (txn_id, account_id, direction, amount, currency, created_at) VALUES (?,?,?,?,?,?)', txnId, e.account, e.dir, e.amount, e.currency, t);
        this.db.run(e.dir === 'D' ? 'UPDATE accounts SET debits = debits + ? WHERE id = ?' : 'UPDATE accounts SET credits = credits + ? WHERE id = ?', e.amount, e.account);
      }
      for (const accId of new Set(entries.map(e => e.account))) {
        const acc = this.db.one('SELECT * FROM accounts WHERE id = ?', accId);
        if (!acc.allow_negative && this.balanceOf(acc) < 0) {
          throw new MoneyError('insufficient_funds', 'Insufficient funds', 402, { account: accId });
        }
      }
      return this.db.one('SELECT * FROM transactions WHERE id = ?', txnId);
    });
  }

  entriesFor(txnId) { return this.db.all('SELECT account_id, direction, amount, currency FROM entries WHERE txn_id = ? ORDER BY id', txnId); }

  // Trial balance: for every currency, total debits must equal total credits. Customer liabilities are reported against nostro assets.
  trialBalance() {
    const rows = this.db.all('SELECT currency, type, SUM(debits) d, SUM(credits) c FROM accounts GROUP BY currency, type');
    const out = {};
    for (const r of rows) {
      const o = out[r.currency] ||= { debits: 0, credits: 0, byType: {} };
      o.debits += r.d; o.credits += r.c;
      o.byType[r.type] = NORMAL_DEBIT.has(r.type) ? r.d - r.c : r.c - r.d;
    }
    for (const o of Object.values(out)) o.balanced = o.debits === o.credits;
    return out;
  }
}
module.exports = { Ledger };

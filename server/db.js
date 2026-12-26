'use strict';
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, phone TEXT UNIQUE, email TEXT UNIQUE, name TEXT, handle TEXT UNIQUE,
  country TEXT DEFAULT 'NG', tier INTEGER NOT NULL DEFAULT 1, pin_hash TEXT, pin_attempts INTEGER DEFAULT 0,
  pin_locked_until INTEGER DEFAULT 0, identity_hash TEXT, kyc_status TEXT DEFAULT 'none', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS otps (identifier TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER DEFAULT 0, sent_count INTEGER DEFAULT 1, window_start INTEGER);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('ASSET','LIABILITY','INCOME','EXPENSE','EQUITY','SUSPENSE')),
  currency TEXT NOT NULL, owner_id TEXT, name TEXT, allow_negative INTEGER DEFAULT 0,
  debits INTEGER NOT NULL DEFAULT 0, credits INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, status TEXT NOT NULL, idempotency_key TEXT UNIQUE,
  user_id TEXT, ref TEXT, meta TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, txn_id TEXT NOT NULL REFERENCES transactions(id), account_id TEXT NOT NULL REFERENCES accounts(id),
  direction TEXT NOT NULL CHECK (direction IN ('D','C')), amount INTEGER NOT NULL CHECK (amount > 0), currency TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS entries_account ON entries(account_id, created_at);
CREATE INDEX IF NOT EXISTS entries_txn ON entries(txn_id);
CREATE TABLE IF NOT EXISTS fx_quotes (
  id TEXT PRIMARY KEY, user_id TEXT, sell_ccy TEXT, buy_ccy TEXT, sell_amount INTEGER, buy_amount INTEGER,
  mid REAL, rate REAL, spread_bps INTEGER, rail TEXT, fee INTEGER, expires_at INTEGER, used_at INTEGER, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS beneficiaries (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT, country TEXT, currency TEXT, rail_hint TEXT, details TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, rail TEXT NOT NULL, status TEXT NOT NULL,
  source_ccy TEXT, dest_ccy TEXT, send_amount INTEGER, receive_amount INTEGER, fee INTEGER, fx_rate REAL, fx_quote_id TEXT,
  beneficiary TEXT, note TEXT, eta_seconds INTEGER, settle_at INTEGER, txn_id TEXT, provider_ref TEXT, provider_state TEXT, risk_score INTEGER, risk_reasons TEXT,
  failure_reason TEXT, timeline TEXT, created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS transfers_due ON transfers(status, settle_at);
CREATE TABLE IF NOT EXISTS charges (
  id TEXT PRIMARY KEY, user_id TEXT, method TEXT, currency TEXT, amount INTEGER, fee INTEGER, status TEXT,
  provider_ref TEXT, settle_at INTEGER, txn_id TEXT, created_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, title TEXT, body TEXT, ref TEXT, read_at INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS merchants (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE, name TEXT, settlement_ccy TEXT, auto_convert INTEGER DEFAULT 0,
  webhook_url TEXT, webhook_secret TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL, kind TEXT, prefix TEXT, key_hash TEXT UNIQUE, created_at INTEGER, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL,
  capture_method TEXT DEFAULT 'automatic', description TEXT, metadata TEXT, client_secret_hash TEXT,
  payer_user_id TEXT, payment_method TEXT, payer_currency TEXT, payer_amount INTEGER, fee INTEGER DEFAULT 0,
  amount_captured INTEGER DEFAULT 0, amount_refunded INTEGER DEFAULT 0, card_brand TEXT, card_last4 TEXT, provider_ref TEXT, settled INTEGER DEFAULT 0, link_id TEXT, last_error TEXT, txn_id TEXT,
  created_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS payment_links (id TEXT PRIMARY KEY, merchant_id TEXT, title TEXT, amount INTEGER, currency TEXT, active INTEGER DEFAULT 1, created_at INTEGER);
CREATE TABLE IF NOT EXISTS refunds (id TEXT PRIMARY KEY, intent_id TEXT, amount INTEGER, currency TEXT, reason TEXT, status TEXT, txn_id TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY, merchant_id TEXT, type TEXT, payload TEXT, status TEXT, attempts INTEGER DEFAULT 0,
  next_attempt_at INTEGER, last_error TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY, merchant_id TEXT, currency TEXT, gross INTEGER, fees INTEGER, net INTEGER, count INTEGER,
  payout_currency TEXT, payout_amount INTEGER, fx_rate REAL, status TEXT, txn_id TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS idempotency (scope TEXT, key TEXT, request_hash TEXT, status INTEGER, response TEXT, created_at INTEGER, PRIMARY KEY (scope, key));
CREATE TABLE IF NOT EXISTS vaults (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, currency TEXT, target INTEGER, apy_bps INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, user_id TEXT, currency TEXT, brand TEXT, last4 TEXT, exp TEXT, status TEXT, monthly_limit INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, user_id TEXT UNIQUE, business_name TEXT, address TEXT, lat REAL, lng REAL, level TEXT DEFAULT 'STARTER', status TEXT DEFAULT 'active', created_at INTEGER);
CREATE TABLE IF NOT EXISTS agent_codes (code_hash TEXT PRIMARY KEY, id TEXT UNIQUE, kind TEXT, user_id TEXT, agent_id TEXT, amount INTEGER, fee INTEGER, commission INTEGER, status TEXT, txn_id TEXT, expires_at INTEGER, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS loans (id TEXT PRIMARY KEY, user_id TEXT, principal INTEGER, interest INTEGER, term_days INTEGER, installments TEXT, status TEXT, purpose TEXT, score INTEGER, txn_id TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS ajo_circles (id TEXT PRIMARY KEY, owner_id TEXT, name TEXT, contribution INTEGER, frequency TEXT, size INTEGER, join_code TEXT UNIQUE, status TEXT, cycle INTEGER DEFAULT 0, next_due_at INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS ajo_members (circle_id TEXT, user_id TEXT, position INTEGER, joined_at INTEGER, PRIMARY KEY (circle_id, user_id));
CREATE TABLE IF NOT EXISTS ajo_contributions (circle_id TEXT, cycle INTEGER, user_id TEXT, amount INTEGER, txn_id TEXT, created_at INTEGER, PRIMARY KEY (circle_id, cycle, user_id));
CREATE TABLE IF NOT EXISTS ajo_payouts (circle_id TEXT, cycle INTEGER, user_id TEXT, amount INTEGER, txn_id TEXT, created_at INTEGER, PRIMARY KEY (circle_id, cycle));
CREATE TABLE IF NOT EXISTS bill_payments (id TEXT PRIMARY KEY, user_id TEXT, category TEXT, biller_code TEXT, item_code TEXT, item_name TEXT, customer TEXT, customer_name TEXT, amount INTEGER, fee INTEGER, status TEXT, provider_ref TEXT, token TEXT, units TEXT, txn_id TEXT, settle_at INTEGER, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS virtual_accounts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT, tx_ref TEXT UNIQUE, account_number TEXT, bank_name TEXT, account_name TEXT, currency TEXT, provider_ref TEXT, status TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS payment_methods (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT, provider TEXT, token TEXT, fingerprint TEXT UNIQUE, label TEXT, status TEXT, autocollect INTEGER DEFAULT 0, max_amount INTEGER, consent_at INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS collection_attempts (id TEXT PRIMARY KEY, user_id TEXT, purpose TEXT, ref TEXT, charge_id TEXT, amount INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS collection_attempts_ref ON collection_attempts(purpose, ref, created_at);
CREATE TABLE IF NOT EXISTS credit_reports (id TEXT PRIMARY KEY, user_id TEXT, provider TEXT, summary TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT, action TEXT, subject TEXT, detail TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, device_hash TEXT NOT NULL, user_id TEXT NOT NULL, label TEXT, first_seen INTEGER, last_seen INTEGER, revoked_at INTEGER, UNIQUE (device_hash, user_id));
CREATE INDEX IF NOT EXISTS devices_hash ON devices(device_hash);
CREATE TABLE IF NOT EXISTS kyc_documents (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, doc_type TEXT, doc_number_hash TEXT, status TEXT, reason TEXT, face_confidence REAL, liveness REAL, provider TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS kyc_documents_number ON kyc_documents(doc_number_hash);
`;

function open(file = process.env.HOWFAR_DB || 'howfar.db') {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Additive migrations for databases created by earlier versions.
  for (const [table, col] of [['charges', 'provider TEXT'], ['charges', 'save_method INTEGER DEFAULT 0'], ['charges', 'purpose TEXT'], ['charges', 'purpose_ref TEXT'],
    ['agents', 'rc_number TEXT'], ['agents', 'registered_name TEXT'], ['loans', 'bureau TEXT'], ['loans', 'consent_at INTEGER'],
    ['sessions', 'device_hash TEXT'], ['users', 'doc_status TEXT'], ['bill_payments', 'delayed_at INTEGER'], ['bill_payments', 'charge_id TEXT'], ['bill_payments', 'idem_key TEXT'], ['bill_payments', 'checkout_url TEXT'], ['bill_payments', 'refund_status TEXT'], ['bill_payments', 'refund_at INTEGER'], ['devices', 'new_phone_until INTEGER'], ['transactions', 'consent TEXT'], ['ajo_members', 'auto_debit_at INTEGER']]) {
    const name = col.split(' ')[0];
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`);
  }
  // Serialised write transactions. node:sqlite is synchronous, so a JS-level transaction is atomic per process.
  // Nested calls become savepoints, so a ledger posting inside a business operation is all-or-nothing.
  let depth = 0;
  db.tx = (fn) => {
    const sp = 'sp' + depth;
    db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : 'SAVEPOINT ' + sp);
    depth++;
    try {
      const r = fn();
      depth--;
      db.exec(depth === 0 ? 'COMMIT' : 'RELEASE ' + sp);
      return r;
    } catch (e) {
      depth--;
      try { db.exec(depth === 0 ? 'ROLLBACK' : 'ROLLBACK TO ' + sp + '; RELEASE ' + sp); } catch (_) {}
      throw e;
    }
  };
  db.one = (sql, ...p) => db.prepare(sql).get(...p);
  db.all = (sql, ...p) => db.prepare(sql).all(...p);
  db.run = (sql, ...p) => db.prepare(sql).run(...p);
  return db;
}

// Sortable ids: prefix + time + random (ULID-like).
function id(prefix) {
  return prefix + '_' + Date.now().toString(36) + crypto.randomBytes(6).toString('hex');
}
const now = () => Date.now();
module.exports = { open, id, now };

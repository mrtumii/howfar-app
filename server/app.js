'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { open } = require('./db');
const { Ledger } = require('./ledger');
const { FX } = require('./fx');
const { Risk } = require('./risk');
const { Core, TIERS, sha256 } = require('./core');
const { Payments, FUND_METHODS } = require('./payments');
const { Gateway } = require('./gateway');
const { Support } = require('./support');
const { Holds } = require('./holds');
const { Products } = require('./products');
const { Orders, allowedInBillsMode } = require('./orders');
const { Collections } = require('./collections');
const { RAILS, validateBeneficiary } = require('./rails');
const { buildProviders, missingConfig } = require('./providers');
const { buildNotifier } = require('./providers/sms');
const { MoneyError, CURRENCIES } = require('./money');

function loadConfig(env = process.env) {
  const stage = env.STAGE || 'sandbox';
  const sandbox = stage !== 'production';
  if (!sandbox && (!env.IDENTITY_HASH_PEPPER || !env.OPS_TOKEN)) throw new Error('Production needs IDENTITY_HASH_PEPPER and OPS_TOKEN set');
  // Demo stages (sandbox/beta) have a public demo login and a fixed OTP, so they must never hold live money keys.
  if (sandbox && /^sk_live_/.test(env.PAYSTACK_SECRET_KEY || '')) throw new Error(`STAGE=${stage} must use Paystack test keys (sk_test_…). Live keys need STAGE=production.`);
  if (sandbox && env.BILLS_PROVIDER === 'vtpass' && env.VTPASS_ENV === 'live') throw new Error(`STAGE=${stage} must use the VTpass sandbox (VTPASS_ENV=sandbox). The public demo login could spend a live VTpass wallet.`);
  const missing = missingConfig(env);
  if (missing.length) throw new Error('Missing provider configuration: ' + missing.join(', '));
  if (!sandbox && (env.PAYMENTS_PROVIDER || 'sandbox') === 'sandbox') throw new Error('STAGE=production needs PAYMENTS_PROVIDER=flutterwave or paystack (and IDENTITY_PROVIDER=dojah)');
  if (!sandbox && env.FUNDING_PROVIDER === 'sandbox') throw new Error('STAGE=production cannot use FUNDING_PROVIDER=sandbox');
  if (!sandbox && [env.PAYMENTS_PROVIDER, env.FUNDING_PROVIDER].includes('paystack') && /^sk_test_/.test(env.PAYSTACK_SECRET_KEY || '')) throw new Error('STAGE=production needs a live Paystack key (sk_live_…), not a test key');
  if (!sandbox && env.BILLS_PROVIDER === 'vtpass' && env.VTPASS_ENV !== 'live') throw new Error('STAGE=production with VTpass needs VTPASS_ENV=live, or customers pay real money for test bills');
  if (!sandbox && env.IDENTITY_PROVIDER === 'dojah' && env.DOJAH_ENV !== 'production') throw new Error('STAGE=production with Dojah needs DOJAH_ENV=production, or identity checks are only simulated');
  if (!sandbox && (env.SMS_PROVIDER || 'sandbox') === 'sandbox') throw new Error('STAGE=production needs SMS_PROVIDER=termii, or sign-in codes are never sent');
  // Regulated features stay off in production until the licence/partner reference that covers them is configured.
  // These are references to real approvals (licence numbers, partner agreements). The server cannot verify them; ops must.
  const on = (k) => env[k] !== 'false';
  const features = { agents: on('FEATURE_AGENT_CASHOUT'), loans: on('FEATURE_LOANS'), ajo: on('FEATURE_AJO'), bills: on('FEATURE_BILLS') };
  // LAUNCH_MODE=bills: airtime and bills paid per purchase. The wallet and everything built on it is switched off.
  if (env.LAUNCH_MODE && !['full', 'bills'].includes(env.LAUNCH_MODE)) throw new Error('LAUNCH_MODE must be full or bills');
  if (env.LAUNCH_MODE === 'bills') Object.assign(features, { wallet: false, agents: false, loans: false, ajo: false });
  const gaps = [];
  if (!sandbox) {
    if (features.bills && (env.BILLS_PROVIDER || 'sandbox') === 'sandbox') { features.bills = false; }
    if (!env.CBN_LICENCE_REF && !env.SPONSOR_BANK_REF) gaps.push('CBN_LICENCE_REF or SPONSOR_BANK_REF (who holds customer funds)');
    if (features.agents && !env.AGENT_BANKING_REF) { features.agents = false; gaps.push('AGENT_BANKING_REF (agents off)'); }
    if (features.loans && !(env.LENDER_NAME && env.FCCPC_REGISTRATION_REF)) { features.loans = false; gaps.push('LENDER_NAME + FCCPC_REGISTRATION_REF (loans off)'); }
    if (features.ajo && !env.AJO_CUSTODIAN_REF) { features.ajo = false; gaps.push('AJO_CUSTODIAN_REF (Ajo off)'); }
    if (gaps.length && gaps[0].startsWith('CBN')) throw new Error('Production needs ' + gaps[0]);
  }
  return {
    stage, sandbox,
    port: Number(env.PORT || 8080),
    publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 8080}`).replace(/\/$/, ''),
    // Demo stages with an SMS provider text real numbers a real code; only the demo accounts keep the fixed one.
    smsOtp: !sandbox || env.SMS_PROVIDER === 'termii',
    // Country prefixes that may receive an SMS. Codes to random foreign numbers are a known way to drain an SMS balance.
    smsPrefixes: (env.SMS_ALLOWED_PREFIXES || '234').split(',').map(s => s.trim().replace(/^\+/, '')).filter(Boolean),
    otpSandboxCode: env.OTP_SANDBOX_CODE || '123456',
    identityPepper: env.IDENTITY_HASH_PEPPER || 'sandbox-pepper-not-secret',
    opsToken: env.OPS_TOKEN || crypto.randomBytes(18).toString('base64url'),
    settlementDelayMs: Number(env.SETTLEMENT_DELAY_MS ?? 30_000),
    transferDelayAfterMs: Number(env.TRANSFER_DELAY_AFTER_MS ?? 15 * 60_000),
    supportReplyMoneyMs: Number(env.SUPPORT_REPLY_MONEY_MIN ?? 120) * 60_000,
    supportReplyOtherMs: Number(env.SUPPORT_REPLY_OTHER_MIN ?? 480) * 60_000,
    // Who is texted when a customer asks for help or a reply is late. Comma-separated, with country code.
    supportAlertPhones: (env.SUPPORT_ALERT_PHONES || '').split(',').map(s => s.replace(/[^\d]/g, '')).filter(Boolean).map(s => '+' + s),
    // complaints.md #3: a person decides on every held transfer within this window, or it escalates to a team lead.
    holdDecideMs: Number(env.HOLD_DECIDE_MIN ?? 60) * 60_000,
    // complaints.md #4: an unconfirmed new phone can send this much (kobo) for this many hours, or full limits after a selfie.
    newPhoneLimitNgn: Number(env.NEW_PHONE_LIMIT_NGN ?? 20_000) * 100,
    newPhoneHours: Number(env.NEW_PHONE_HOURS ?? 24),
    billDelayAfterMs: Number(env.BILL_DELAY_AFTER_MS ?? 10 * 60_000),
    transferResolveWithinMs: Number(env.TRANSFER_RESOLVE_WITHIN_MS ?? 24 * 3600_000),
    allowLocalWebhooks: env.ALLOW_LOCAL_WEBHOOKS === '1',
    seed: env.SEED !== '0',
    // Production never answers browsers from other sites unless CORS_ORIGINS names them.
    corsOrigins: (env.CORS_ORIGINS || (sandbox ? '*' : 'https://www.howfar.com.ng,https://howfar.com.ng,https://localhost,capacitor://localhost')).split(',').map(s => s.trim()).filter(Boolean),
    // Behind Cloudflare or nginx, the client IP comes from the proxy header; never trust it when exposed directly.
    trustProxy: env.TRUST_PROXY || '',
    // Sessions are bound to the device that signed in. On by default in production.
    requireDevice: env.REQUIRE_DEVICE === '1' || (!sandbox && env.REQUIRE_DEVICE !== '0'),
    livenessPass: Number(env.LIVENESS_PASS || 90),
    features, licenceGaps: gaps,
    licenceLine: env.LICENCE_LINE || (sandbox ? 'Sandbox demo. No real money moves.' : ''),
    lender: env.LENDER_NAME ? { name: env.LENDER_NAME, registration: env.FCCPC_REGISTRATION_REF || null } : { name: 'Sandbox Lender (demo)', registration: null },
    loanBookLimit: Number(env.LOAN_BOOK_LIMIT_KOBO || 50_000_000_00)
  };
}

// Demo balances must never become withdrawable: a database used by a demo stage is marked, and production refuses it.
// Databases from before the mark are recognised by their demo opening balances.
function assertNotDemoData(db, config) {
  if (config.sandbox) return db.exec('PRAGMA user_version = 1');
  if (db.one('PRAGMA user_version').user_version === 1 || db.one("SELECT 1 FROM accounts WHERE id LIKE '%settlement:SANDBOX%' LIMIT 1"))
    throw new Error('This database holds demo data. Point HOWFAR_DB at a new file for production, for example /data/howfar-live.db');
}

function createContext({ config = loadConfig(), env = process.env, dbFile, provider, fetchImpl, frozenFx = false, log = (...a) => console.log('[howfar]', ...a) } = {}) {
  const db = open(dbFile ?? process.env.HOWFAR_DB ?? 'howfar.db');
  assertNotDemoData(db, config);
  const ctx = { config, db, log, notifier: buildNotifier({ env, fetchImpl, log }) };
  ctx.ledger = new Ledger(db);
  ctx.fx = new FX(db, { frozen: frozenFx, requireLive: !config.sandbox });
  ctx.risk = new Risk(db);
  ctx.providers = buildProviders({ env, publicUrl: config.publicUrl, sandbox: provider, fetchImpl });
  ctx.provider = ctx.providers.payments;
  ctx.core = new Core(ctx);
  ctx.payments = new Payments(ctx);
  ctx.gateway = new Gateway(ctx);
  ctx.collections = new Collections(ctx);
  ctx.products = new Products(ctx);
  ctx.orders = new Orders(ctx);
  ctx.support = new Support(ctx);
  ctx.holds = new Holds(ctx);
  ctx.payments.collections = ctx.collections;
  ctx.payments.gateway = ctx.gateway;
  ctx.payments.products = ctx.products;
  return ctx;
}

// ---------- tiny router ----------
function route(method, pattern, auth, handler) {
  const keys = [];
  const src = pattern.split(/(\{[a-z_]+\})/).map(part => {
    const m = part.match(/^\{([a-z_]+)\}$/);
    if (m) { keys.push(m[1]); return '([^/]+)'; }
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return { method, rx: new RegExp('^' + src + '$'), keys, auth, handler, pattern };
}

function buildRoutes(ctx) {
  const { core, payments: pay, gateway: gw, fx, ledger, db } = ctx;
  const pin = (req) => req.body?.pin ?? req.headers['x-howfar-pin'];
  const R = [
    // public
    route('GET', '/v1/health', 'none', () => ({ ok: true, stage: ctx.config.stage, time: new Date().toISOString() })),
    route('GET', '/v1/meta', 'none', () => ({
      currencies: CURRENCIES, tiers: TIERS, fund_methods: FUND_METHODS,
      rails: Object.fromEntries(Object.entries(RAILS).map(([k, r]) => [k, { name: r.name, currencies: r.currencies, countries: r.countries, eta_seconds: r.eta, fields: Object.keys(r.fields) }])),
      sandbox: ctx.config.sandbox, features: ctx.config.features, licence_line: ctx.config.licenceLine, lender: ctx.config.lender,
      providers: Object.fromEntries(['payments', 'funding', 'bills', 'identity', 'bureau', 'directDebit'].map(k => [k, ctx.providers[k].name])),
      // Publishable key only (pk_…): lets the app open Paystack's own checkout with an access_code. Never the secret key.
      paystack_public_key: ctx.providers.byName('paystack')?.publicKey || null, sms_texts: ctx.notifier.texts
    })),
    route('GET', '/v1/fx/rates', 'none', (req) => {
      const base = (req.query.base || 'USD').toUpperCase();
      const rates = {}; for (const c of Object.keys(CURRENCIES)) if (c !== base && fx.available(base, c)) { const r = fx.rate(base, c); rates[c] = { mid: Number(r.mid.toPrecision(8)), customer: Number(r.rate.toPrecision(8)), markup_bps: r.spreadBps }; }
      return { base, rates, as_of: new Date().toISOString() };
    }),
    route('POST', '/v1/auth/otp:request', 'none', (req) => core.requestOtp(req.body.identifier)),
    route('POST', '/v1/auth/otp:verify', 'none', (req) => {
      const device = req.headers['x-howfar-device'] || null;
      if (ctx.config.requireDevice && !device) throw new MoneyError('device_required', 'Update the Howfar app to sign in', 400);
      return core.verifyOtp(req.body.identifier, req.body.code, { name: req.body.name }, device);
    }),
    route('GET', '/v1/checkout/{id}', 'optional', (req, p) => gw.checkoutView(p.id, req.query.client_secret, req.user)),
    route('POST', '/v1/checkout/{id}/pay', 'optional', (req, p) => gw.pay(p.id, req.body, req.user, pin(req))),
    route('GET', '/v1/links/{id}', 'none', (req, p) => { const l = db.one('SELECT * FROM payment_links WHERE id = ? AND active = 1', p.id); if (!l) throw new MoneyError('not_found', 'Link not found', 404); const m = db.one('SELECT name FROM merchants WHERE id = ?', l.merchant_id); return { id: l.id, title: l.title, amount: l.amount, currency: l.currency, merchant: m.name }; }),
    route('POST', '/v1/links/{id}/checkout', 'none', (req, p) => { const pi = gw.openLink(p.id); return { id: pi.id, client_secret: pi.client_secret, checkout_url: pi.checkout_url }; }),

    // consumer
    route('POST', '/v1/auth/logout', 'user', (req) => { core.logout(req.token); return { ok: true }; }),
    route('GET', '/v1/me', 'user', (req) => ({ ...core.presentUser(req.user), limits: core.limits(req.user), is_merchant: !!db.one('SELECT 1 FROM merchants WHERE user_id = ?', req.user.id) })),
    route('PATCH', '/v1/me', 'user', (req) => core.updateProfile(req.user, req.body)),
    route('POST', '/v1/me/close', 'user', (req) => core.closeAccount(req.user, req.body.pin)),
    route('POST', '/v1/me/pin', 'user', (req) => core.setPin(req.user, req.body.pin, req.body.current_pin)),
    route('POST', '/v1/identity/verify', 'user', (req) => core.verifyIdentity(req.user, req.body)),
    route('POST', '/v1/identity/document', 'user', (req) => core.verifyDocument(req.user, req.body)),
    // complaints.md #4: new phone, same number. Selfie confirms the phone (and can reset a forgotten PIN).
    route('POST', '/v1/identity/new-phone', 'user', (req) => core.confirmNewPhone(req.user, req.body || {})),
    route('GET', '/v1/me/devices', 'user', (req) => ({ data: core.devices(req.user) })),
    route('POST', '/v1/me/devices/{id}/revoke', 'user', (req, p) => core.revokeDevice(req.user, p.id, pin(req))),
    route('GET', '/v1/limits', 'user', (req) => core.limits(req.user)),
    route('GET', '/v1/wallets', 'user', (req) => ({ wallets: pay.wallets(req.user), total_ngn: core.walletTotalNgn(req.user.id) })),
    route('POST', '/v1/wallets', 'user', (req) => pay.openWallet(req.user, req.body.currency)),
    route('POST', '/v1/wallets/fund', 'user', (req) => pay.fund(req.user, req.body, req.idemKey)),
    route('GET', '/v1/charges/{id}', 'user', (req, p) => { const c = db.one('SELECT * FROM charges WHERE id = ? AND user_id = ?', p.id, req.user.id); if (!c) throw new MoneyError('not_found', 'Not found', 404); return pay.presentCharge(c); }),
    route('POST', '/v1/charges/{id}/verify', 'user', (req, p) => pay.refreshCharge(req.user, p.id)),
    route('POST', '/v1/fx/quotes', 'user', (req) => fx.quote({ userId: req.user.id, sell: req.body.sell_currency, buy: req.body.buy_currency, sellAmount: req.body.sell_amount, buyAmount: req.body.buy_amount })),
    route('POST', '/v1/fx/convert', 'user', (req) => pay.convert(req.user, req.body, pin(req))),
    route('GET', '/v1/recipients/lookup', 'user', (req) => pay.lookup(req.query.to)),
    route('POST', '/v1/p2p', 'user', (req) => pay.p2p(req.user, req.body, pin(req), req.idemKey)),
    route('POST', '/v1/transfers/quote', 'user', (req) => pay.quoteTransfer(req.user, req.body)),
    route('POST', '/v1/transfers/name-enquiry', 'user', (req) => { validateBeneficiary(req.body.rail, req.body.details); return ctx.providers.payments.nameEnquiry(req.body.rail, req.body.details); }),
    route('POST', '/v1/callbacks/flutterwave', 'webhook', async (req) => {
      const prov = ctx.providers.byName('flutterwave') || ctx.providers.payments;
      if (!prov.verifyWebhook || !prov.verifyWebhook(req.headers)) throw new MoneyError('unauthorized', 'Bad webhook signature', 401);
      const d = req.body.data || {}; const ev = String(req.body.event || req.body['event.type'] || '');
      // A webhook is only a hint: it makes the item due for a verify call. Nothing is credited from the payload.
      if (/charge|payment/i.test(ev) && d.tx_ref) { pay.nudgeCharge(d.tx_ref); db.run("UPDATE payment_intents SET updated_at = ? WHERE id = ? AND status = 'requires_action'", Date.now(), d.tx_ref); }
      if (/transfer/i.test(ev) && !/BANK_TRANSFER_TRANSACTION/.test(ev)) pay.nudgeTransfer(String(d.reference || d.id || ''));
      // Bank transfer into a static virtual account: re-verified by id before anything is credited.
      if (d.id && d.tx_ref && db.one('SELECT 1 FROM virtual_accounts WHERE tx_ref = ?', d.tx_ref)) await ctx.collections.handleInbound(String(d.id)).catch(e => ctx.log('va inbound', e.message));
      if (d.reference && db.one("SELECT 1 FROM bill_payments WHERE id = ? AND status = 'processing'", d.reference)) db.run('UPDATE bill_payments SET settle_at = ? WHERE id = ?', Date.now(), d.reference);
      return { received: true };
    }),
    // Paystack: signature is checked over the raw body (Paystack-Signature with PAYSTACK_WEBHOOK_SECRET, or the legacy
    // X-Paystack-Signature with the secret key). Like every webhook here it is only a hint; each item is re-verified
    // with GET /transaction/verify or /transfer/verify before money moves, and duplicates are no-ops.
    route('POST', '/v1/callbacks/paystack', 'webhook', async (req) => {
      const prov = ctx.providers.byName('paystack');
      if (!prov || !prov.verifyWebhook(req.headers, req.raw)) throw new MoneyError('unauthorized', 'Bad webhook signature', 401);
      const ev = String(req.body.event || ''); const d = req.body.data || {}; const ref = String(d.reference || '');
      if (ev === 'charge.success' && ref) {
        const chg = db.one('SELECT id, status FROM charges WHERE id = ? OR provider_ref = ?', ref, ref);
        if (chg) { pay.reopenCharge(chg.id); pay.nudgeCharge(chg.id); }
        // Not one of our charges: maybe a bank transfer into a dedicated account. verifyTransaction re-checks the channel
        // with Paystack, so a card payment can never be credited a second time as an inbound transfer.
        else if (d.channel === 'dedicated_nuban') {
          // Bank transfer into a Paystack dedicated account.
          const code = String(d.customer?.customer_code || '');
          if (code && db.one("SELECT 1 FROM virtual_accounts WHERE provider = 'paystack' AND provider_ref = ?", code)) await ctx.collections.handleInbound(ref, prov).catch(e => ctx.log('va inbound', e.message));
        }
        db.run("UPDATE payment_intents SET updated_at = ? WHERE id = ? AND status = 'requires_action'", Date.now(), ref);
      }
      if (/^refund\./.test(ev) && d.refund_reference) ctx.orders.nudgeRefund(d.refund_reference);
      if (/^transfer\./.test(ev) && ref) pay.nudgeTransfer(ref);
      return { received: true };
    }),
    route('POST', '/v1/callbacks/mono', 'webhook', async (req) => {
      const dd = ctx.providers.directDebit;
      if (!dd.verifyWebhook || !dd.verifyWebhook(req.headers)) throw new MoneyError('unauthorized', 'Bad webhook signature', 401);
      const ev = String(req.body.event || ''); const d = req.body.data || {};
      if (/mandate/i.test(ev) && !/debit/i.test(ev)) { const pm = db.one("SELECT id FROM payment_methods WHERE kind = 'mandate' AND (token = ? OR id = ?)", String(d.id || ''), String(d.reference || '')); if (pm) await ctx.collections.refreshMandate(pm.id).catch(e => ctx.log('mandate refresh', e.message)); }
      if (/debit/i.test(ev) && d.reference) pay.nudgeCharge(String(d.reference));
      return { received: true };
    }),
    route('POST', '/v1/transfers', 'user', (req) => pay.createTransfer(req.user, req.body, pin(req), req.idemKey)),
    route('GET', '/v1/transfers', 'user', (req) => ({ data: db.all('SELECT * FROM transfers WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', req.user.id).map(t => pay.presentTransfer(t)) })),
    route('GET', '/v1/transfers/{id}', 'user', (req, p) => pay.transfer(req.user, p.id)),
    route('GET', '/v1/beneficiaries', 'user', (req) => ({ data: pay.beneficiaries(req.user) })),
    route('GET', '/v1/me/consents', 'user', (req) => ({ data: ctx.products.consents(req.user) })),
    route('GET', '/v1/activity', 'user', (req) => ({ data: pay.activity(req.user, { limit: Number(req.query.limit) || 30, currency: req.query.currency }) })),
    route('GET', '/v1/notifications', 'user', (req) => ({ data: db.all('SELECT id, kind, title, body, ref, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', req.user.id), unread: db.one('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL', req.user.id).c })),
    route('POST', '/v1/notifications/read', 'user', (req) => { db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', Date.now(), req.user.id); return { ok: true }; }),
    route('GET', '/v1/vaults', 'user', (req) => ({ data: pay.vaults(req.user) })),
    route('POST', '/v1/vaults', 'user', (req) => pay.createVault(req.user, req.body)),
    route('POST', '/v1/vaults/{id}/deposit', 'user', (req, p) => pay.moveVault(req.user, p.id, { amount: req.body.amount, direction: 'in' })),
    route('POST', '/v1/vaults/{id}/withdraw', 'user', (req, p) => pay.moveVault(req.user, p.id, { amount: req.body.amount, direction: 'out' }, pin(req))),
    route('GET', '/v1/cards', 'user', (req) => ({ data: pay.cards(req.user) })),
    route('POST', '/v1/cards', 'user', (req) => pay.createCard(req.user, req.body)),
    route('POST', '/v1/cards/{id}/freeze', 'user', (req, p) => pay.setCardStatus(req.user, p.id, 'frozen')),
    route('POST', '/v1/cards/{id}/unfreeze', 'user', (req, p) => pay.setCardStatus(req.user, p.id, 'active')),
    route('POST', '/v1/sandbox/cards/{id}/spend', 'user', (req, p) => pay.simulateCardSpend(req.user, p.id, req.body)),
    route('POST', '/v1/sandbox/inbound', 'user', (req) => pay.simulateInbound(req.user, req.body)),

    // real-money connections: account numbers, saved cards, direct debit mandates
    route('GET', '/v1/virtual-accounts', 'user', (req) => ({ data: ctx.collections.virtualAccounts(req.user) })),
    route('POST', '/v1/virtual-accounts', 'user', (req) => ctx.collections.createVirtualAccount(req.user, req.body)),
    route('POST', '/v1/sandbox/virtual-accounts/inbound', 'user', (req) => ctx.collections.simulateInbound(req.user, req.body)),
    route('GET', '/v1/payment-methods', 'user', (req) => ({ data: ctx.collections.methods(req.user) })),
    route('POST', '/v1/payment-methods/mandates', 'user', (req) => ctx.collections.startMandate(req.user, req.body, pin(req))),
    route('GET', '/v1/payment-methods/{id}', 'user', (req, p) => ctx.collections.methodStatus(req.user, p.id)),
    route('POST', '/v1/payment-methods/{id}/autocollect', 'user', (req, p) => ctx.collections.setAutocollect(req.user, p.id, req.body.enabled === true, pin(req))),
    route('POST', '/v1/payment-methods/{id}/remove', 'user', (req, p) => ctx.collections.removeMethod(req.user, p.id)),

    // agents
    route('POST', '/v1/agents', 'user', (req) => ctx.products.registerAgent(req.user, req.body)),
    route('GET', '/v1/agents/me', 'user', (req) => ctx.products.agentDashboard(req.user)),
    route('GET', '/v1/agents/nearby', 'user', (req) => ({ data: ctx.products.nearby(req.query) })),
    route('POST', '/v1/agents/cash-in:initiate', 'user', (req) => ctx.products.initiateAgent(req.user, { ...req.body, kind: 'cash_in' }, pin(req))),
    route('POST', '/v1/agents/cash-out:initiate', 'user', (req) => ctx.products.initiateAgent(req.user, { ...req.body, kind: 'cash_out' }, pin(req))),
    route('POST', '/v1/agents/codes/{id}/cancel', 'user', (req, p) => ctx.products.cancelAgentCode(req.user, p.id)),
    route('POST', '/v1/agents/confirm', 'user', (req) => ctx.products.confirmAgent(req.user, req.body, pin(req))),
    // loans
    route('GET', '/v1/credit/profile', 'user', (req) => ctx.products.creditProfile(req.user)),
    route('GET', '/v1/credit/loans', 'user', (req) => ({ data: ctx.products.loans(req.user) })),
    route('POST', '/v1/credit/check', 'user', (req) => ctx.products.creditCheck(req.user, req.body, pin(req))),
    route('POST', '/v1/credit/quote', 'user', (req) => { const q = ctx.products.loanQuote(req.user, req.body); delete q.schedule_raw; return q; }),
    route('POST', '/v1/credit/loans', 'user', (req) => ctx.products.applyLoan(req.user, req.body, pin(req))),
    route('POST', '/v1/credit/loans/{id}/repay', 'user', (req, p) => ctx.products.repayLoan(req.user, p.id, req.body, pin(req))),
    // ajo
    route('GET', '/v1/ajo', 'user', (req) => ({ data: ctx.products.circles(req.user) })),
    route('POST', '/v1/ajo', 'user', (req) => ctx.products.createCircle(req.user, req.body, pin(req))),
    route('POST', '/v1/ajo/join', 'user', (req) => ctx.products.joinCircle(req.user, req.body, pin(req))),
    route('POST', '/v1/ajo/{id}/auto-debit', 'user', (req, p) => ctx.products.setAjoAutoDebit(req.user, p.id, req.body || {}, pin(req))),
    route('POST', '/v1/ajo/{id}/contribute', 'user', (req, p) => ctx.products.contribute(req.user, p.id, pin(req))),
    // support (complaints.md #1)
    route('GET', '/v1/support/topics', 'user', () => ({ data: ctx.support.topics() })),
    route('GET', '/v1/support/cases', 'user', (req) => ({ data: ctx.support.list(req.user) })),
    route('POST', '/v1/support/cases', 'user', (req) => ctx.support.open(req.user, req.body || {})),
    route('GET', '/v1/support/cases/{id}', 'user', (req, p) => ctx.support.view(ctx.support.mine(req.user, p.id))),
    route('POST', '/v1/support/cases/{id}/messages', 'user', (req, p) => ctx.support.reply(req.user, p.id, req.body?.message)),
    // holds (complaints.md #3): what is held, why, what releases it, and when a person decides
    route('GET', '/v1/holds', 'user', (req) => ({ data: ctx.holds.open(req.user) })),
    // under /v1/identity/ so it gets the identity rate limits and selfie-sized body limit
    route('POST', '/v1/identity/holds/{id}/release', 'user', (req, p) => ctx.holds.selfRelease(req.user, p.id, req.body || {}, pin(req))),
    // bills
    route('GET', '/v1/bills/{category}/items', 'user', async (req, p) => ({ data: await ctx.products.billCatalog(p.category) })),
    route('POST', '/v1/bills/{category}/validate', 'user', (req, p) => ctx.products.validateBill(p.category, req.body)),
    route('POST', '/v1/bills', 'user', (req) => ctx.products.payBill(req.user, req.body, pin(req), req.idemKey)),
    // bills-only mode: pay for one purchase at the payment provider, no wallet
    route('POST', '/v1/bills/orders', 'user', (req) => { if (ctx.config.features.wallet !== false) throw new MoneyError('feature_disabled', 'Pay bills from your wallet', 403); return ctx.orders.create(req.user, req.body, req.idemKey); }),
    route('GET', '/v1/bills/orders', 'user', (req) => ({ data: db.all('SELECT * FROM bill_payments WHERE user_id = ? AND charge_id IS NOT NULL ORDER BY created_at DESC LIMIT 30', req.user.id).map(b => ctx.orders.view(b)) })),
    route('GET', '/v1/bills/orders/{id}', 'user', (req, p) => ctx.orders.view(ctx.orders.mine(req.user, p.id))),
    route('GET', '/v1/bills', 'user', (req) => ({ data: ctx.products.bills(req.user) })),

    // business dashboard (session auth)
    route('POST', '/v1/business', 'user', (req) => gw.createMerchant(req.user, req.body)),
    route('GET', '/v1/business', 'user', (req) => { const m = gw.merchantForUser(req.user); return { merchant: gw.presentMerchant(m), balances: gw.balances(m), stats: gw.stats(m) }; }),
    route('PATCH', '/v1/business', 'user', (req) => gw.updateMerchant(gw.merchantForUser(req.user), req.body)),
    route('POST', '/v1/business/keys:rotate', 'user', (req) => gw.issueKeys(gw.merchantForUser(req.user).id)),
    route('GET', '/v1/business/payments', 'user', (req) => ({ data: gw.listIntents(gw.merchantForUser(req.user)) })),
    route('POST', '/v1/business/payments', 'user', (req) => gw.createIntent(gw.merchantForUser(req.user), req.body)),
    route('POST', '/v1/business/payments/{id}/capture', 'user', (req, p) => gw.capture(gw.merchantForUser(req.user), p.id, req.body)),
    route('POST', '/v1/business/payments/{id}/cancel', 'user', (req, p) => gw.cancel(gw.merchantForUser(req.user), p.id)),
    route('POST', '/v1/business/payments/{id}/refund', 'user', (req, p) => gw.refund(gw.merchantForUser(req.user), p.id, req.body)),
    route('GET', '/v1/business/links', 'user', (req) => ({ data: gw.links(gw.merchantForUser(req.user)) })),
    route('POST', '/v1/business/links', 'user', (req) => gw.createLink(gw.merchantForUser(req.user), req.body)),
    route('GET', '/v1/business/settlements', 'user', (req) => ({ data: gw.settlements(gw.merchantForUser(req.user)) })),
    route('POST', '/v1/business/settlements:run', 'user', (req) => ({ data: gw.runSettlement(gw.merchantForUser(req.user), { olderThanMs: 0 }) })),
    route('POST', '/v1/business/withdraw', 'user', (req) => gw.withdraw(gw.merchantForUser(req.user), req.user, req.body, pin(req))),
    route('GET', '/v1/business/events', 'user', (req) => ({ data: gw.events(gw.merchantForUser(req.user)) })),
    route('POST', '/v1/business/events/{id}/resend', 'user', (req, p) => gw.resend(gw.merchantForUser(req.user), p.id)),

    // merchant server-to-server API (secret key)
    route('POST', '/v1/payment_intents', 'merchant', (req) => gw.createIntent(req.merchant, req.body)),
    route('GET', '/v1/payment_intents', 'merchant', (req) => ({ data: gw.listIntents(req.merchant, { limit: Number(req.query.limit) || 25 }) })),
    route('GET', '/v1/payment_intents/{id}', 'merchant', (req, p) => gw.presentIntent(gw.getIntent(p.id, req.merchant.id))),
    route('POST', '/v1/payment_intents/{id}/capture', 'merchant', (req, p) => gw.capture(req.merchant, p.id, req.body)),
    route('POST', '/v1/payment_intents/{id}/cancel', 'merchant', (req, p) => gw.cancel(req.merchant, p.id)),
    route('POST', '/v1/payment_intents/{id}/refunds', 'merchant', (req, p) => gw.refund(req.merchant, p.id, req.body)),
    route('POST', '/v1/payment_links', 'merchant', (req) => gw.createLink(req.merchant, req.body)),
    route('GET', '/v1/balance', 'merchant', (req) => ({ data: gw.balances(req.merchant) })),
    route('GET', '/v1/settlements', 'merchant', (req) => ({ data: gw.settlements(req.merchant) })),
    route('GET', '/v1/events', 'merchant', (req) => ({ data: gw.events(req.merchant, 100) })),

    // operations
    route('GET', '/v1/ops/trial-balance', 'ops', () => ledger.trialBalance()),
    route('GET', '/v1/ops/agents', 'ops', () => ({ data: ctx.products.pendingAgents() })),
    route('POST', '/v1/ops/agents/{id}', 'ops', (req, p) => ctx.products.approveAgent(p.id, req.body.decision === 'approve' ? 'approve' : 'reject')),
    route('GET', '/v1/ops/readiness', 'ops', () => ({ stage: ctx.config.stage, sms: ctx.notifier.name, sms_texts: ctx.notifier.texts, support_alerts: ctx.support.alertsOn, features: ctx.config.features, licence_gaps: ctx.config.licenceGaps, providers: Object.fromEntries(['payments', 'funding', 'bills', 'identity', 'bureau', 'directDebit'].map(k => [k, ctx.providers[k].name])) })),
    route('GET', '/v1/ops/stuck-transfers', 'ops', () => ({ data: pay.stuckTransfers() })),
    route('GET', '/v1/ops/support', 'ops', (req) => ({ data: ctx.support.queue({ status: req.query?.status }), stats: ctx.support.stats() })),
    route('GET', '/v1/ops/support/{id}', 'ops', (req, p) => ctx.support.caseForOps(p.id)),
    route('POST', '/v1/ops/support/{id}/reply', 'ops', (req, p) => ctx.support.agentReply(p.id, req.body || {})),
    route('GET', '/v1/ops/holds', 'ops', () => ({ data: ctx.holds.queue() })),
    route('POST', '/v1/ops/holds/{id}/decide', 'ops', (req, p) => ctx.holds.decide(p.id, req.body || {})),
    route('GET', '/v1/ops/refunds', 'ops', () => ({ data: ctx.orders.openRefunds() })),
    route('GET', '/v1/ops/stuck-bills', 'ops', () => ({ data: ctx.products.stuckBills() })),
    route('GET', '/v1/ops/reviews', 'ops', () => ({ data: db.all("SELECT * FROM transfers WHERE status = 'in_review' ORDER BY created_at").map(t => ({ ...pay.presentTransfer(t), risk_score: t.risk_score, risk_reasons: JSON.parse(t.risk_reasons || '[]') })) })),
    route('POST', '/v1/ops/reviews/{id}', 'ops', async (req, p) => pay.reviewDecision(p.id, req.body.decision === 'approve' ? 'approve' : 'reject')),
    route('GET', '/v1/ops/reconcile', 'ops', () => ({
      trial_balance: ledger.trialBalance(),
      transfers: db.all('SELECT rail, status, COUNT(*) n, SUM(receive_amount) amount, dest_ccy FROM transfers GROUP BY rail, status, dest_ccy'),
      in_flight: db.all("SELECT currency, credits - debits balance FROM accounts WHERE id LIKE 'in_flight:%'"),
      charges_unsettled: db.one("SELECT COUNT(*) c FROM charges WHERE status IN ('pending','review')").c
    }))
  ];
  return R;
}

// Requests per window. identity calls cost money at the provider and are the main target of fraud rings.
// Per IP, except identity_user (per account). Mobile carriers put many people behind one IP, so per-IP limits stay generous.
const RATE = { auth: [10, 60_000], identity: [30, 10 * 60_000], identity_user: [6, 10 * 60_000], money: [30, 60_000], default: [300, 60_000] };
const MONEY_PATHS = /^\/v1\/(transfers|p2p|payouts|wallets\/fund|fx\/convert|bills$|agents\/|credit\/loans|bills\/orders$|business\/withdraw|checkout\/[^/]+\/pay)/;
const BODY_LIMIT = { identity: 9_000_000, default: 100_000 };
// API responses are data, never pages: forbid framing, sniffing, caching and any active content.
const SECURITY_HEADERS = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()', 'cross-origin-resource-policy': 'same-site'
};
function clientIp(req, trust) {
  if (trust === 'cloudflare' && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']);
  if (trust && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return req.socket.remoteAddress || 'x';
}
function rateLimiter(limits = RATE) {
  const buckets = new Map();
  return (key, kind) => {
    const [max, win] = limits[kind] || limits.default;
    const t = Date.now(); const k = kind + ':' + key;
    let b = buckets.get(k);
    if (!b || t - b.start > win) { b = { start: t, n: 0 }; buckets.set(k, b); }
    b.n++;
    if (buckets.size > 50_000) buckets.clear();
    return b.n <= max;
  };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
const WEB_ROOT = path.join(__dirname, '..', 'web');

function createServer(ctx) {
  const routes = buildRoutes(ctx);
  const limited = rateLimiter({ ...RATE, ...(ctx.config.rateLimits || {}) });

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, obj, extra = {}) => {
      const body = JSON.stringify(obj), head = { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...extra };
      // Lists shrink about 5 to 10 times. Only reads: replies to a POST can hold a sign-in token, which should not be compressed.
      if (req.method === 'GET' && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        return zlib.gzip(body, (err, z) => { res.writeHead(status, err ? head : { ...head, 'content-encoding': 'gzip', vary: head.vary ? head.vary + ', Accept-Encoding' : 'Accept-Encoding' }); res.end(err ? body : z); });
      }
      res.writeHead(status, head);
      res.end(body);
    };
    const origin = req.headers.origin;
    const cors = origin && (ctx.config.corsOrigins.includes('*') || ctx.config.corsOrigins.includes(origin)) ? { 'access-control-allow-origin': origin, 'vary': 'Origin', 'access-control-allow-headers': 'authorization, content-type, idempotency-key, x-howfar-pin, x-howfar-device, x-ops-token', 'access-control-max-age': '7200', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS' } : {};
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }

    if (!url.pathname.startsWith('/v1/')) return serveStatic(url.pathname, req, res);

    const ip = clientIp(req, ctx.config.trustProxy);
    const match = routes.map(r => ({ r, m: r.method === req.method && url.pathname.match(r.rx) })).find(x => x.m);
    // Simulators create money out of nothing, so in production they do not exist.
    if (!match || (!ctx.config.sandbox && url.pathname.startsWith('/v1/sandbox/'))) return send(404, { error: { code: 'not_found', message: 'No such endpoint' } }, cors);
    if (ctx.config.features.wallet === false && !allowedInBillsMode(req.method, url.pathname)) return send(403, { error: { code: 'feature_disabled', message: 'Not available. Howfar currently sells airtime and bills only.' } }, cors);
    const { r, m } = match;
    const params = {}; r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    const kind = r.method !== 'POST' ? 'default' : r.pattern.startsWith('/v1/auth/') ? 'auth' : r.pattern.startsWith('/v1/identity/') ? 'identity' : MONEY_PATHS.test(url.pathname) ? 'money' : 'default';
    if (!limited(ip, kind)) return send(429, { error: { code: 'rate_limited', message: 'Slow down a little' } }, { ...cors, 'retry-after': '60' });

    try {
      // Body bytes are kept as received: webhook signatures (Paystack) are computed over the exact raw bytes.
      let rawBuf = Buffer.alloc(0), raw = '';
      if (req.method === 'POST' || req.method === 'PATCH') {
        const max = kind === 'identity' ? BODY_LIMIT.identity : BODY_LIMIT.default;
        if (!/^application\/json/i.test(req.headers['content-type'] || 'application/json')) return send(415, { error: { code: 'unsupported_media_type', message: 'Send JSON' } }, cors);
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > max) return send(413, { error: { code: 'too_large', message: 'Body too large' } }, cors); chunks.push(chunk); }
        rawBuf = Buffer.concat(chunks); raw = rawBuf.toString('utf8');
      }
      let body = {};
      if (raw) { try { body = JSON.parse(raw); } catch { return send(400, { error: { code: 'invalid_json', message: 'Body must be JSON' } }, cors); } }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) body = {};
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const request = { body, raw: rawBuf, query: Object.fromEntries(url.searchParams), headers: req.headers, token, idemKey: req.headers['idempotency-key'] || null };

      if (r.auth === 'user' || r.auth === 'optional') {
        request.user = ctx.core.authenticate(token, req.headers['x-howfar-device'] || null);
        // Identity uploads are also limited per account, so rotating IPs does not help.
        if (request.user && kind === 'identity' && !limited(request.user.id, 'identity_user')) return send(429, { error: { code: 'rate_limited', message: 'Too many verification attempts. Try again in 10 minutes.' } }, cors);
        if (r.auth === 'user' && !request.user) return send(401, { error: { code: 'unauthorized', message: 'Sign in again' } }, cors);
      } else if (r.auth === 'merchant') {
        request.merchant = ctx.gateway.authenticateKey(token, 'secret');
        if (!request.merchant) return send(401, { error: { code: 'invalid_api_key', message: 'Provide a valid secret key as a Bearer token' } }, cors);
      } else if (r.auth === 'ops') {
        const t = String(req.headers['x-ops-token'] || '');
        if (t.length !== ctx.config.opsToken.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(ctx.config.opsToken))) return send(401, { error: { code: 'unauthorized', message: 'Ops token required' } }, cors);
      }

      // Idempotency: replays of a successful POST return the stored response and never move money twice.
      let scope = null, reqHash = null;
      if (req.method === 'POST' && request.idemKey) {
        if (String(request.idemKey).length > 255) return send(400, { error: { code: 'invalid_idempotency_key', message: 'Idempotency-Key is too long' } }, cors);
        scope = (request.user?.id || request.merchant?.id || ip) + ' ' + r.method + ' ' + url.pathname;
        const { pin: _p, ...hashable } = body;
        reqHash = sha256(JSON.stringify(hashable));
        const prev = ctx.db.one('SELECT * FROM idempotency WHERE scope = ? AND key = ?', scope, request.idemKey);
        if (prev) {
          if (prev.request_hash !== reqHash) return send(422, { error: { code: 'idempotency_mismatch', message: 'This Idempotency-Key was used with a different request' } }, cors);
          return send(prev.status, JSON.parse(prev.response), { ...cors, 'idempotent-replayed': 'true' });
        }
      }
      const out = await r.handler(request, params);
      const status = req.method === 'POST' && r.auth !== 'webhook' ? 201 : 200;   // providers expect a plain 200 OK for webhooks
      if (scope) ctx.db.run('INSERT OR IGNORE INTO idempotency (scope, key, request_hash, status, response, created_at) VALUES (?,?,?,?,?,?)', scope, request.idemKey, reqHash, status, JSON.stringify(out), Date.now());
      return send(status, out, cors);
    } catch (e) {
      if (e instanceof MoneyError) return send(e.status, { error: { code: e.code, message: e.message, ...(e.extra || {}) } }, cors);
      ctx.log('error', req.method, url.pathname, e.stack || e);
      return send(500, { error: { code: 'internal', message: 'Something went wrong on our side. No money moved twice.' } }, cors);
    }
  });
}

// One server, three surfaces: the website at /, the web app at /app/ (the same files the iOS/Android apps ship),
// and hosted checkout pages (/checkout.html, /pay.html, /return.html) at the root for merchant and provider links.
const SITE_ROOT = path.join(__dirname, '..', 'site');
// Staff tools live outside web/ so they never ship inside the mobile apps or the public static build.
const STAFF_ROOT = path.join(__dirname, '..', 'staff');
function resolveStatic(p) {
  if (p.startsWith('/staff/')) { const sub = p.slice(6) === '/' ? '/index.html' : p.slice(6); return [path.join(STAFF_ROOT, sub), STAFF_ROOT]; }
  if (p.startsWith('/app/')) { const sub = p.slice(4) === '/' ? '/index.html' : p.slice(4); return [path.join(WEB_ROOT, sub), WEB_ROOT]; }
  if (p === '/') p = '/index.html';
  if (!path.extname(p)) p += '.html';                 // pretty URLs: /business -> business.html
  const site = path.join(SITE_ROOT, p);
  if (fs.existsSync(site)) return [site, SITE_ROOT];
  return [path.join(WEB_ROOT, p), WEB_ROOT];
}
const PACKED = new Map();        // file -> { stamp, etag, br, gzip }: text files are compressed once per version, not once per visitor
async function packed(file, data) {
  const stamp = crypto.createHash('sha256').update(data).digest('base64url').slice(0, 16);
  let c = PACKED.get(file);
  if (!c || c.stamp !== stamp) {
    c = { stamp, etag: `W/"${stamp}"` };
    if (/^(text|application\/(json|manifest|xml)|image\/svg)/.test(MIME[path.extname(file)] || '') && data.length > 512) {
      [c.br, c.gzip] = await Promise.all([promisify(zlib.brotliCompress)(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }), promisify(zlib.gzip)(data, { level: 9 })]);
    }
    PACKED.set(file, c);
  }
  return c;
}
function serveStatic(p, req, res) {
  try { p = decodeURIComponent(p); } catch { res.writeHead(400); return res.end(); }
  if (p === '/app') { res.writeHead(301, { location: '/app/' }); return res.end(); }
  if (p === '/staff') { res.writeHead(301, { location: '/staff/' }); return res.end(); }
  const [raw, root] = resolveStatic(p);
  const file = path.normalize(raw);
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, async (err, data) => {
    if (err) {
      return fs.readFile(path.join(SITE_ROOT, '404.html'), (e2, page) => { res.writeHead(404, { 'content-type': page ? MIME['.html'] : 'text/plain' }); res.end(page || 'Not found'); });
    }
    const pk = await packed(file, data).catch(() => ({ etag: null }));
    const accept = req.headers['accept-encoding'] || '', enc = pk.br && /\bbr\b/.test(accept) ? 'br' : pk.gzip && /\bgzip\b/.test(accept) ? 'gzip' : null;
    const same = pk.etag && String(req.headers['if-none-match'] || '').split(/,\s*/).includes(pk.etag);
    res.writeHead(same ? 304 : 200, {
      ...(pk.etag ? { etag: pk.etag } : {}), ...(pk.br ? { vary: 'Accept-Encoding' } : {}), ...(enc && !same ? { 'content-encoding': enc } : {}),
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': root === STAFF_ROOT ? 'no-store' : file.endsWith('.html') || file.endsWith('sw.js') || file.endsWith('config.js') ? 'no-cache' : 'public, max-age=300',
      ...(root === STAFF_ROOT ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
      'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(self), geolocation=(self)',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    });
    res.end(same ? undefined : enc ? pk[enc] : data);
  });
}

function startWorkers(ctx) {
  const t1 = setInterval(() => { ctx.payments.tick().catch(e => ctx.log('tick', e.message)); }, 500);
  const feed = async () => { try { const r = await ctx.providers.payments.fxRates(Object.keys(CURRENCIES)); if (r) ctx.fx.setLiveMids(r); } catch (e) { ctx.log('fx feed', e.message); } };
  if (ctx.providers.payments.live) { feed(); }
  const t4 = setInterval(feed, 5 * 60_000);
  const t2 = setInterval(() => { ctx.gateway.deliverDue().catch(e => ctx.log('webhooks', e.message)); }, 2000);
  const t3 = setInterval(() => {
    try { for (const m of ctx.db.all('SELECT * FROM merchants')) ctx.gateway.runSettlement(m); } catch (e) { ctx.log('settlement', e.message); }
  }, 15_000);
  return () => { clearInterval(t1); clearInterval(t2); clearInterval(t3); clearInterval(t4); };
}

module.exports = { RATE, createContext, createServer, startWorkers, loadConfig, buildRoutes };

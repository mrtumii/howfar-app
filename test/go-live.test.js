'use strict';
// Going live with Paystack, VTpass and Termii: each provider follows its current docs, and production never runs on fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createContext, createServer, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider, VTpassProvider, missingConfig, REQUIRED } = require('../server/providers');
const { buildNotifier } = require('../server/providers/sms');

const VT = { VTPASS_API_KEY: 'ak', VTPASS_PUBLIC_KEY: 'PK_x', VTPASS_SECRET_KEY: 'SK_x' };
const PROD = { STAGE: 'production', IDENTITY_HASH_PEPPER: 'p', OPS_TOKEN: 't', SPONSOR_BANK_REF: 'x', PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_live_x', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'tk' };

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url); calls.push({ path: u.pathname, host: u.host, body: init.body ? JSON.parse(init.body) : null });
    const h = routes[init.method + ' ' + u.pathname];
    const [status, body] = h ? (typeof h === 'function' ? h() : h) : [404, { message: 'no route ' + u.pathname }];
    return new Response(JSON.stringify(body), { status });
  };
  fn.calls = calls; return fn;
}
const demo = (extra = {}) => {
  const env = { STAGE: 'beta', ...extra.env };
  const ctx = createContext({ config: { ...loadConfig(env), settlementDelayMs: 0 }, env, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), fetchImpl: extra.fetchImpl, frozenFx: true, log: extra.log || (() => {}) });
  seed(ctx); return ctx;
};

// ---------- VTpass ----------
test('VTpass: airtime for someone else goes to their number, not the payer\'s', async () => {
  const f = fakeFetch({ 'POST /api/pay': [200, { code: '000', content: { transactions: { status: 'delivered' } } }] });
  const p = new VTpassProvider({ env: VT, fetchImpl: f });
  await p.payBill({ ref: 'bill_1', item: { item_code: 'mtn|' }, customer: '08031112222', amount: 500_00, phone: '+2348099998888' });
  assert.equal(f.calls[0].body.phone, '08031112222');
});

test('VTpass: units are not labelled twice; Showmax takes a phone number without a meter-style check', async () => {
  const f = fakeFetch({ 'POST /api/pay': [200, { code: '000', content: { transactions: { status: 'delivered' } }, token: 'Token : 123', units: '79.9 kWh' }] });
  const p = new VTpassProvider({ env: VT, fetchImpl: f });
  const r = await p.payBill({ ref: 'bill_2', item: { item_code: 'ikeja-electric|prepaid' }, customer: '1111111111111', amount: 1000_00, phone: '+2348099998888' });
  assert.deepEqual([r.units, r.token], ['79.9 kWh', '123']);
  assert.deepEqual(await p.validateBill({ item_code: 'showmax|full_3' }, '08011111111'), { valid: true, customer_name: null, customer: '08011111111' });
});

test('VTpass: documented refusals fail at once on pay, but never refund when they answer a requery', async () => {
  for (const code of ['010', '021', '022', '023', '024', '027', '028', '030', '034', '035', '085']) {
    const p = new VTpassProvider({ env: VT, fetchImpl: fakeFetch({ 'POST /api/pay': [200, { code, response_description: 'X' }], 'POST /api/requery': [200, { code, response_description: 'X' }] }) });
    await assert.rejects(p.payBill({ ref: 'bill_3', item: { item_code: 'mtn|' }, customer: '08031112222', amount: 500_00 }), e => e.retryable === false, code);
    // The answer is about the requery call (blocked IP, locked account), not about the purchase.
    await assert.rejects(p.verifyBill('ref'), /vtpass/, code);
  }
  const unclear = new VTpassProvider({ env: VT, fetchImpl: fakeFetch({ 'POST /api/pay': [200, { code: '083' }] }) });
  assert.equal((await unclear.payBill({ ref: 'bill_4', item: { item_code: 'mtn|' }, customer: '08031112222', amount: 500_00 })).status, 'pending');
});

test('VTpass refusal: customer is refunded at once and the reason is logged for staff', async () => {
  const logs = [];
  const f = fakeFetch({ 'POST /api/pay': [200, { code: '018', response_description: 'LOW WALLET BALANCE' }] });
  const ctx = demo({ env: { BILLS_PROVIDER: 'vtpass', ...VT }, fetchImpl: f, log: (...a) => logs.push(a.join(' ')) });
  const u = ctx.db.one("SELECT * FROM users WHERE phone = '+2348000000001'");
  const before = ctx.ledger.balance(`wallet:${u.id}:NGN`);
  const b = await ctx.products.payBill(u, { category: 'airtime', item_code: 'mtn|', customer: '08031112222', amount: 500_00 }, '2580', 'k1');
  assert.equal(b.status, 'reversed');
  assert.equal(ctx.ledger.balance(`wallet:${u.id}:NGN`), before);
  assert.ok(logs.some(l => /LOW WALLET BALANCE/.test(l)), logs.join('\n'));
});

// ---------- Termii ----------
test('Termii: a 200 that is not "ok" is a failure, and the account base URL and channel are configurable', async () => {
  const f = fakeFetch({ 'POST /api/sms/send': [200, { code: 'error', message: 'Insufficient balance' }] });
  const n = buildNotifier({ env: { SMS_PROVIDER: 'termii', TERMII_API_KEY: 'tk', TERMII_BASE_URL: 'https://acct.termii.example/', TERMII_CHANNEL: 'generic' }, fetchImpl: f });
  await assert.rejects(n.sendOtp('phone', '+2348031112222', '918273'), e => /Insufficient balance/.test(e.message) && !/918273|tk/.test(e.message));
  assert.equal(f.calls[0].host, 'acct.termii.example'); assert.equal(f.calls[0].path, '/api/sms/send');
  assert.equal(f.calls[0].body.channel, 'generic'); assert.equal(f.calls[0].body.to, '2348031112222');
  assert.throws(() => buildNotifier({ env: { SMS_PROVIDER: 'termi' } }), /not a known provider/);
});

test('beta with Termii on: real numbers get a real random code by SMS, demo numbers keep the fixed code', async () => {
  const f = fakeFetch({ 'POST /api/sms/send': [200, { code: 'ok', message: 'Successfully Sent' }] });
  const ctx = demo({ env: { SMS_PROVIDER: 'termii', TERMII_API_KEY: 'tk' }, fetchImpl: f });
  const r = await ctx.core.requestOtp('08031112222');
  assert.equal(f.calls.length, 1); assert.equal(r.sandbox_hint, undefined);
  const code = f.calls[0].body.sms.match(/\b\d{6}\b/)[0];
  if (code !== '123456') assert.throws(() => ctx.core.verifyOtp('08031112222', '123456'), /Wrong code/);
  assert.ok(ctx.core.verifyOtp('08031112222', code).token);
  assert.match((await ctx.core.requestOtp('08000000001')).sandbox_hint, /123456/);
  assert.equal(f.calls.length, 1, 'no SMS to demo numbers');
  await assert.rejects(ctx.core.requestOtp('+15155550123'), /not available for this country/);      // SMS pumping guard
  await assert.rejects(ctx.core.requestOtp('someone@gmail.com'), /phone number/);
  assert.equal(f.calls.length, 1);
});

test('beta without Termii: nothing changes, the fixed code works', async () => {
  const ctx = demo();
  assert.match((await ctx.core.requestOtp('08031112222')).sandbox_hint, /123456/);
});

// ---------- configuration ----------
test('configuration: missing Termii key, live VTpass in a demo stage, and test keys in production are all refused', () => {
  assert.deepEqual(missingConfig({ SMS_PROVIDER: 'termii' }), ['TERMII_API_KEY']);
  assert.throws(() => loadConfig({ STAGE: 'beta', BILLS_PROVIDER: 'vtpass', VTPASS_ENV: 'live', ...VT }), /VTpass sandbox/);
  assert.doesNotThrow(() => loadConfig({ STAGE: 'beta', BILLS_PROVIDER: 'vtpass', ...VT }));
  assert.doesNotThrow(() => loadConfig(PROD));
  assert.throws(() => loadConfig({ ...PROD, PAYSTACK_SECRET_KEY: 'sk_test_x' }), /live Paystack key/);
  assert.throws(() => loadConfig({ ...PROD, SMS_PROVIDER: '' }), /SMS_PROVIDER/);
  assert.throws(() => loadConfig({ ...PROD, BILLS_PROVIDER: 'vtpass', ...VT }), /VTPASS_ENV=live/);
  assert.throws(() => loadConfig({ ...PROD, IDENTITY_PROVIDER: 'dojah', DOJAH_APP_ID: 'a', DOJAH_SECRET_KEY: 's' }), /DOJAH_ENV=production/);
  assert.equal(loadConfig(PROD).features.bills, false, 'no bills provider: bills are off, not simulated');
  assert.equal(loadConfig({ ...PROD, BILLS_PROVIDER: 'vtpass', VTPASS_ENV: 'live', ...VT }).features.bills, true);
});

test('server setup file passes every setting the chosen providers need', () => {
  const yaml = fs.readFileSync(path.join(__dirname, '..', 'deploy/vps/docker-compose.yaml'), 'utf8');
  for (const k of ['BILLS_PROVIDER', 'VTPASS_ENV', ...REQUIRED.paystack, ...REQUIRED.vtpass, 'SMS_PROVIDER', ...REQUIRED.termii, 'TERMII_SENDER_ID', 'TERMII_BASE_URL', 'IDENTITY_PROVIDER', ...REQUIRED.dojah, 'SPONSOR_BANK_REF', 'CBN_LICENCE_REF', 'LICENCE_LINE', 'HOWFAR_DB'])
    assert.match(yaml, new RegExp(`^\\s+${k}: \\$\\{${k}:-`, 'm'), k);
});

// ---------- production never runs on fakes ----------
test('production: no simulated money, bank details, cards, identity checks or exchange rates', async () => {
  const ctx = createContext({ config: loadConfig(PROD), env: PROD, dbFile: ':memory:', fetchImpl: fakeFetch({ 'POST /api/sms/send': [200, { code: 'ok' }] }), log: () => {} });
  const srv = createServer(ctx); await new Promise(r => srv.listen(0, r));
  const u = ctx.core.createUser({ phone: '+2348031112222', name: 'Real Person', tier: 3 });
  await ctx.core.requestOtp('08031112222');
  ctx.db.run('UPDATE otps SET code_hash = ?', require('node:crypto').createHash('sha256').update('+2348031112222:111222').digest('hex'));
  const device = 'device-1234567890abcdef';
  const { token } = ctx.core.verifyOtp('08031112222', '111222', {}, device);
  const api = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'x-howfar-device': device }, body: body && JSON.stringify(body) }); return [r.status, await r.json()]; };
  try {
    assert.equal((await api('POST', '/v1/sandbox/inbound', { currency: 'NGN', amount: 5_000_000_00 }))[0], 404);
    assert.equal(ctx.ledger.balance(`wallet:${u.id}:NGN`), 0, 'no free money');
    const [, w] = await api('GET', '/v1/wallets'); assert.equal(w.wallets[0].account_details, null, 'no made-up account number');
    assert.equal((await api('POST', '/v1/cards', {}))[0], 403);
    const [s, id] = await api('POST', '/v1/identity/verify', { type: 'nin', value: '12345678901', first_name: 'A', last_name: 'B' });
    assert.equal(s, 503, JSON.stringify(id));
    assert.equal((await api('POST', '/v1/fx/quotes', { sell_currency: 'NGN', buy_currency: 'USD', sell_amount: 100_000_00 }))[0], 503);
    assert.equal(ctx.providers.identity.name, 'off');
  } finally { srv.close(); }
});

test('production refuses a database that has held demo money', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'howfar-'));
  const file = path.join(dir, 'a.db');
  const demoEnv = { STAGE: 'beta' };
  const c = createContext({ config: loadConfig(demoEnv), env: demoEnv, dbFile: file, log: () => {} });       // even an unseeded one: top-ups there are simulated
  c.db.raw?.close?.();
  assert.throws(() => createContext({ config: loadConfig(PROD), env: PROD, dbFile: file, log: () => {} }), /demo data/);
  assert.doesNotThrow(() => createContext({ config: loadConfig(PROD), env: PROD, dbFile: path.join(dir, 'live.db'), log: () => {} }));
  // A demo database from before this check carries no mark, but its demo balances give it away.
  const old = path.join(dir, 'old.db');
  const o = createContext({ config: loadConfig(demoEnv), env: demoEnv, dbFile: old, log: () => {} }); seed(o); o.db.run('PRAGMA user_version = 0');
  assert.throws(() => createContext({ config: loadConfig(PROD), env: PROD, dbFile: old, log: () => {} }), /demo data/);
});

test('VTpass: if the server stops mid-payment, the bill is requeried by its real reference, not refunded blind', async () => {
  let ref; const f = fakeFetch({ 'POST /api/pay': () => { throw new Error('unreachable'); }, 'POST /api/requery': [200, { code: '099' }] });
  const ctx = demo({ env: { BILLS_PROVIDER: 'vtpass', ...VT }, fetchImpl: f });
  ctx.providers.bills.payBill = () => { ref = ctx.db.one('SELECT * FROM bill_payments').provider_ref; return new Promise(() => {}); };      // never returns: a crash
  ctx.products.payBill(ctx.db.one("SELECT * FROM users WHERE phone = '+2348000000001'"), { category: 'airtime', item_code: 'mtn|', customer: '08031112222', amount: 500_00 }, '2580', 'k2');
  await new Promise(r => setTimeout(r, 50));
  assert.match(ref, /^\d{12}bill/);
  ctx.db.run('UPDATE bill_payments SET settle_at = 0'); await ctx.products.tick();
  assert.equal(f.calls.at(-1).body.request_id, ref);
});

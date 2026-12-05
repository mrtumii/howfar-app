'use strict';
// Live adapters are tested against a recorded-shape fake of each provider's HTTP API. No network, no real keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FlutterwaveProvider, DojahProvider, missingConfig } = require('../server/providers');

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url); calls.push({ method: init.method, path: u.pathname + u.search, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const key = init.method + ' ' + u.pathname;
    const h = routes[key]; if (!h) return new Response(JSON.stringify({ message: 'no route ' + key }), { status: 404 });
    const [status, body] = typeof h === 'function' ? h(u, init) : h;
    return new Response(JSON.stringify(body), { status });
  };
  fn.calls = calls; return fn;
}
const env = { FLW_SECRET_KEY: 'FLWSECK_TEST-abc123-X', FLW_SECRET_HASH: 'hash-123', DOJAH_APP_ID: 'app', DOJAH_SECRET_KEY: 'test_sk_dojah' };

test('Flutterwave: hosted payment link, verify by reference, payout and payout status', async () => {
  const f = fakeFetch({
    'POST /v3/payments': [200, { status: 'success', data: { link: 'https://checkout.flutterwave.com/v3/hosted/pay/xyz' } }],
    'GET /v3/transactions/verify_by_reference': [200, { status: 'success', data: { id: 99, status: 'successful', amount: 500, charged_amount: 500, currency: 'NGN' } }],
    'POST /v3/transfers': [200, { status: 'success', data: { id: 4567, status: 'NEW' } }],
    'GET /v3/transfers/4567': [200, { status: 'success', data: { id: 4567, status: 'FAILED', complete_message: 'Account resolve failed' } }]
  });
  const p = new FlutterwaveProvider({ env, fetchImpl: f, publicUrl: 'https://api.example.com' });
  const fund = await p.fund({ ref: 'chg_1', method: 'card', amount: 500_00, currency: 'NGN', customer: { id: 'u1', name: 'A B' } });
  assert.equal(fund.next_action.url, 'https://checkout.flutterwave.com/v3/hosted/pay/xyz');
  assert.equal(f.calls[0].headers.authorization, 'Bearer FLWSECK_TEST-abc123-X');
  assert.equal(f.calls[0].body.amount, 500);
  assert.equal(f.calls[0].body.tx_ref, 'chg_1');
  const v = await p.verifyCharge({ id: 'chg_1', currency: 'NGN' });
  assert.deepEqual([v.status, v.amount], ['successful', 500_00]);
  const out = await p.payout({ ref: 'tr_1', rail: 'NIP', amount: 25_000_00, currency: 'NGN', details: { name: 'X', bank_code: '058', account_number: '0123456789' } });
  assert.equal(out.provider_ref, '4567');
  assert.equal(f.calls[2].body.reference, 'tr_1');
  assert.equal(f.calls[2].body.account_bank, '058');
  const st = await p.verifyPayout({ provider_ref: '4567' });
  assert.deepEqual(st, { status: 'failed', reason: 'Account resolve failed' });
});

test('Flutterwave: webhook hash check is constant-time and fails closed', () => {
  const p = new FlutterwaveProvider({ env });
  assert.equal(p.verifyWebhook({ 'verif-hash': 'hash-123' }), true);
  assert.equal(p.verifyWebhook({ 'verif-hash': 'hash-124' }), false);
  assert.equal(new FlutterwaveProvider({ env: { FLW_SECRET_KEY: 'x' } }).verifyWebhook({ 'verif-hash': '' }), false);
});

test('Flutterwave: 5xx is retryable, 4xx is a definitive rejection, and secrets never appear in errors', async () => {
  const p5 = new FlutterwaveProvider({ env, fetchImpl: fakeFetch({ 'POST /v3/transfers': [502, {}] }) });
  await assert.rejects(p5.payout({ ref: 'r', rail: 'NIP', amount: 100, currency: 'NGN', details: {} }), (e) => e.retryable === true);
  const p4 = new FlutterwaveProvider({ env, fetchImpl: fakeFetch({ 'POST /v3/transfers': [400, { message: 'Invalid key FLWSECK_TEST-abc123-X' }] }) });
  await assert.rejects(p4.payout({ ref: 'r', rail: 'NIP', amount: 100, currency: 'NGN', details: {} }), (e) => e.retryable === false && !e.message.includes('abc123'));
});

test('Dojah: name order and diacritics tolerated, DOB mismatch goes to review, watch-list rejects', async () => {
  const entity = { first_name: 'OLAWALE', last_name: 'AMÍNA', middle_name: 'TEMI', date_of_birth: '1994-03-02' };
  const f = fakeFetch({
    'GET /api/v1/kyc/bvn/full': (u) => [200, { entity: u.searchParams.get('bvn') === '22222222222' ? { ...entity, watch_listed: 'YES' } : entity }],
    'POST /api/v1/kyc/bvn/verify': [200, { entity: { selfie_verification: { confidence_value: 95.2, match: true } } }]
  });
  const d = new DojahProvider({ env, fetchImpl: f });
  const ok = await d.identity({ type: 'bvn', value: '22123456781', first_name: 'Amina', last_name: 'Olawale', dob: '1994-03-02', selfie_image: 'abc' });
  assert.equal(ok.status, 'verified'); assert.equal(ok.selfie_passed, true);
  assert.equal(f.calls[0].headers.AppId, 'app');
  assert.equal((await d.identity({ type: 'bvn', value: '22123456781', first_name: 'Amina', last_name: 'Olawale', dob: '1990-01-01' })).reason, 'dob_mismatch');
  assert.equal((await d.identity({ type: 'bvn', value: '22222222222', first_name: 'Amina', last_name: 'Olawale' })).reason, 'watch_listed');
});

test('config: choosing a live provider without its keys is refused at boot', () => {
  assert.deepEqual(missingConfig({ PAYMENTS_PROVIDER: 'flutterwave' }), ['FLW_SECRET_KEY', 'FLW_SECRET_HASH']);
  assert.deepEqual(missingConfig({ IDENTITY_PROVIDER: 'dojah', DOJAH_APP_ID: 'x', DOJAH_SECRET_KEY: 'y' }), []);
});

test('end to end in Flutterwave mode: fund via hosted link, signed webhook nudges, verify credits once', async () => {
  const { createContext, createServer, loadConfig } = require('../server/app');
  const { seed } = require('../server/seed');
  let verifyStatus = 'pending';
  const f = fakeFetch({
    'POST /v3/payments': [200, { status: 'success', data: { link: 'https://checkout.flutterwave.com/pay/abc' } }],
    'GET /v3/transactions/verify_by_reference': () => [200, { status: 'success', data: { id: 1, status: verifyStatus, amount: 1000, charged_amount: 1000, currency: 'NGN' } }]
  });
  const fenv = { ...env, PAYMENTS_PROVIDER: 'flutterwave' };
  const ctx = createContext({ config: loadConfig({ STAGE: 'sandbox', ...fenv }), env: fenv, dbFile: ':memory:', fetchImpl: f, frozenFx: true, log: () => {} });
  seed(ctx);
  const server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const j = (m, p, body, h = {}) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  await j('POST', '/v1/auth/otp:request', { identifier: '08000000002' });
  const tok = (await j('POST', '/v1/auth/otp:verify', { identifier: '08000000002', code: '123456' })).body.token;
  const auth = { authorization: 'Bearer ' + tok };
  const chg = await j('POST', '/v1/wallets/fund', { amount: 1000_00, method: 'card' }, auth);
  assert.equal(chg.body.next_action.url, 'https://checkout.flutterwave.com/pay/abc');
  const before = ctx.ledger.balance(ctx.ledger.wallet(ctx.db.one("SELECT id FROM users WHERE handle='blessing'").id, 'NGN'));
  assert.equal((await j('POST', '/v1/callbacks/flutterwave', { event: 'charge.completed', data: { tx_ref: chg.body.id } }, { 'verif-hash': 'nope-123' })).status, 401);
  // A forged "successful" webhook body does nothing: verify still says pending.
  await j('POST', '/v1/callbacks/flutterwave', { event: 'charge.completed', data: { tx_ref: chg.body.id, status: 'successful' } }, { 'verif-hash': 'hash-123' });
  await ctx.payments.tick();
  assert.equal(ctx.ledger.balance(ctx.ledger.wallet(ctx.db.one("SELECT id FROM users WHERE handle='blessing'").id, 'NGN')), before);
  verifyStatus = 'successful';
  await j('POST', '/v1/callbacks/flutterwave', { event: 'charge.completed', data: { tx_ref: chg.body.id } }, { 'verif-hash': 'hash-123' });
  await ctx.payments.tick(); await ctx.payments.tick();
  assert.equal(ctx.ledger.balance(ctx.ledger.wallet(ctx.db.one("SELECT id FROM users WHERE handle='blessing'").id, 'NGN')), before + 1000_00 - chg.body.fee);
  server.close();
});

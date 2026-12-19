'use strict';
// Paystack adapter and endpoints, tested against fakes shaped like Paystack's documented responses
// (https://paystack.com/docs/api/). No network, no real keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { PaystackProvider, missingConfig, buildProviders } = require('../server/providers');

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url); calls.push({ method: init.method, path: u.pathname + u.search, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const key = init.method + ' ' + u.pathname;
    const h = routes[key] || Object.entries(routes).find(([k]) => k.endsWith('*') && key.startsWith(k.slice(0, -1)))?.[1];
    if (!h) return new Response(JSON.stringify({ status: false, message: 'no route ' + key }), { status: 404 });
    const [status, body] = typeof h === 'function' ? h(u, init) : h;
    return new Response(JSON.stringify(body), { status });
  };
  fn.calls = calls; return fn;
}
const env = { PAYSTACK_SECRET_KEY: 'sk_test_abc123secret', PAYSTACK_PUBLIC_KEY: 'pk_test_pub456', PAYSTACK_WEBHOOK_SECRET: 'whsec_signing789' };
const sign = (secret, t, raw) => crypto.createHmac('sha512', secret).update(`${t}.${raw}`).digest('hex');
const legacy = (secret, raw) => crypto.createHmac('sha512', secret).update(raw).digest('hex');

// Doc-shaped verify payload.
const verified = (over = {}) => ({ status: true, message: 'Verification successful', data: {
  id: 4099260516, domain: 'test', status: 'success', reference: 'chg_x', amount: 1000_00, currency: 'NGN', channel: 'card', paid_at: '2026-12-12T01:00:00.000Z', fees: 1600,
  authorization: { authorization_code: 'AUTH_pmx3mgawyd', bin: '408408', last4: '4081', exp_month: '12', exp_year: '2030', channel: 'card', card_type: 'visa ', bank: 'TEST BANK', country_code: 'NG', brand: 'visa', reusable: true, signature: 'SIG_x', account_name: null },
  customer: { id: 181873746, email: 'u1@users.howfar.com.ng', customer_code: 'CUS_1rkzaqsv4rrhqo6', metadata: null }, ...over } });

test('Paystack: initialize sends kobo, reference and callback; returns hosted URL + access_code + public key only', async () => {
  const f = fakeFetch({ 'POST /transaction/initialize': [200, { status: true, message: 'Authorization URL created', data: { authorization_url: 'https://checkout.paystack.com/0peioxfhpn', access_code: '0peioxfhpn', reference: 'chg_1' } }] });
  const p = new PaystackProvider({ env, fetchImpl: f, publicUrl: 'https://api.howfar.com.ng' });
  const r = await p.fund({ ref: 'chg_1', method: 'card', amount: 2500_00, currency: 'NGN', customer: { id: 'u1', name: 'Ada Obi' } });
  const c = f.calls[0];
  assert.equal(c.headers.authorization, 'Bearer sk_test_abc123secret');
  assert.deepEqual([c.body.amount, c.body.email, c.body.reference, c.body.currency], ['250000', 'u1@users.howfar.com.ng', 'chg_1', 'NGN']);
  assert.deepEqual(c.body.channels, ['card']);
  assert.equal(c.body.callback_url, 'https://api.howfar.com.ng/return.html?ref=chg_1');
  assert.deepEqual(r.next_action, { type: 'redirect', provider: 'paystack', url: 'https://checkout.paystack.com/0peioxfhpn', access_code: '0peioxfhpn', reference: 'chg_1', public_key: 'pk_test_pub456' });
  assert.ok(!JSON.stringify(r).includes('sk_test'));
  assert.equal(p.testMode, true);
  await assert.rejects(p.fund({ ref: 'chg_2', method: 'enaira', amount: 100, currency: 'NGN', customer: { id: 'u1' } }), (e) => e.unsupported === true);
  await assert.rejects(p.fund({ ref: 'chg_3', method: 'card', amount: 100, currency: 'EUR', customer: { id: 'u1' } }), (e) => e.unsupported === true);
});

test('Paystack: verify maps success/abandoned/failed, keeps amount in kobo, and returns reusable card authorizations', async () => {
  let body = verified();
  const p = new PaystackProvider({ env, fetchImpl: fakeFetch({ 'GET /transaction/verify/*': () => [200, body] }) });
  const v = await p.verifyCharge({ id: 'chg_x', provider_ref: 'chg_x', currency: 'NGN' });
  assert.deepEqual([v.status, v.amount, v.currency, v.provider_id], ['successful', 1000_00, 'NGN', '4099260516']);
  assert.deepEqual(v.card, { token: 'AUTH_pmx3mgawyd', last4: '4081', brand: 'visa', expiry: '12/30', email: 'u1@users.howfar.com.ng' });
  body = verified({ status: 'abandoned' }); assert.equal((await p.verifyCharge({ id: 'chg_x' })).status, 'pending');
  body = verified({ status: 'ongoing' }); assert.equal((await p.verifyCharge({ id: 'chg_x' })).status, 'pending');
  body = verified({ status: 'failed' }); assert.equal((await p.verifyCharge({ id: 'chg_x' })).status, 'failed');
  body = verified({ authorization: { reusable: false, authorization_code: 'AUTH_once' } }); assert.equal((await p.verifyCharge({ id: 'chg_x' })).card, null);
  // Unknown reference (customer never opened checkout) is not a failure yet.
  const p404 = new PaystackProvider({ env, fetchImpl: fakeFetch({ 'GET /transaction/verify/*': [400, { status: false, message: 'Transaction reference not found' }] }) });
  assert.equal((await p404.verifyCharge({ id: 'chg_none' })).status, 'pending');
});

test('Paystack webhook: Paystack-Signature over t.rawBody with whsec, 5-minute window, rotation, legacy fallback', () => {
  const now = 1_797_000_000;
  const p = new PaystackProvider({ env, nowMs: () => now * 1000 });
  const raw = JSON.stringify({ event: 'charge.success', data: { reference: 'chg_1', amount: 100000 } });
  const good = { 'paystack-signature': `t=${now},v1=whk_1:${sign(env.PAYSTACK_WEBHOOK_SECRET, now, raw)}` };
  assert.equal(p.verifyWebhook(good, raw), true);
  assert.equal(p.verifyWebhook(good, Buffer.from(raw)), true);
  assert.equal(p.verifyWebhook(good, raw.replace('100000', '900000')), false, 'tampered body');
  assert.equal(p.verifyWebhook(good, JSON.stringify(JSON.parse(raw), null, 1)), false, 're-serialised JSON is not the raw body');
  assert.equal(p.verifyWebhook({ 'paystack-signature': `t=${now - 301},v1=whk_1:${sign(env.PAYSTACK_WEBHOOK_SECRET, now - 301, raw)}` }, raw), false, 'stale');
  assert.equal(p.verifyWebhook({ 'paystack-signature': `t=${now},v1=whk_1:${sign('whsec_other', now, raw)}` }, raw), false, 'wrong secret');
  assert.equal(p.verifyWebhook({ 'paystack-signature': `t=${now},v1=whk_old:${sign('whsec_old', now, raw)},v1=whk_1:${sign(env.PAYSTACK_WEBHOOK_SECRET, now, raw)}` }, raw), true, 'rotation: any v1 may match');
  assert.equal(p.verifyWebhook(good, undefined), false, 'no raw body');
  // With a signing secret configured, the legacy header alone is refused.
  assert.equal(p.verifyWebhook({ 'x-paystack-signature': legacy(env.PAYSTACK_SECRET_KEY, raw) }, raw), false);
  // Without one, the legacy X-Paystack-Signature (HMAC-SHA512 of the raw body with the secret key) is accepted.
  const old = new PaystackProvider({ env: { PAYSTACK_SECRET_KEY: env.PAYSTACK_SECRET_KEY } });
  assert.equal(old.verifyWebhook({ 'x-paystack-signature': legacy(env.PAYSTACK_SECRET_KEY, raw) }, raw), true);
  assert.equal(old.verifyWebhook({ 'x-paystack-signature': legacy('sk_test_wrong', raw) }, raw), false);
  assert.equal(old.verifyWebhook({}, raw), false);
  assert.equal(new PaystackProvider({ env: {} }).verifyWebhook({ 'x-paystack-signature': legacy('', raw) }, raw), false, 'fails closed with no keys');
});

test('Paystack: payouts create a recipient then a transfer with a valid reference; OTP-enabled accounts are refused; verify maps statuses', async () => {
  let tstatus = 'pending', vstatus = 'success';
  const f = fakeFetch({
    'GET /bank/resolve': [200, { status: true, data: { account_number: '0001234567', account_name: 'ADA OBI', bank_id: 9 } }],
    'POST /transferrecipient': [201, { status: true, data: { recipient_code: 'RCP_t0ya41mp35flk40', type: 'nuban', active: true } }],
    'POST /transfer': () => [200, { status: true, message: 'Transfer has been queued', data: { transfer_code: 'TRF_1ptvuv321ahaa7q', reference: 'tr_m4abc1d2e3f4a5b6c7', status: tstatus, amount: 25_000_00, currency: 'NGN' } }],
    'GET /transfer/verify/*': () => [200, { status: true, data: { status: vstatus, reference: 'tr_m4abc1d2e3f4a5b6c7', session: { provider: 'nip', id: vstatus === 'success' ? '100004261219012345678901234567' : null }, failures: vstatus === 'failed' ? 'Account resolve failed' : null } }]
  });
  const p = new PaystackProvider({ env, fetchImpl: f });
  assert.deepEqual(await p.nameEnquiry('NIP', { account_number: '0001234567', bank_code: '058' }), { account_name: 'ADA OBI', match: 'bank' });
  assert.equal(f.calls[0].path, '/bank/resolve?account_number=0001234567&bank_code=058');
  const out = await p.payout({ ref: 'tr_m4abc1d2e3f4a5b6c7', rail: 'NIP', amount: 25_000_00, currency: 'NGN', details: { name: 'Ada Obi', bank_code: '058', account_number: '0001234567' } });
  assert.deepEqual(f.calls[1].body, { type: 'nuban', name: 'Ada Obi', account_number: '0001234567', bank_code: '058', currency: 'NGN', metadata: { howfar_transfer: 'tr_m4abc1d2e3f4a5b6c7' } });
  assert.deepEqual(f.calls[2].body, { source: 'balance', amount: 25_000_00, recipient: 'RCP_t0ya41mp35flk40', reference: 'tr_m4abc1d2e3f4a5b6c7', currency: 'NGN', reason: 'Howfar transfer' });
  assert.equal(out.provider_ref, 'tr_m4abc1d2e3f4a5b6c7');
  assert.deepEqual(await p.verifyPayout({ provider_ref: out.provider_ref }), { status: 'settled', session_id: '100004261219012345678901234567' });
  vstatus = 'failed'; assert.deepEqual(await p.verifyPayout({ provider_ref: out.provider_ref }), { status: 'failed', reason: 'Account resolve failed' });
  vstatus = 'reversed'; assert.equal((await p.verifyPayout({ provider_ref: out.provider_ref })).status, 'failed');
  vstatus = 'pending'; assert.equal((await p.verifyPayout({ provider_ref: out.provider_ref })).status, 'processing');
  tstatus = 'otp';
  await assert.rejects(p.payout({ ref: 'tr_m4abc1d2e3f4a5b6c8', rail: 'NIP', amount: 100_00, currency: 'NGN', details: { bank_code: '058', account_number: '0001234567' } }), /OTP/);
  await assert.rejects(p.payout({ ref: 'tr_m4abc1d2e3f4a5b6c9', rail: 'SWIFT', amount: 100, currency: 'USD', details: {} }), /not enabled/);
  await assert.rejects(p.payout({ ref: 'short', rail: 'NIP', amount: 100, currency: 'NGN', details: {} }), /16-50/);
});

test('Paystack: dedicated account, inbound verify by customer code, saved-card charge, and secrets never leak in errors', async () => {
  const f = fakeFetch({
    'POST /customer': [200, { status: true, data: { customer_code: 'CUS_xnxdt6s1zg1f4nx', email: 'u1@users.howfar.com.ng' } }],
    'POST /dedicated_account': [200, { status: true, data: { bank: { name: 'Test Bank', id: 20, slug: 'test-bank' }, account_name: 'HOWFAR/ADA OBI', account_number: '1234567890', currency: 'NGN', active: true, customer: { customer_code: 'CUS_xnxdt6s1zg1f4nx' } } }],
    'GET /transaction/verify/*': [200, verified({ reference: 'T795617_1', channel: 'dedicated_nuban', amount: 5000_00, authorization: { sender_name: 'ADEBAYO TRADERS', channel: 'dedicated_nuban' }, customer: { customer_code: 'CUS_xnxdt6s1zg1f4nx' } })],
    'POST /transaction/charge_authorization': [200, { status: true, data: { reference: 'chg_auto', status: 'success' } }]
  });
  const p = new PaystackProvider({ env, fetchImpl: f });
  const va = await p.createVirtualAccount({ ref: 'va_1', user: { id: 'u1', name: 'Ada Obi' } });
  assert.deepEqual(va, { account_number: '1234567890', bank_name: 'Test Bank', provider_ref: 'CUS_xnxdt6s1zg1f4nx', account_name: 'HOWFAR/ADA OBI' });
  assert.equal(f.calls[1].body.preferred_bank, 'test-bank', 'test keys use the test bank');
  const t = await p.verifyTransaction('T795617_1');
  assert.deepEqual([t.status, t.amount, t.account_ref, t.sender, t.tx_ref], ['successful', 5000_00, 'CUS_xnxdt6s1zg1f4nx', 'ADEBAYO TRADERS', null]);
  const ch = await p.chargeToken({ ref: 'chg_auto', token: 'AUTH_pmx3mgawyd', amount: 3000_00, currency: 'NGN', customer: { id: 'u1' } });
  assert.deepEqual(f.calls.at(-1).body, { authorization_code: 'AUTH_pmx3mgawyd', email: 'u1@users.howfar.com.ng', amount: '300000', currency: 'NGN', reference: 'chg_auto', metadata: { howfar_charge: 'chg_auto', purpose: 'auto_collection' } });
  assert.equal(ch.status, 'pending', 'always confirmed by verify');
  const bad = new PaystackProvider({ env, fetchImpl: fakeFetch({ 'POST /transaction/initialize': [401, { status: false, message: 'Invalid key sk_test_abc123secret' }] }) });
  await assert.rejects(bad.fund({ ref: 'chg_9', method: 'card', amount: 100, currency: 'NGN', customer: { id: 'u' } }), (e) => !e.retryable && !e.message.includes('abc123'));
  await assert.rejects(new PaystackProvider({ env: {} }).fund({ ref: 'chg_9', method: 'card', amount: 100, currency: 'NGN', customer: { id: 'u' } }), /PAYSTACK_SECRET_KEY is not set/);
});

test('config: demo stages refuse live Paystack keys', () => {
  const { loadConfig } = require('../server/app');
  assert.throws(() => loadConfig({ STAGE: 'beta', PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_live_abc' }), /test keys/);
  assert.doesNotThrow(() => loadConfig({ STAGE: 'beta', PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_test_abc' }));
});

test('config: Paystack needs only its secret key; FUNDING_PROVIDER can sit next to Flutterwave', () => {
  assert.deepEqual(missingConfig({ PAYMENTS_PROVIDER: 'paystack' }), ['PAYSTACK_SECRET_KEY']);
  assert.deepEqual(missingConfig({ PAYMENTS_PROVIDER: 'flutterwave', FUNDING_PROVIDER: 'paystack', FLW_SECRET_KEY: 'a', FLW_SECRET_HASH: 'b' }), ['PAYSTACK_SECRET_KEY']);
  const P = buildProviders({ env: { PAYMENTS_PROVIDER: 'flutterwave', FUNDING_PROVIDER: 'paystack', FLW_SECRET_KEY: 'a', FLW_SECRET_HASH: 'b', PAYSTACK_SECRET_KEY: 'sk_test_x' } });
  assert.deepEqual([P.payments.name, P.funding.name, P.byName('paystack').name, P.byName('flutterwave').name], ['flutterwave', 'paystack', 'paystack', 'flutterwave']);
  const S = buildProviders({ env: {} });
  assert.equal(S.funding, S.payments, 'funding defaults to the payments provider');
  assert.equal(S.byName('paystack'), null);
});

async function boot(extraEnv, routes) {
  const { createContext, createServer, loadConfig } = require('../server/app');
  const { seed } = require('../server/seed');
  const f = fakeFetch(routes);
  const ctx = createContext({ config: loadConfig({ STAGE: 'sandbox', ...extraEnv }), env: extraEnv, dbFile: ':memory:', fetchImpl: f, frozenFx: true, log: () => {} });
  seed(ctx);
  const server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (m, p, body, h = {}, rawOverride) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: rawOverride ?? (body && JSON.stringify(body)) }).then(async r => ({ status: r.status, body: await r.json() }));
  await send('POST', '/v1/auth/otp:request', { identifier: '08000000002' });
  const tok = (await send('POST', '/v1/auth/otp:verify', { identifier: '08000000002', code: '123456' })).body.token;
  const uid = ctx.db.one("SELECT id FROM users WHERE handle='blessing'").id;
  const bal = () => ctx.ledger.balance(ctx.ledger.wallet(uid, 'NGN'));
  const hook = (payload, secret = env.PAYSTACK_WEBHOOK_SECRET) => { const raw = JSON.stringify(payload); const t = Math.floor(Date.now() / 1000); return send('POST', '/v1/callbacks/paystack', null, { 'paystack-signature': `t=${t},v1=whk_1:${sign(secret, t, raw)}` }, raw); };
  return { ctx, server, f, send, auth: { authorization: 'Bearer ' + tok }, uid, bal, hook };
}

test('end to end: Paystack top-ups next to Flutterwave; webhook only nudges, verify credits once, card saved for Paystack', async () => {
  let vstatus = 'abandoned', vamount = 1000_00;
  const penv = { ...env, PAYMENTS_PROVIDER: 'flutterwave', FUNDING_PROVIDER: 'paystack', FLW_SECRET_KEY: 'FLWSECK_TEST-abc', FLW_SECRET_HASH: 'hash-123' };
  const { ctx, server, f, send, auth, uid, bal, hook } = await boot(penv, {
    'POST /transaction/initialize': (u, init) => [200, { status: true, data: { authorization_url: 'https://checkout.paystack.com/acc1', access_code: 'acc1', reference: JSON.parse(init.body).reference } }],
    'GET /transaction/verify/*': (u) => [200, verified({ reference: decodeURIComponent(u.pathname.split('/').pop()), status: vstatus, amount: vamount })],
    'POST /transaction/charge_authorization': [200, { status: true, data: { status: 'success' } }]
  });
  try {
    const meta = await send('GET', '/v1/meta');
    assert.equal(meta.body.paystack_public_key, 'pk_test_pub456');
    assert.equal(meta.body.providers.funding, 'paystack');
    assert.ok(!JSON.stringify(meta.body).includes('sk_test'), 'secret key never reaches the app');

    const chg = await send('POST', '/v1/wallets/fund', { amount: 1000_00, method: 'card', save_card: true }, auth);
    assert.equal(chg.status, 201);
    assert.equal(chg.body.next_action.provider, 'paystack');
    assert.equal(chg.body.next_action.access_code, 'acc1');
    assert.equal(f.calls.find(c => c.path === '/transaction/initialize').body.reference, chg.body.id);
    assert.equal(ctx.db.one('SELECT provider FROM charges WHERE id = ?', chg.body.id).provider, 'paystack');
    // eNaira is a Flutterwave-only method: a clear 422, not a vague outage.
    assert.equal((await send('POST', '/v1/wallets/fund', { amount: 1000_00, method: 'enaira' }, auth)).status, 422);

    const before = bal();
    // Bad or missing signatures are refused.
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: chg.body.id } });
    assert.equal((await send('POST', '/v1/callbacks/paystack', null, { 'paystack-signature': `t=${Math.floor(Date.now() / 1000)},v1=whk_1:${'0'.repeat(128)}` }, raw)).status, 401);
    assert.equal((await send('POST', '/v1/callbacks/paystack', null, {}, raw)).status, 401);
    assert.equal((await hook({ event: 'charge.success', data: { reference: chg.body.id } }, 'whsec_forged')).status, 401);
    // A correctly signed "success" while Paystack's verify still says abandoned credits nothing.
    assert.equal((await hook({ event: 'charge.success', data: { reference: chg.body.id, status: 'success', amount: 1000_00 } })).status, 200);
    await ctx.payments.tick();
    assert.equal(bal(), before);
    // "I have paid, check now" also only reads verify.
    assert.equal((await send('POST', `/v1/charges/${chg.body.id}/verify`, {}, auth)).body.status, 'pending');

    // Paid short: parked for review, not credited.
    vstatus = 'success'; vamount = 999_00;
    const r1 = await send('POST', `/v1/charges/${chg.body.id}/verify`, {}, auth);
    assert.equal(r1.body.status, 'review');
    assert.equal(bal(), before);

    // A fresh charge paid in full: credited exactly once, even with duplicate webhooks and a manual check.
    vamount = 1000_00;
    const chg2 = await send('POST', '/v1/wallets/fund', { amount: 1000_00, method: 'card', save_card: true }, auth);
    await hook({ event: 'charge.success', data: { reference: chg2.body.id } });
    await hook({ event: 'charge.success', data: { reference: chg2.body.id } });
    await ctx.payments.tick(); await ctx.payments.tick();
    assert.equal((await send('POST', `/v1/charges/${chg2.body.id}/verify`, {}, auth)).body.status, 'succeeded');
    assert.equal(bal(), before + 1000_00 - chg2.body.fee);
    assert.equal(ctx.db.one("SELECT COUNT(*) n FROM transactions WHERE idempotency_key = ?", 'fund:' + chg2.body.id).n, 1);

    // The saved card belongs to Paystack, so auto-collection charges it at Paystack (not Flutterwave).
    const pm = ctx.db.one("SELECT * FROM payment_methods WHERE user_id = ? AND kind = 'card'", uid);
    assert.deepEqual([pm.provider, pm.token, pm.label], ['paystack', 'AUTH_pmx3mgawyd', 'VISA •••• 4081']);
    ctx.db.run('UPDATE payment_methods SET autocollect = 1 WHERE id = ?', pm.id);
    const auto = await ctx.collections.collect(uid, 3000_00, 'loan', 'loan_test');
    assert.ok(auto);
    assert.equal(f.calls.at(-1).path, '/transaction/charge_authorization');
    assert.equal(ctx.db.one('SELECT provider FROM charges WHERE id = ?', auto).provider, 'paystack');
  } finally { server.close(); }
});

test('end to end: PAYMENTS_PROVIDER=paystack credits dedicated-account transfers once and nudges payouts from transfer webhooks', async () => {
  const penv = { ...env, PAYMENTS_PROVIDER: 'paystack' };
  const { ctx, server, hook, uid, bal } = await boot(penv, {
    'GET /transaction/verify/*': [200, verified({ reference: 'T795617_1', channel: 'dedicated_nuban', amount: 5000_00, authorization: { sender_name: 'ADEBAYO TRADERS' }, customer: { customer_code: 'CUS_dva1' } })]
  });
  try {
    ctx.db.run('INSERT INTO virtual_accounts (id, user_id, provider, tx_ref, account_number, bank_name, account_name, currency, provider_ref, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'va_t1', uid, 'paystack', 'va_t1', '1234567890', 'Test Bank', 'HOWFAR/BLESSING', 'NGN', 'CUS_dva1', 'active', Date.now());
    const before = bal();
    const ev = { event: 'charge.success', data: { reference: 'T795617_1', channel: 'dedicated_nuban', amount: 5000_00, customer: { customer_code: 'CUS_dva1' } } };
    assert.equal((await hook(ev)).status, 200);
    assert.equal((await hook(ev)).status, 200);
    assert.equal(bal(), before + 5000_00);

    ctx.db.run("INSERT INTO transfers (id, user_id, kind, status, provider_ref, settle_at, rail, created_at, updated_at) VALUES ('tr_hook_test_000001', ?, 'payout', 'processing', 'tr_hook_test_000001', ?, 'NIP', ?, ?)", uid, Date.now() + 3600_000, Date.now(), Date.now());
    await hook({ event: 'transfer.success', data: { reference: 'tr_hook_test_000001' } });
    assert.ok(ctx.db.one("SELECT settle_at FROM transfers WHERE id = 'tr_hook_test_000001'").settle_at <= Date.now());
  } finally { server.close(); }
});

test('a repeated card top-up webhook never double-credits through a dedicated account with the same Paystack customer', async () => {
  const penv = { ...env, PAYMENTS_PROVIDER: 'paystack' };
  const { ctx, server, send, auth, hook, uid, bal } = await boot(penv, {
    'POST /transaction/initialize': (u, init) => [200, { status: true, data: { authorization_url: 'https://checkout.paystack.com/a', access_code: 'a', reference: JSON.parse(init.body).reference } }],
    // Same customer code as the user's dedicated account: Paystack reuses one customer per email.
    'GET /transaction/verify/*': (u) => [200, verified({ reference: decodeURIComponent(u.pathname.split('/').pop()), customer: { customer_code: 'CUS_same' } })]
  });
  try {
    ctx.db.run('INSERT INTO virtual_accounts (id, user_id, provider, tx_ref, account_number, bank_name, account_name, currency, provider_ref, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'va_same', uid, 'paystack', 'va_same', '1234567890', 'Test Bank', 'HOWFAR/BLESSING', 'NGN', 'CUS_same', 'active', Date.now());
    const before = bal();
    const chg = await send('POST', '/v1/wallets/fund', { amount: 1000_00, method: 'card' }, auth);
    const ev = { event: 'charge.success', data: { reference: chg.body.id, channel: 'card', customer: { customer_code: 'CUS_same' } } };
    await hook(ev); await ctx.payments.tick();
    assert.equal(bal(), before + 1000_00 - chg.body.fee);
    await hook(ev); await hook({ ...ev, data: { ...ev.data, channel: 'dedicated_nuban' } }); await ctx.payments.tick();
    assert.equal(bal(), before + 1000_00 - chg.body.fee, 'no second credit');
    // Even called directly, the inbound path refuses a card payment (Paystack's verify says channel=card).
    assert.deepEqual(await ctx.collections.handleInbound(chg.body.id, ctx.providers.payments), { credited: false, reason: 'not_inbound' });
    assert.equal(bal(), before + 1000_00 - chg.body.fee);
  } finally { server.close(); }
});

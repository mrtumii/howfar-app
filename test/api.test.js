'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createContext, createServer, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider } = require('../server/rails');
const { Gateway } = require('../server/gateway');

let ctx, server, base, keys;
const tokens = {};

async function api(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  return { status: res.status, body: json, headers: res.headers };
}
async function login(phone) {
  await api('POST', '/v1/auth/otp:request', { body: { identifier: phone } });
  const r = await api('POST', '/v1/auth/otp:verify', { body: { identifier: phone, code: '123456' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.token;
}
const bal = async (tok, ccy) => (await api('GET', '/v1/wallets', { token: tok })).body.wallets.find(w => w.currency === ccy)?.balance ?? 0;
const assertBooksBalance = () => { for (const [ccy, v] of Object.entries(ctx.ledger.trialBalance())) assert.ok(v.balanced, `${ccy} books unbalanced`); };

test.before(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, allowLocalWebhooks: true, publicUrl: 'http://test' };
  ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  keys = seed(ctx);
  server = createServer(ctx);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  tokens.amina = await login('08000000001');
  tokens.blessing = await login('+234 800 000 0002');
  tokens.kola = await login('08000000003');
});
test.after(() => server.close());

test('OTP: wrong code is rejected and counted', async () => {
  await api('POST', '/v1/auth/otp:request', { body: { identifier: 'new@example.com' } });
  const bad = await api('POST', '/v1/auth/otp:verify', { body: { identifier: 'new@example.com', code: '000000' } });
  assert.equal(bad.status, 401);
  const ok = await api('POST', '/v1/auth/otp:verify', { body: { identifier: 'new@example.com', code: '123456', name: 'New Person' } });
  assert.equal(ok.body.is_new, true);
  assert.equal(ok.body.user.tier, 1);
  tokens.newbie = ok.body.token;
});

test('P2P moves money instantly and idempotency prevents a double send', async () => {
  const a0 = await bal(tokens.amina, 'NGN'), b0 = await bal(tokens.blessing, 'NGN');
  const req = { body: { to: '@blessing', amount: 5_000_00, currency: 'NGN', note: 'Lunch', pin: '2580' }, token: tokens.amina, headers: { 'idempotency-key': 'p2p-1' } };
  const r1 = await api('POST', '/v1/p2p', req);
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(r1.body.status, 'settled');
  const r2 = await api('POST', '/v1/p2p', req);
  assert.equal(r2.headers.get('idempotent-replayed'), 'true');
  assert.equal(r2.body.id, r1.body.id);
  assert.equal(await bal(tokens.amina, 'NGN'), a0 - 5_000_00);
  assert.equal(await bal(tokens.blessing, 'NGN'), b0 + 5_000_00);
  const mismatch = await api('POST', '/v1/p2p', { ...req, body: { ...req.body, amount: 1 } });
  assert.equal(mismatch.status, 422);
  assertBooksBalance();
});

test('wrong PIN and insufficient funds never move money', async () => {
  const a0 = await bal(tokens.amina, 'NGN');
  const wrong = await api('POST', '/v1/p2p', { token: tokens.amina, body: { to: 'blessing', amount: 100, pin: '1111' } });
  assert.equal(wrong.status, 401);
  const broke = await api('POST', '/v1/p2p', { token: tokens.blessing, body: { to: 'amina', amount: 999_999_999_00, pin: '2580' } });
  assert.ok([402, 403].includes(broke.status));
  assert.equal(await bal(tokens.amina, 'NGN'), a0);
});

test('tier 1 cannot send abroad or hold foreign currency', async () => {
  const r = await api('POST', '/v1/wallets', { token: tokens.newbie, body: { currency: 'USD' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'tier_required');
});

test('identity verification raises the tier and never stores the raw number', async () => {
  const r = await api('POST', '/v1/identity/verify', { token: tokens.newbie, body: { type: 'bvn', value: '22123456781', first_name: 'New', last_name: 'Person', dob: '1990-01-01' } });
  assert.equal(r.body.status, 'verified');
  assert.equal(r.body.tier, 2);
  const row = ctx.db.one("SELECT identity_hash FROM users WHERE email = 'new@example.com'");
  assert.ok(!row.identity_hash.includes('22123456781'));
});

test('FX convert uses a locked quote once', async () => {
  const q = await api('POST', '/v1/fx/quotes', { token: tokens.amina, body: { sell_currency: 'NGN', buy_currency: 'USD', sell_amount: 15_450_00 } });
  assert.equal(q.status, 201);
  assert.ok(q.body.rate < q.body.mid_rate, 'customer rate includes a visible markup');
  const usd0 = await bal(tokens.amina, 'USD');
  const c = await api('POST', '/v1/fx/convert', { token: tokens.amina, body: { quote_id: q.body.id, pin: '2580' } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(await bal(tokens.amina, 'USD'), usd0 + q.body.buy_amount);
  const again = await api('POST', '/v1/fx/convert', { token: tokens.amina, body: { quote_id: q.body.id, pin: '2580' } });
  assert.equal(again.status, 409);
  assertBooksBalance();
});

test('international transfer NGN → GBP settles over Faster Payments', async () => {
  const q = await api('POST', '/v1/transfers/quote', { token: tokens.amina, body: { source_currency: 'NGN', dest_currency: 'GBP', amount: 50_000_00 } });
  const fps = q.body.options.find(o => o.rail === 'FPS');
  assert.ok(fps.recommended);
  const n0 = await bal(tokens.amina, 'NGN');
  const t = await api('POST', '/v1/transfers', { token: tokens.amina, body: { rail: 'FPS', source_currency: 'NGN', dest_currency: 'GBP', fx_quote_id: fps.fx_quote_id, pin: '2580', beneficiary: { name: 'Sarah Collins', country: 'GB', sort_code: '040004', account_number: '12345678' } } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.status, 'processing');
  assert.equal(await bal(tokens.amina, 'NGN'), n0 - fps.total_debit);
  await ctx.payments.tick();
  const done = await api('GET', '/v1/transfers/' + t.body.id, { token: tokens.amina });
  assert.equal(done.body.status, 'settled');
  assert.equal(done.body.receive_amount, fps.receive_amount);
  assertBooksBalance();
});

test('a failed payout is reversed in full, fee included', async () => {
  const q = await api('POST', '/v1/transfers/quote', { token: tokens.amina, body: { source_currency: 'NGN', dest_currency: 'EUR', amount: 20_000_00 } });
  const opt = q.body.options.find(o => o.rail === 'SEPA_INST');
  const n0 = await bal(tokens.amina, 'NGN');
  const t = await api('POST', '/v1/transfers', { token: tokens.amina, body: { rail: 'SEPA_INST', source_currency: 'NGN', dest_currency: 'EUR', fx_quote_id: opt.fx_quote_id, pin: '2580', beneficiary: { name: 'Jean Martin', country: 'FR', iban: 'FR7630006000011234567890189' } } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  // Re-point the beneficiary to the sandbox failure trigger before settlement.
  ctx.db.run('UPDATE transfers SET provider_state = ? WHERE id = ?', JSON.stringify({ outcome: 'failed', reason: 'Beneficiary account closed' }), t.body.id);
  await ctx.payments.tick();
  const done = await api('GET', '/v1/transfers/' + t.body.id, { token: tokens.amina });
  assert.equal(done.body.status, 'reversed');
  assert.equal(await bal(tokens.amina, 'NGN'), n0);
  assertBooksBalance();
});

test('invalid IBAN and sanctioned beneficiaries are stopped before any debit', async () => {
  const bad = await api('POST', '/v1/transfers', { token: tokens.amina, body: { rail: 'SEPA_INST', source_currency: 'EUR', dest_currency: 'EUR', amount: 100, pin: '2580', beneficiary: { name: 'X Y', country: 'DE', iban: 'DE00123' } } });
  assert.equal(bad.body.error.code, 'invalid_beneficiary');
  const usd0 = await bal(tokens.amina, 'USD');
  const blocked = await api('POST', '/v1/transfers', { token: tokens.amina, body: { rail: 'ACH', source_currency: 'USD', dest_currency: 'USD', amount: 10_00, pin: '2580', beneficiary: { name: 'Test Sanctioned', country: 'US', routing_number: '026009593', account_number: '12345678' } } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, 'blocked_by_risk');
  assert.equal(await bal(tokens.amina, 'USD'), usd0);
});

test('merchant gateway: wallet checkout in another currency, refund, settlement, signed webhooks', async () => {
  const received = [];
  const hook = http.createServer((req, res) => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => { received.push({ sig: req.headers['howfar-signature'], body: b }); res.end('ok'); }); });
  await new Promise(r => hook.listen(0, r));
  const biz = await api('GET', '/v1/business', { token: tokens.kola });
  const whsec = ctx.db.one('SELECT webhook_secret FROM merchants WHERE id = ?', biz.body.merchant.id).webhook_secret;
  await api('PATCH', '/v1/business', { token: tokens.kola, body: { webhook_url: 'http://127.0.0.1:' + hook.address().port + '/hooks' } });

  // Merchant server creates a USD intent with its secret key
  const pi = await api('POST', '/v1/payment_intents', { token: keys.secret_key, body: { amount: 25_00, currency: 'USD', description: 'Sneaker laces', metadata: { order: 'A-1' } } });
  assert.equal(pi.status, 201, JSON.stringify(pi.body));
  const view = await api('GET', `/v1/checkout/${pi.body.id}?client_secret=${encodeURIComponent(pi.body.client_secret)}`, { token: tokens.amina });
  const ngnOpt = view.body.wallet_options.find(w => w.currency === 'NGN');
  assert.ok(ngnOpt.pay_amount > 0);
  const n0 = await bal(tokens.amina, 'NGN');
  const paid = await api('POST', `/v1/checkout/${pi.body.id}/pay`, { token: tokens.amina, body: { client_secret: pi.body.client_secret, method: 'wallet', wallet_currency: 'NGN', pin: '2580' } });
  assert.equal(paid.status, 201, JSON.stringify(paid.body));
  assert.equal(paid.body.status, 'succeeded');
  assert.equal(await bal(tokens.amina, 'NGN'), n0 - ngnOpt.pay_amount);

  // Wrong key is refused
  assert.equal((await api('GET', '/v1/payment_intents', { token: 'sk_test_nope' })).status, 401);

  // Partial refund goes back to the payer in NGN
  const re = await api('POST', `/v1/payment_intents/${pi.body.id}/refunds`, { token: keys.secret_key, body: { amount: 5_00 } });
  assert.equal(re.status, 201, JSON.stringify(re.body));
  assert.ok(await bal(tokens.amina, 'NGN') > n0 - ngnOpt.pay_amount);

  // Settlement auto-converts USD to the merchant's NGN settlement currency
  const s = await api('POST', '/v1/business/settlements:run', { token: tokens.kola });
  const usdSettle = s.body.data.find(x => x.currency === 'USD');
  assert.equal(usdSettle.payout_currency, 'NGN');
  const balances = (await api('GET', '/v1/business', { token: tokens.kola })).body.balances;
  assert.ok(balances.find(b => b.currency === 'NGN').available > 0);

  await ctx.gateway.deliverDue();
  assert.ok(received.length >= 3);
  for (const r of received) assert.ok(Gateway.verifySignature(whsec, r.body, r.sig));
  assert.ok(received.some(r => JSON.parse(r.body).type === 'payment_intent.succeeded'));
  hook.close();
  assertBooksBalance();
});

test('card checkout: decline, 3-D Secure, then manual capture of part of an authorisation', async () => {
  const pi = await api('POST', '/v1/payment_intents', { token: keys.secret_key, body: { amount: 30_000_00, currency: 'NGN' } });
  const pay = (body) => api('POST', `/v1/checkout/${pi.body.id}/pay`, { body: { client_secret: pi.body.client_secret, ...body } });
  const declined = await pay({ method: 'card', card: { number: '4000 0000 0000 0002', exp: '12/30', cvc: '123' } });
  assert.equal(declined.status, 402);
  const challenge = await pay({ method: 'card', card: { number: '4000000000003220', exp: '12/30', cvc: '123' } });
  assert.equal(challenge.body.status, 'requires_action');
  const ok = await pay({ method: 'card', otp: '123456' });
  assert.equal(ok.body.status, 'succeeded');
  assert.equal(ok.body.card.last4, '3220');

  const auth = await api('POST', '/v1/payment_intents', { token: keys.secret_key, body: { amount: 10_000_00, currency: 'NGN', capture_method: 'manual' } });
  const n0 = await bal(tokens.blessing, 'NGN');
  const held = await api('POST', `/v1/checkout/${auth.body.id}/pay`, { token: tokens.blessing, body: { client_secret: auth.body.client_secret, method: 'wallet', pin: '2580' } });
  assert.equal(held.body.status, 'requires_capture');
  assert.equal(await bal(tokens.blessing, 'NGN'), n0 - 10_000_00);
  const cap = await api('POST', `/v1/payment_intents/${auth.body.id}/capture`, { token: keys.secret_key, body: { amount_to_capture: 6_000_00 } });
  assert.equal(cap.body.status, 'succeeded');
  assert.equal(await bal(tokens.blessing, 'NGN'), n0 - 6_000_00, 'uncaptured part is released');
  assertBooksBalance();
});

test('payment links create a fresh checkout each time', async () => {
  const link = ctx.db.one('SELECT id FROM payment_links LIMIT 1');
  const a = await api('POST', `/v1/links/${link.id}/checkout`);
  const b = await api('POST', `/v1/links/${link.id}/checkout`);
  assert.notEqual(a.body.id, b.body.id);
});

test('funding credits only after provider verification, and vaults hold savings', async () => {
  const f = await api('POST', '/v1/wallets/fund', { token: tokens.blessing, body: { amount: 10_000_00, method: 'card' } });
  assert.equal(f.body.status, 'pending');
  const b0 = await bal(tokens.blessing, 'NGN');
  await ctx.payments.tick();
  assert.equal(await bal(tokens.blessing, 'NGN'), b0 + 10_000_00 - f.body.fee);
  const v = await api('POST', '/v1/vaults', { token: tokens.blessing, body: { name: 'Rent', currency: 'NGN', target: 300_000_00 } });
  const d = await api('POST', `/v1/vaults/${v.body.id}/deposit`, { token: tokens.blessing, body: { amount: 2_000_00 } });
  assert.equal(d.body.balance, 2_000_00);
  assertBooksBalance();
});

test('virtual card: frozen cards decline, active cards spend across currencies', async () => {
  const c = await api('POST', '/v1/cards', { token: tokens.amina, body: { currency: 'USD' } });
  await api('POST', `/v1/cards/${c.body.id}/freeze`, { token: tokens.amina });
  assert.equal((await api('POST', `/v1/sandbox/cards/${c.body.id}/spend`, { token: tokens.amina, body: { amount: 9_99 } })).status, 402);
  await api('POST', `/v1/cards/${c.body.id}/unfreeze`, { token: tokens.amina });
  const s = await api('POST', `/v1/sandbox/cards/${c.body.id}/spend`, { token: tokens.amina, body: { amount: 12_00, currency: 'EUR', merchant: 'Spotify' } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.debit_currency, 'USD');
  assertBooksBalance();
});

test('ops endpoints need the ops token', async () => {
  assert.equal((await api('GET', '/v1/ops/trial-balance')).status, 401);
  const r = await api('GET', '/v1/ops/trial-balance', { headers: { 'x-ops-token': ctx.config.opsToken } });
  assert.equal(r.status, 200);
});

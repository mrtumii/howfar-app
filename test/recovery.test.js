'use strict';
// complaints.md #4 "Can't get back into my account (new phone, face check, forgotten PIN)".
// New phone, same number: OTP signs you in and you can send a small stated amount straight away. A selfie that matches
// your KYC photo gives full limits at once, signs the old phone out and sends an SMS. A forgotten PIN is reset the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');
const { SandboxProvider } = require('../server/rails');

let ctx, server, base;
const sms = [];
const devOf = new Map();
const dev = (phone, n) => `dev${n}_${phone}_${'x'.repeat(12)}`;
async function api(method, path, { body, token, device, headers = {} } = {}) {
  device = device || devOf.get(token);
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(device ? { 'x-howfar-device': device } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const img = (tag = 'OK') => 'data:image/jpeg;base64,' + Buffer.from('JPEG-' + tag + '-' + Math.random()).toString('base64') + tag;
async function login(phone, device) {
  await ctx.core.requestOtp(phone);
  const r = ctx.core.verifyOtp(phone, '123456', {}, device);
  devOf.set(r.token, device);
  return r;
}
const send = (token, amount, acct = '0123451111') => api('POST', '/v1/transfers', { token, body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount, pin: '1357', beneficiary: { name: 'Kola Ade', country: 'NG', bank_code: '058', account_number: acct } } });
// A customer who set up on their old phone (PIN, NIN + selfie, money in), then lost it and signs in on a new one.
async function newPhone(phone, nin, { kyc = true } = {}) {
  const old = await login(phone, dev(phone, 'Old'));
  await api('POST', '/v1/me/pin', { token: old.token, body: { pin: '1357' } });
  if (kyc) assert.equal((await api('POST', '/v1/identity/verify', { token: old.token, body: { type: 'nin', value: nin, first_name: 'Ada', last_name: 'Obi', selfie_image: img() } })).body.status, 'verified');
  const u = ctx.db.one('SELECT id FROM users WHERE phone = ?', '+234' + phone.slice(1));
  ctx.ledger.post({ type: 'SEED', userId: u.id, entries: [
    { account: ctx.ledger.sys('settlement:SANDBOX', 'NGN'), dir: 'D', amount: 200_000_00, currency: 'NGN' },
    { account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'C', amount: 200_000_00, currency: 'NGN' }] });
  const fresh = await login(phone, dev(phone, 'New'));
  return { old: old.token, token: fresh.token, signIn: fresh, userId: u.id };
}

test.before(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, publicUrl: 'http://test' };
  ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  ctx.notifier = { name: 'spy', texts: true, async sendOtp() {}, async sendText(to, text) { sms.push({ to, text }); } };
  server = createServer(ctx);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

test("a customer's first phone has full limits; there is nothing to recover", async () => {
  const r = await login('08033330001', dev('08033330001', 'A'));
  assert.equal(r.new_phone, null);
  assert.equal((await api('GET', '/v1/me', { token: r.token })).body.limits.new_phone, null);
});

test('new phone, same number: in straight away, balance visible, a stated amount can be sent, the old phone is warned', async () => {
  const c = await newPhone('08033330002', '12345678901');
  assert.ok(c.signIn.new_phone, 'sign-in says this is a new phone');
  assert.equal(c.signIn.new_phone.limit_ngn, 20_000_00);
  assert.equal(c.signIn.new_phone.can_confirm, true);
  assert.ok(Date.parse(c.signIn.new_phone.until) > Date.now() + 23 * 3600_000);
  const w = await api('GET', '/v1/wallets', { token: c.token });
  assert.equal(w.status, 200, 'balance is visible, never locked out of your own money');
  assert.equal(w.body.wallets.find(x => x.currency === 'NGN').balance, 200_000_00);
  const small = await send(c.token, 5_000_00);
  assert.equal(small.status, 201, JSON.stringify(small.body));
  const big = await send(c.token, 30_000_00, '0123452222');
  assert.equal(big.status, 403);
  assert.equal(big.body.error.code, 'limit_new_phone');
  assert.equal(big.body.error.confirm, true);
  assert.match(big.body.error.message, /₦20,000/);
  const lim = (await api('GET', '/v1/me', { token: c.token })).body.limits.new_phone;
  assert.ok(lim.remaining_ngn <= 15_000_00 && lim.remaining_ngn > 14_000_00, JSON.stringify(lim));
  const n = (await api('GET', '/v1/notifications', { token: c.old })).body.data;
  assert.ok(n.some(x => x.title === 'New phone signed in'), 'the account owner is told');
});

test('a selfie that matches the KYC photo gives full limits at once, signs the old phone out and sends an SMS', async () => {
  const c = await newPhone('08033330003', '22345678901');
  const r = await api('POST', '/v1/identity/new-phone', { token: c.token, body: { type: 'nin', value: '22345678901', selfie_image: img(), pin: '1357' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.signed_out, 1);
  assert.equal((await api('GET', '/v1/me', { token: c.old })).status, 401, 'old phone is signed out');
  assert.equal((await api('GET', '/v1/me', { token: c.token })).body.limits.new_phone, null);
  const big = await send(c.token, 30_000_00);
  assert.equal(big.status, 201, JSON.stringify(big.body));
  assert.notEqual(big.body.status, 'in_review', 'a confirmed phone is not treated as a new phone by risk either');
  const text = sms.find(x => x.to === '+2348033330003');
  assert.ok(text && /old phone was signed out/.test(text.text) && !/\d{6}/.test(text.text), 'SMS to the number on file, no codes in it');
});

test('a SIM-swapper with the OTP but not the face cannot lift the limit', async () => {
  const c = await newPhone('08033330004', '32345678901');
  const go = (body) => api('POST', '/v1/identity/new-phone', { token: c.token, body: { type: 'nin', value: '32345678901', selfie_image: img(), pin: '1357', ...body } });
  assert.equal((await go({ pin: '0000' })).body.error.code, 'pin_invalid');
  assert.equal((await go({ value: '99345678901' })).body.error.code, 'face_check_failed');
  assert.equal((await go({ selfie_image: img('SPOOF') })).body.error.code, 'face_check_failed');
  const other = await go({ selfie_image: img('OTHERFACE') });
  assert.equal(other.body.error.code, 'face_check_failed');
  assert.match(other.body.error.message, /did not match/);
  assert.ok((await api('GET', '/v1/me', { token: c.token })).body.limits.new_phone, 'still limited');
  assert.equal((await api('GET', '/v1/me', { token: c.old })).status, 200, 'the real owner is not signed out');
});

test('forgot PIN: the same selfie check sets a new one, even when the PIN is locked', async () => {
  const c = await newPhone('08033330005', '42345678901');
  ctx.db.run('UPDATE users SET pin_attempts = 0, pin_locked_until = ? WHERE id = ?', Date.now() + 15 * 60_000, c.userId);
  assert.equal((await api('POST', '/v1/identity/new-phone', { token: c.token, body: { type: 'nin', value: '42345678901', selfie_image: img(), new_pin: '1111' } })).body.error.code, 'weak_pin', 'checked before spending a face check');
  const r = await api('POST', '/v1/identity/new-phone', { token: c.token, body: { type: 'nin', value: '42345678901', selfie_image: img(), new_pin: '8642' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.pin_reset, true);
  assert.equal(ctx.core.checkPin({ id: c.userId }, '8642'), true);
  assert.throws(() => ctx.core.checkPin({ id: c.userId }, '1357'), { code: 'pin_invalid' });
});

test('no BVN/NIN on the account: told plainly, small limit until the cooling period ends, then full limits', async () => {
  const c = await newPhone('08033330006', null, { kyc: false });
  assert.equal(c.signIn.new_phone.can_confirm, false);
  const r = await api('POST', '/v1/identity/new-phone', { token: c.token, body: { type: 'nin', value: '52345678901', selfie_image: img(), pin: '1357' } });
  assert.equal(r.body.error.code, 'no_identity');
  assert.match(r.body.error.message, /Get help/);
  ctx.db.run('UPDATE devices SET new_phone_until = ? WHERE user_id = ? AND new_phone_until > 0', Date.now() - 1, c.userId);
  assert.equal((await api('GET', '/v1/me', { token: c.token })).body.limits.new_phone, null);
  assert.equal((await send(c.token, 30_000_00)).status, 201);
});

test('a phone that was signed out gets a way back, not a dead end', async () => {
  const c = await newPhone('08033330007', '62345678901');
  await api('POST', '/v1/identity/new-phone', { token: c.token, body: { type: 'nin', value: '62345678901', selfie_image: img(), pin: '1357' } });
  await ctx.core.requestOtp('08033330007');
  assert.throws(() => ctx.core.verifyOtp('08033330007', '123456', {}, dev('08033330007', 'Old')), (e) => e.code === 'device_revoked' && /Get help/.test(e.message));
});

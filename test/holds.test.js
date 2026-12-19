'use strict';
// complaints.md #3 "Account locked, my money trapped, no reason given".
// A risk hold must say what is held, why in plain words, what releases it, and when a person decides.
// Only the held amount stops; the rest of the wallet keeps working. Holds never release themselves on a timer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');
const { SandboxProvider } = require('../server/rails');
const { userReason } = require('../server/holds');

let ctx, server, base;
// Each customer gets their own phones: one handset shared by many accounts is itself a mule signal.
const devOf = new Map();
const dev = (phone, n) => `dev${n}_${phone}_${'x'.repeat(12)}`;
async function api(method, path, { body, token, device, headers = {} } = {}) {
  device = device || devOf.get(token);
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(device ? { 'x-howfar-device': device } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const ops = (m, p, body) => api(m, p, { body, headers: { 'x-ops-token': ctx.config.opsToken } });
const img = (tag = 'OK') => 'data:image/jpeg;base64,' + Buffer.from('JPEG-' + tag + '-' + Math.random()).toString('base64') + tag;
// Straight to the core so the per-IP sign-in rate limit does not throttle a suite that signs in many customers.
async function login(phone, device) {
  await ctx.core.requestOtp(phone);
  const token = ctx.core.verifyOtp(phone, '123456', {}, device).token;
  devOf.set(token, device);
  return token;
}
// A new customer who linked their NIN on phone A, funded the wallet, then signs in on phone B and sends a large transfer:
// the classic account-takeover shape, so the risk engine holds it.
async function heldCustomer(phone, nin) {
  const a = await login(phone, dev(phone, 'A'));
  await api('POST', '/v1/me/pin', { token: a, body: { pin: '1357' } });
  const v = await api('POST', '/v1/identity/verify', { token: a, body: { type: 'nin', value: nin, first_name: 'Ada', last_name: 'Obi', selfie_image: img() } });
  assert.equal(v.body.status, 'verified', JSON.stringify(v.body));
  const u = ctx.db.one('SELECT id FROM users WHERE phone = ?', '+234' + phone.slice(1));
  ctx.ledger.post({ type: 'SEED', userId: u.id, entries: [
    { account: ctx.ledger.sys('settlement:SANDBOX', 'NGN'), dir: 'D', amount: 1_500_000_00, currency: 'NGN' },
    { account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'C', amount: 1_500_000_00, currency: 'NGN' }] });
  const token = await login(phone, dev(phone, 'B'));
  const t = await api('POST', '/v1/transfers', { token, body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 900_000_00, pin: '1357', beneficiary: { name: 'Kola Ade', country: 'NG', bank_code: '058', account_number: '0123451111' } } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  return { token, userId: u.id, tr: t.body };
}
const bal = async (token) => (await api('GET', '/v1/wallets', { token })).body.wallets.find(w => w.currency === 'NGN').balance;

test.before(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, publicUrl: 'http://test', holdDecideMs: 60 * 60_000, newPhoneLimitNgn: 100_000_000_00 }; // new-phone cap is tested in recovery.test.js
  ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  server = createServer(ctx);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

test('a held transfer says what is held, why in plain words, what to do, and when a person decides', async () => {
  const before = Date.now();
  const { token, tr } = await heldCustomer('08022220001', '12345678901');
  assert.equal(tr.status, 'in_review');
  assert.ok(tr.hold, 'transfer carries its hold');
  assert.equal(tr.hold.amount, tr.total_debit);
  assert.match(tr.hold.reason, /new phone/);
  assert.equal(tr.hold.can_self_release, true);
  assert.match(tr.hold.next_step, /selfie/);
  const decideBy = Date.parse(tr.hold.decide_by);
  assert.ok(decideBy >= before + 59 * 60_000 && decideBy <= Date.now() + 61 * 60_000, 'a person decides within the hour');
  assert.match(tr.status_message, /rest of your money works as normal/);
  assert.match(tr.status_message, /WAT/);
  const list = await api('GET', '/v1/holds', { token });
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].ref_id, tr.id);
  const n = (await api('GET', '/v1/notifications', { token })).body.data;
  assert.ok(n.some(x => x.kind === 'hold' && /rest of your money is free/.test(x.body)), 'told straight away, not when they next look');
});

test('only the held amount stops: the rest of the wallet still pays out', async () => {
  const { token } = await heldCustomer('08022220002', '22345678901');
  const free = await bal(token);
  assert.equal(free, 600_000_00 - (await ctx.db.one("SELECT fee FROM transfers WHERE status = 'in_review' ORDER BY created_at DESC LIMIT 1")).fee);
  const small = await api('POST', '/v1/transfers', { token, body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 5_000_00, pin: '1357', beneficiary: { name: 'Mama Ade', country: 'NG', bank_code: '058', account_number: '0123452222' } } });
  assert.equal(small.status, 201, JSON.stringify(small.body));
  assert.notEqual(small.body.status, 'in_review');
  assert.equal(small.body.hold, null);
});

test('the owner releases it with their own NIN and a live selfie; a thief with the phone and PIN cannot', async () => {
  const { token, userId, tr } = await heldCustomer('08022220003', '32345678901');
  const release = (body, pin = '1357') => api('POST', `/v1/identity/holds/${tr.hold.id}/release`, { token, body: { ...body, pin } });
  assert.equal((await release({ type: 'nin', value: '32345678901', selfie_image: img() }, '0000')).body.error.code, 'pin_invalid');
  const wrongNin = await release({ type: 'nin', value: '99345678901', selfie_image: img() });
  assert.equal(wrongNin.status, 403); assert.equal(wrongNin.body.error.code, 'release_failed');
  const spoof = await release({ type: 'nin', value: '32345678901', selfie_image: img('SPOOF') });
  assert.equal(spoof.body.error.code, 'release_failed');
  const otherFace = await release({ type: 'nin', value: '32345678901', selfie_image: img('OTHERFACE') });
  assert.equal(otherFace.body.error.code, 'release_failed');
  assert.match(otherFace.body.error.message, /did not match/);
  assert.equal((await api('GET', '/v1/transfers/' + tr.id, { token })).body.status, 'in_review', 'failed attempts keep the hold');

  const ok = await release({ type: 'nin', value: '32345678901', selfie_image: img() });
  assert.ok(ok.status < 300, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'released');
  const after = (await api('GET', '/v1/transfers/' + tr.id, { token })).body;
  assert.notEqual(after.status, 'in_review');
  assert.ok(after.timeline.some(x => /confirmed it was you/.test(x.note)));
  assert.equal((await api('GET', '/v1/holds', { token })).body.data.length, 0);
  assert.equal((await release({ type: 'nin', value: '32345678901', selfie_image: img() })).body.error.code, 'rate_limited', 'face checks are rate limited per account');
  await assert.rejects(ctx.holds.selfRelease({ id: userId }, tr.hold.id, { type: 'nin', value: '32345678901', selfie_image: img() }, '1357'), { code: 'hold_closed' }, 'cannot be used twice');
});

test('another customer cannot see or release my hold', async () => {
  const { tr } = await heldCustomer('08022220004', '42345678901');
  const other = await login('08022220099', dev('08022220099', 'A'));
  await api('POST', '/v1/me/pin', { token: other, body: { pin: '2468' } });
  const r = await api('POST', `/v1/identity/holds/${tr.hold.id}/release`, { token: other, body: { type: 'nin', value: '42345678901', selfie_image: img(), pin: '2468' } });
  assert.equal(r.status, 404);
  assert.equal((await api('GET', '/v1/holds', { token: other })).body.data.length, 0);
});

test('compliance signals get a neutral reason and need a person (no tipping-off)', () => {
  assert.equal(userReason([{ code: 'sanctions_screening_hit' }, { code: 'new_device' }]), 'routine');
  assert.equal(userReason([{ code: 'device_shared_by_many_accounts' }]), 'routine');
  assert.equal(userReason([{ code: 'new_device' }, { code: 'new_beneficiary' }]), 'new_device');
  const h = ctx.holds.view({ id: 'hold_x', scope: 'transfer', ref_id: 'tr_x', status: 'open', reason: 'routine', amount: 100, currency: 'NGN', decide_by: Date.now() + 1000, created_at: Date.now() });
  assert.equal(h.can_self_release, false);
  assert.doesNotMatch(h.reason, /sanction|mule|shared/i);
  assert.match(h.next_step, /Nothing to do/);
});

test('a late decision escalates once and tells the customer, but never releases the money on its own', async () => {
  const { token, userId, tr } = await heldCustomer('08022220005', '52345678901');
  ctx.db.run('UPDATE holds SET decide_by = ? WHERE ref_id = ?', Date.now() - 1, tr.id);
  await ctx.payments.tick(); await ctx.payments.tick();
  const h = ctx.db.one('SELECT * FROM holds WHERE ref_id = ?', tr.id);
  assert.ok(h.escalated_at);
  assert.equal(h.status, 'open');
  assert.equal(ctx.db.one("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title = 'Sorry, we are late'", userId).c, 1);
  const t = (await api('GET', '/v1/transfers/' + tr.id, { token })).body;
  assert.equal(t.status, 'in_review');
  assert.match(t.status_message, /late deciding/);
  const q = await ops('GET', '/v1/ops/holds');
  const row = q.body.data.find(x => x.ref_id === tr.id);
  assert.ok(row && row.escalated && row.internal_reason, 'staff see it, escalated, with the internal reason');
  assert.equal((await api('GET', '/v1/ops/holds', { token })).status, 401, 'customers cannot read the queue');
});

test('a person decides: approve releases, decline returns the money and says so', async () => {
  const a = await heldCustomer('08022220006', '62345678901');
  await ops('POST', '/v1/ops/reviews/' + a.tr.id, { decision: 'approve' });
  assert.equal(ctx.db.one('SELECT status FROM holds WHERE ref_id = ?', a.tr.id).status, 'released');
  const b = await heldCustomer('08022220007', '72345678901');
  const before = await bal(b.token);
  await ops('POST', '/v1/ops/reviews/' + b.tr.id, { decision: 'reject' });
  const t = (await api('GET', '/v1/transfers/' + b.tr.id, { token: b.token })).body;
  assert.equal(t.status, 'reversed');
  assert.equal(t.hold.status, 'declined');
  assert.match(t.hold.message, /back in your wallet/);
  assert.equal(await bal(b.token), before + b.tr.total_debit);
});

test('a blocked transfer moves no money, keeps rule names private, and points to a person', async () => {
  const token = await login('08022220008', dev('08022220008', 'A'));
  await api('POST', '/v1/me/pin', { token, body: { pin: '1357' } });
  const u = ctx.db.one('SELECT id FROM users WHERE phone = ?', '+2348022220008');
  ctx.ledger.post({ type: 'SEED', userId: u.id, entries: [
    { account: ctx.ledger.sys('settlement:SANDBOX', 'NGN'), dir: 'D', amount: 50_000_00, currency: 'NGN' },
    { account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'C', amount: 50_000_00, currency: 'NGN' }] });
  const r = await api('POST', '/v1/transfers', { token, body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 1_000_00, pin: '1357', beneficiary: { name: 'Test Sanctioned', country: 'NG', bank_code: '058', account_number: '0123453333' } } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'blocked_by_risk');
  assert.match(r.body.error.message, /No money left your wallet/);
  assert.doesNotMatch(JSON.stringify(r.body), /sanction/i);
  assert.equal(r.body.error.help_topic, 'account_locked');
});

test('staff screen: holds come with the customer, the transfer and the internal risk codes, oldest deadline first', async () => {
  const { tr } = await heldCustomer('08022220009', '82345678901');
  const q = (await ops('GET', '/v1/ops/holds')).body.data;
  const row = q.find(x => x.ref_id === tr.id);
  assert.ok(row.transfer && row.transfer.beneficiary.name === 'Kola Ade');
  assert.ok(row.transfer.risk_score >= 60 && row.transfer.risk_reasons.some(r => r.code === 'new_device'));
  assert.match(row.user.phone, /^\+234\*{4}\d{3}$/, 'phone is masked');
  for (let i = 1; i < q.length; i++) assert.ok(Date.parse(q[i - 1].decide_by) <= Date.parse(q[i].decide_by));
});

test('staff decide a hold by name: release tells the customer, decline needs a reason, nobody decides twice', async () => {
  const a = await heldCustomer('08022220010', '92345678901');
  const dec = (id, body) => ops('POST', `/v1/ops/holds/${id}/decide`, body);
  assert.equal((await dec(a.tr.hold.id, { decision: 'release' })).body.error.code, 'invalid_agent');
  const r = await dec(a.tr.hold.id, { decision: 'release', agent: 'Bisi' });
  assert.ok(r.status < 300, JSON.stringify(r.body));
  assert.equal(r.body.status, 'released');
  assert.equal(r.body.decided_by, 'ops:Bisi');
  assert.equal(ctx.db.one("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title = 'Check passed'", a.userId).c, 1);
  assert.notEqual(ctx.db.one('SELECT status FROM transfers WHERE id = ?', a.tr.id).status, 'in_review');
  assert.equal((await dec(a.tr.hold.id, { decision: 'decline', agent: 'Tayo', note: 'changed my mind' })).body.error.code, 'hold_closed');
  assert.ok(ctx.db.one("SELECT 1 FROM audit WHERE actor = 'ops:Bisi' AND action = 'hold.release' AND subject = ?", a.tr.hold.id));

  const b = await heldCustomer('08022220011', '13345678901');
  assert.equal((await dec(b.tr.hold.id, { decision: 'decline', agent: 'Bisi' })).body.error.code, 'invalid_note');
  const d = await dec(b.tr.hold.id, { decision: 'decline', agent: 'Bisi', note: 'Customer says they did not send this' });
  assert.equal(d.body.status, 'declined');
  assert.equal(ctx.db.one('SELECT status FROM transfers WHERE id = ?', b.tr.id).status, 'reversed');
  assert.equal((await api('POST', `/v1/ops/holds/${b.tr.hold.id}/decide`, { token: b.token, body: { decision: 'release', agent: 'me' } })).status, 401, 'customers cannot decide');
});

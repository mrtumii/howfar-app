'use strict';
// complaints.md #1 "Support never answers".
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider } = require('../server/rails');

let ctx, server, base;
const tok = {};
async function api(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const ops = (m, p, body) => api(m, p, { body, headers: { 'x-ops-token': ctx.config.opsToken } });
async function login(phone) {
  await api('POST', '/v1/auth/otp:request', { body: { identifier: phone } });
  return (await api('POST', '/v1/auth/otp:verify', { body: { identifier: phone, code: '123456' } })).body.token;
}

test.before(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, publicUrl: 'http://test' };
  ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  seed(ctx);
  server = createServer(ctx);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  tok.amina = await login('08000000001');
  tok.blessing = await login('+234 800 000 0002');
});
test.after(() => server.close());

let trId, caseId;
test('help on a transfer: case number, owner and a reply-by time right away, transaction attached', async () => {
  const t = await api('POST', '/v1/transfers', { token: tok.amina, body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 3_000_00, pin: '2580', beneficiary: { name: 'Ada Obi', country: 'NG', bank_code: '058', account_number: '0123459999' } } });
  trId = t.body.id;
  const before = Date.now();
  const r = await api('POST', '/v1/support/cases', { token: tok.amina, body: { topic: 'money_missing', message: 'Ada says she has not received it', ref_kind: 'transfer', ref_id: trId } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  caseId = r.body.id;
  assert.match(r.body.number, /^HF-\d{6}$/);
  assert.equal(r.body.owner, 'Howfar Support');
  const due = Date.parse(r.body.reply_by);
  assert.ok(due > before && due <= before + 2 * 3600_000 + 5000, 'money problems get a 2 hour promise');
  assert.match(r.body.promise, /A person will reply by .* WAT/);
  assert.deepEqual(r.body.ref, { kind: 'transfer', id: trId });
  assert.equal(r.body.messages[0].author, 'user');
  assert.equal(r.body.messages[1].author, 'system', 'the acknowledgement is labelled as automatic, not as a person');
  assert.match(r.body.messages[1].body, /Never share your PIN or OTP/);
});

test('a second tap on the same transaction adds to the same case', async () => {
  const r = await api('POST', '/v1/support/cases', { token: tok.amina, body: { topic: 'money_missing', message: 'Still nothing, please help', ref_kind: 'transfer', ref_id: trId } });
  assert.equal(r.body.id, caseId);
  assert.equal(r.body.messages.filter(m => m.author === 'user').length, 2);
  assert.equal((await api('GET', '/v1/support/cases', { token: tok.amina })).body.data.length, 1);
});

test("you can't open help on, or read, someone else's transaction or case", async () => {
  assert.equal((await api('POST', '/v1/support/cases', { token: tok.blessing, body: { topic: 'money_missing', message: 'not mine at all', ref_kind: 'transfer', ref_id: trId } })).status, 404);
  assert.equal((await api('GET', '/v1/support/cases/' + caseId, { token: tok.blessing })).status, 404);
});

test('ops sees the queue ordered by deadline, replies with a name, user is notified', async () => {
  const q = await ops('GET', '/v1/ops/support');
  assert.ok(q.body.data.some(c => c.id === caseId));
  assert.equal((await ops('POST', `/v1/ops/support/${caseId}/reply`, { body: 'We have asked the bank for the session ID.' })).status, 400, 'an unsigned reply is refused');
  const r = await ops('POST', `/v1/ops/support/${caseId}/reply`, { body: 'We have asked the receiving bank. Update within 2 hours.', agent: 'Chioma' });
  assert.equal(r.body.status, 'waiting_on_customer');
  assert.equal(r.body.owner, 'Chioma');
  const n = (await api('GET', '/v1/notifications', { token: tok.amina })).body.data;
  assert.ok(n.some(x => x.kind === 'support' && x.ref === caseId && /Reply on HF-/.test(x.title)));
  const back = await api('POST', `/v1/support/cases/${caseId}/messages`, { token: tok.amina, body: { message: 'Thank you' } });
  assert.equal(back.body.status, 'open', 'a customer reply puts it back in the queue with a new deadline');
  const done = await ops('POST', `/v1/ops/support/${caseId}/reply`, { body: 'Delivered, session ID sent to you.', agent: 'Chioma', resolve: true });
  assert.equal(done.body.status, 'resolved');
  assert.equal((await ops('GET', '/v1/ops/support')).body.stats.answered_on_time, 1);
});

test('nobody answers in time: flagged once, user told honestly', async () => {
  const r = await api('POST', '/v1/support/cases', { token: tok.blessing, body: { topic: 'other', message: 'How do I change my Howtag?' } });
  assert.ok(Date.parse(r.body.reply_by) - Date.now() > 7 * 3600_000, 'non-money questions get the 8 hour promise');
  ctx.db.run('UPDATE support_cases SET reply_by = 0 WHERE id = ?', r.body.id);
  await ctx.payments.tick(); await ctx.payments.tick();
  const c = (await api('GET', '/v1/support/cases/' + r.body.id, { token: tok.blessing })).body;
  assert.equal(c.overdue, true);
  assert.match(c.promise, /late replying/);
  assert.equal(c.messages.filter(m => /late replying/.test(m.body)).length, 1);
  assert.equal((await ops('GET', '/v1/ops/support')).body.stats.overdue, 1);
});

test('bad input is refused with a plain reason', async () => {
  assert.equal((await api('POST', '/v1/support/cases', { token: tok.blessing, body: { topic: 'other', message: 'hi' } })).status, 400);
  assert.equal((await api('POST', '/v1/support/cases', { token: tok.blessing, body: { topic: 'nope', message: 'hello there' } })).status, 400);
  assert.equal((await api('POST', '/v1/support/cases', { token: tok.blessing, body: { topic: 'other', message: 'x'.repeat(2001) } })).status, 400);
  assert.equal((await api('GET', '/v1/support/cases')).status, 401);
});

test('staff screen: served at /staff/ with no-store and noindex; case detail includes the transaction', async () => {
  const page = await fetch(base + '/staff/');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  assert.match(await page.text(), /Howfar Support/);
  assert.equal((await fetch(base + '/staff/../server/app.js')).status !== 200, true);
  const c = (await ops('GET', '/v1/ops/support/' + caseId)).body;
  assert.equal(c.transaction.type, 'transfer');
  assert.equal(c.transaction.id, trId);
  assert.match(c.user.phone, /\*\*\*\*/);
  assert.equal((await api('GET', '/v1/ops/support/' + caseId)).status, 401);
});

'use strict';
// complaints.md #2 "Debited, but it never arrived and no refund": every transfer ends in a status the user can act on.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider } = require('../server/rails');

let ctx, server, base, token;
async function api(method, path, { body, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const ngn = async () => (await api('GET', '/v1/wallets')).body.wallets.find(w => w.currency === 'NGN').balance;
const send = (account_number, amount = 5_000_00, key) => api('POST', '/v1/transfers', {
  body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount, pin: '2580', beneficiary: { name: 'Ada Obi', country: 'NG', bank_code: '058', account_number } },
  headers: key ? { 'idempotency-key': key } : {} });
const get = async id => (await api('GET', '/v1/transfers/' + id)).body;
const books = () => { for (const [c, v] of Object.entries(ctx.ledger.trialBalance())) assert.ok(v.balanced, c + ' unbalanced'); };

test.before(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, publicUrl: 'http://test', transferDelayAfterMs: 0, transferResolveWithinMs: 60 * 60_000 };
  ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  seed(ctx);
  server = createServer(ctx);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  await fetch(base + '/v1/auth/otp:request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: '08000000001' }) });
  token = (await (await fetch(base + '/v1/auth/otp:verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: '08000000001', code: '123456' }) })).json()).token;
});
test.after(() => server.close());

test('delivered NIP transfer shows a session ID the recipient bank can trace', async () => {
  const r = await send('0123456789'); assert.equal(r.status, 201, JSON.stringify(r.body));
  await ctx.payments.tick(); await ctx.payments.tick();
  const t = await get(r.body.id);
  assert.equal(t.status, 'settled');
  assert.match(t.session_id, /^\d{30}$/);
  assert.match(t.status_message, new RegExp('Delivered to Ada Obi.*' + t.session_id));
  assert.ok(t.timeline.at(-1).note.includes(t.session_id));
  books();
});

test('failed transfer says the money is back, and it is', async () => {
  const before = await ngn();
  const r = await send('0123450000');
  await ctx.payments.tick(); await ctx.payments.tick();
  const t = await get(r.body.id);
  assert.equal(t.status, 'reversed');
  assert.match(t.status_message, /back in your wallet/);
  assert.equal(await ngn(), before);
  books();
});

test('bank never answers: user is told once, given a deadline, money is NOT reversed blindly', async () => {
  const before = await ngn();
  const r = await send('0123459999');
  for (let i = 0; i < 4; i++) await ctx.payments.tick();
  const t = await get(r.body.id);
  assert.equal(t.status, 'processing');
  assert.equal(t.timeline.filter(e => e.status === 'delayed').length, 1, 'delay notice is posted once, not on every poll');
  assert.ok(t.resolve_by && Date.parse(t.resolve_by) > Date.now());
  assert.match(t.status_message, /confirm delivery or return/);
  assert.notEqual(t.status_message, 'On its way to Ada Obi.');
  assert.equal(await ngn(), before - t.total_debit, 'still debited: reversing an unconfirmed payout could pay twice');
  const ops = await api('GET', '/v1/ops/stuck-transfers', { headers: { 'x-ops-token': ctx.config.opsToken } });
  assert.ok(ops.body.data.some(x => x.id === t.id && !x.escalated));
  books();
});

test('past the deadline it escalates to ops and tells the user who is chasing it', async () => {
  ctx.config.transferResolveWithinMs = 0;
  const r = await send('0223459999');
  for (let i = 0; i < 3; i++) await ctx.payments.tick();
  const t = await get(r.body.id);
  assert.equal(t.timeline.filter(e => e.status === 'escalated').length, 1);
  assert.match(t.status_message, /chasing the receiving bank/);
  const ops = await api('GET', '/v1/ops/stuck-transfers', { headers: { 'x-ops-token': ctx.config.opsToken } });
  assert.ok(ops.body.data.some(x => x.id === t.id && x.escalated));
  ctx.config.transferResolveWithinMs = 60 * 60_000;
});

test('double tap with the same idempotency key debits once', async () => {
  const before = await ngn();
  const [a, b] = await Promise.all([send('0123456780', 1_000_00, 'tap-1'), send('0123456780', 1_000_00, 'tap-1')]);
  assert.equal(a.body.id, b.body.id);
  assert.equal(await ngn(), before - a.body.total_debit);
});

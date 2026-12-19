'use strict';
// complaints.md #2 for bills: "whenever i purchase electricity either it's on pending or the token is incomplete".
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
const meter = (customer, amount = 2_000_00) => api('POST', '/v1/bills', { body: { category: 'electricity', item_code: 'IKEDC-PREPAID', customer, amount, pin: '2580' } });
const bill = async id => (await api('GET', '/v1/bills')).body.data.find(b => b.id === id);
const due = () => ctx.db.run('UPDATE bill_payments SET settle_at = 0 WHERE settle_at IS NOT NULL');
const ops = path => api('GET', path, { headers: { 'x-ops-token': ctx.config.opsToken } });

test.before(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, publicUrl: 'http://test', billDelayAfterMs: 0 };
  ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  seed(ctx);
  server = createServer(ctx);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  await fetch(base + '/v1/auth/otp:request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: '08000000001' }) });
  token = (await (await fetch(base + '/v1/auth/otp:verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: '08000000001', code: '123456' }) })).json()).token;
});
test.after(() => server.close());

test('normal prepaid purchase: done, token in the message', async () => {
  const r = await meter('45012345671'); assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'successful');
  assert.match(r.body.status_message, new RegExp('Your token is ' + r.body.token));
});

test('biller never answers: told once with a refund deadline, not refunded blind, visible to ops', async () => {
  const before = await ngn();
  const r = await meter('45012349999');
  assert.equal(r.body.status, 'processing');
  for (let i = 0; i < 3; i++) { due(); await ctx.payments.tick(); }
  const b = await bill(r.body.id);
  assert.equal(b.status, 'processing');
  assert.match(b.status_message, /full refund of ₦2,100\.00 by .* WAT/);
  assert.ok(b.resolve_by);
  assert.equal(ctx.db.all("SELECT * FROM notifications WHERE kind = 'bill_delayed' AND ref = ?", r.body.id).length, 1, 'one notice, not one per poll');
  assert.equal(await ngn(), before - 2_100_00);
  assert.ok((await ops('/v1/ops/stuck-bills')).body.data.some(x => x.id === r.body.id));
});

test('paid but token missing: not shown as done; token fetched on requery and user notified', async () => {
  const r = await meter('45012348888');
  assert.equal(r.body.status, 'successful');
  assert.equal(r.body.token, null);
  assert.match(r.body.status_message, /token has not arrived yet/);
  assert.ok((await ops('/v1/ops/stuck-bills')).body.data.some(x => x.id === r.body.id));
  due(); await ctx.payments.tick();
  const b = await bill(r.body.id);
  assert.match(b.token, /^\d{4}(-\d{4}){4}$/);
  assert.match(b.status_message, /Your token is/);
  assert.ok(!(await ops('/v1/ops/stuck-bills')).body.data.some(x => x.id === r.body.id));
});

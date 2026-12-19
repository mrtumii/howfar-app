'use strict';
// complaints.md #5 "Money deducted that I didn't approve or understand".
// Every naira out of a wallet has a recorded consent (PIN, card, standing permission), a plain reason, the fee that was
// shown before confirming, and a "Question this" path. Automatic debits are opt-in and announced.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider } = require('../server/rails');

let ctx, server, base;
const tok = {}, devOf = new Map();
async function api(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token, 'x-howfar-device': devOf.get(token) } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const ops = (m, p, body) => api(m, p, { body, headers: { 'x-ops-token': ctx.config.opsToken } });
async function login(phone) {
  const device = 'dev_' + phone.replace(/\D/g, '') + '_' + 'x'.repeat(10);
  await ctx.core.requestOtp(phone);
  const t = ctx.core.verifyOtp(phone, '123456', {}, device).token;
  devOf.set(t, device);
  return t;
}
const user = (phone) => ctx.db.one('SELECT * FROM users WHERE phone = ?', phone);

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

test('the ledger refuses any wallet debit that has no consent record; money in needs none', () => {
  const u = user('+2348000000001');
  assert.throws(() => ctx.ledger.post({ type: 'MYSTERY_FEE', userId: u.id, entries: [
    { account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'D', amount: 1_000_00, currency: 'NGN' },
    { account: ctx.ledger.sys('fees', 'NGN'), dir: 'C', amount: 1_000_00, currency: 'NGN' }] }), { code: 'no_consent' });
  assert.throws(() => ctx.ledger.post({ type: 'MYSTERY_FEE', userId: u.id, consent: { kind: 'because' }, entries: [
    { account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'D', amount: 1_000_00, currency: 'NGN' },
    { account: ctx.ledger.sys('fees', 'NGN'), dir: 'C', amount: 1_000_00, currency: 'NGN' }] }), { code: 'no_consent' }, 'only known consent kinds count');
  ctx.ledger.post({ type: 'SEED', userId: u.id, entries: [
    { account: ctx.ledger.sys('settlement:SANDBOX', 'NGN'), dir: 'D', amount: 1_00, currency: 'NGN' },
    { account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'C', amount: 1_00, currency: 'NGN' }] });
});

test('every debit in history says why, how it was agreed, and the fee that was shown first', async () => {
  const q = await api('POST', '/v1/transfers/quote', { token: tok.amina, body: { source_currency: 'NGN', dest_currency: 'NGN', dest_country: 'NG', amount: 10_000_00 } });
  const quotedFee = (q.body.options || q.body.data || []).find(o => o.rail === 'NIP')?.fee;
  assert.ok(quotedFee != null, JSON.stringify(q.body).slice(0, 200));
  const t = await api('POST', '/v1/transfers', { token: tok.amina, body: { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 10_000_00, pin: '2580', beneficiary: { name: 'Ada Obi', country: 'NG', bank_code: '058', account_number: '0123456789' } } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  await api('POST', '/v1/p2p', { token: tok.amina, body: { to: '@blessing', amount: 2_000_00, currency: 'NGN', pin: '2580' } });
  const v = await api('POST', '/v1/vaults', { token: tok.amina, body: { name: 'Rent' } });
  await api('POST', `/v1/vaults/${v.body.id}/deposit`, { token: tok.amina, body: { amount: 1_000_00 } });
  const card = await api('POST', '/v1/cards', { token: tok.amina, body: { currency: 'NGN' } });
  await api('POST', `/v1/sandbox/cards/${card.body.id}/spend`, { token: tok.amina, body: { amount: 1_500_00, merchant: 'Jumia' } });
  const rows = (await api('GET', '/v1/activity?limit=50', { token: tok.amina })).body.data.filter(r => r.direction === 'out');
  assert.ok(rows.length >= 4, JSON.stringify(rows.map(r => r.type)));
  for (const r of rows) {
    assert.ok(r.reason, `${r.type} has a plain reason`);
    assert.ok(r.how_agreed && !/Recorded before/.test(r.how_agreed), `${r.type} says how it was agreed: ${r.how_agreed}`);
  }
  const payout = rows.find(r => r.type === 'PAYOUT');
  assert.equal(payout.how_agreed, 'You approved this with your PIN.');
  assert.equal(payout.fee, t.body.fee);
  assert.equal(payout.fee, quotedFee, 'fee in history equals the fee quoted before confirming');
  assert.match(payout.fee_note, /before you confirmed/);
  assert.match(rows.find(r => r.type === 'CARD_SPEND').how_agreed, /Howfar card ending \d{4}/);
  assert.match(rows.find(r => r.type === 'VAULT_IN').reason, /still yours/);
});

test('Ajo auto-debit is opt-in with the PIN: without it, a reminder and no debit; with it, a debit and a notice naming the day you agreed', async () => {
  const [amina, blessing, nkechi] = ['+2348000000001', '+2348000000002', null].map(p => p && user(p));
  const nk = ctx.db.one("SELECT * FROM users WHERE handle LIKE 'nkechi%'");
  assert.throws(() => ctx.products.createCircle(amina, { name: 'Bad pin', contribution: 1_000_00, size: 2, auto_debit: true }, '0000'), { code: 'pin_invalid' });
  const c = ctx.products.createCircle(amina, { name: 'Shop owners', contribution: 5_000_00, size: 3, auto_debit: true }, '2580');
  ctx.products.joinCircle(blessing, { code: c.join_code });                         // no auto-debit
  ctx.products.joinCircle(nk, { code: c.join_code, auto_debit: true }, '2580');
  const bal = (u) => ctx.ledger.balance(`wallet:${u.id}:NGN`);
  const [a0, b0, n0] = [bal(amina), bal(blessing), bal(nk)];
  ctx.db.run('UPDATE ajo_circles SET next_due_at = 0 WHERE id = ?', c.id);
  await ctx.products.tick();
  assert.equal(bal(blessing), b0, 'no consent, no debit');
  assert.ok(ctx.db.one("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'Shop owners: your%' AND body LIKE 'Auto-debit is off%'", blessing.id), 'told it is due instead');
  assert.equal(bal(nk), n0 - 5_000_00);
  assert.equal(bal(amina), a0 - 5_000_00);
  const notice = ctx.db.one("SELECT * FROM notifications WHERE user_id = ? AND kind = 'debit' ORDER BY created_at DESC", nk.id);
  assert.match(notice.body, /as you turned on for this circle on \d{1,2} \w{3} \d{4}/);
  const row = ctx.payments.activityItem(nk.id, notice.ref);
  assert.equal(row.automatic, true);
  assert.match(row.how_agreed, /You turned auto-debit on on/);
  // The standing permission is listed, and turning it off stops the next one.
  const list = (await api('GET', '/v1/me/consents', { token: tok.amina })).body.data;
  const mine = list.find(x => x.kind === 'ajo_auto_debit' && x.ref === c.id);
  assert.ok(mine && mine.can_turn_off && mine.since);
  const off = await api('POST', `/v1/ajo/${c.id}/auto-debit`, { token: tok.amina, body: { on: false } });
  assert.equal(off.body.your_auto_debit, false);
  assert.ok(!(await api('GET', '/v1/me/consents', { token: tok.amina })).body.data.some(x => x.ref === c.id));
});

test('"Question this" opens a help request on that exact debit; staff see the reason and how it was agreed; nobody can question someone else\'s', async () => {
  const row = (await api('GET', '/v1/activity?limit=50', { token: tok.amina })).body.data.find(r => r.type === 'PAYOUT');
  const r = await api('POST', '/v1/support/cases', { token: tok.amina, body: { topic: 'charge', message: 'I do not recognise this', ref_kind: 'txn', ref_id: row.transaction_id } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const staff = await ops('GET', '/v1/ops/support/' + r.body.id);
  assert.equal(staff.body.transaction.type, 'txn');
  assert.equal(staff.body.transaction.how_agreed, 'You approved this with your PIN.');
  const other = await api('POST', '/v1/support/cases', { token: tok.blessing, body: { topic: 'charge', message: 'not mine at all', ref_kind: 'txn', ref_id: row.transaction_id } });
  assert.equal(other.status, 404);
});

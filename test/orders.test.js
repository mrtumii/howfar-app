'use strict';
// Bills-only mode: pay per purchase at Paystack, deliver with VTpass, refund the card or bank when it fails. No wallet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');

const ENV = { STAGE: 'beta', LAUNCH_MODE: 'bills', PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_test_x', BILLS_PROVIDER: 'vtpass', VTPASS_API_KEY: 'a', VTPASS_PUBLIC_KEY: 'b', VTPASS_SECRET_KEY: 'c' };
function world() {
  const w = { pay: 'success', bill: { code: '000', content: { transactions: { status: 'delivered' } } }, refund: 'pending', refundHttp: 200, bought: [], refunds: [], calls: [] };
  const amounts = {};
  w.fetchImpl = async (url, init) => {
    const u = new URL(url), b = init.body ? JSON.parse(init.body) : null; w.calls.push(init.method + ' ' + u.pathname);
    const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (u.pathname === '/transaction/initialize') { amounts[b.reference] = Number(b.amount); return out({ data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'x', reference: b.reference } }); }
    if (u.pathname.startsWith('/transaction/verify/')) return out({ data: { id: 1, status: w.pay, amount: w.short ? 100 : amounts[u.pathname.split('/').pop()], currency: 'NGN' } });
    if (u.pathname === '/api/pay') { w.bought.push(b); return out(w.bill); }
    if (u.pathname === '/refund' && init.method === 'POST') { w.refunds.push(b); return out({ message: 'x', data: { status: w.refund } }, w.refundHttp); }
    if (u.pathname === '/refund') return out({ data: [{ reference: u.searchParams.get('reference'), status: w.refund }] });
    return out({ message: 'no route' }, 404);
  };
  w.ctx = createContext({ config: loadConfig(ENV), env: ENV, dbFile: ':memory:', fetchImpl: w.fetchImpl, log: () => {} });
  w.user = w.ctx.core.createUser({ phone: '+2348031112222', name: 'Ada' });
  w.buy = (amount = 500_00, key) => w.ctx.orders.create(w.user, { category: 'airtime', item_code: 'mtn|', customer: '08011111111', amount }, key);
  w.verify = (o) => w.ctx.payments.refreshCharge(w.user, o.charge_id);
  w.order = (o) => w.ctx.orders.view(w.ctx.orders.get(o.id));
  w.bal = (a) => w.ctx.ledger.balance(a + ':NGN');
  w.clean = () => { assert.ok(w.ctx.ledger.trialBalance().NGN.balanced); assert.equal(w.ctx.ledger.balance(`wallet:${w.user.id}:NGN`), 0, 'no customer balance, ever'); };
  return w;
}

test('nothing is bought until the payment is verified; then it is bought once', async () => {
  const w = world(); w.pay = 'abandoned';
  const o = await w.buy(); assert.equal(o.status, 'awaiting_payment'); assert.match(o.checkout_url, /paystack/);
  await w.verify(o); assert.equal(w.bought.length, 0); assert.equal(w.order(o).status, 'awaiting_payment');
  w.pay = 'success'; await Promise.all([w.verify(o), w.verify(o), w.ctx.payments.tick()]);
  assert.equal(w.bought.length, 1); assert.equal(w.bought[0].phone, '08011111111');
  assert.equal(w.order(o).status, 'successful'); assert.equal(w.bal('in_flight'), 0); assert.equal(w.bal('settlement:PAYSTACK'), 500_00); w.clean();
});

test('double tap with one key makes one order and one checkout', async () => {
  const w = world(); const [a, b] = await Promise.all([w.buy(500_00, 'k'), w.buy(500_00, 'k')]);
  assert.equal(a.id, b.id); assert.equal(w.calls.filter(c => c === 'POST /transaction/initialize').length, 1);
});

test('biller refuses: refunded once to the card or bank, honest status until it lands', async () => {
  const w = world(); w.bill = { code: '018', response_description: 'LOW WALLET BALANCE' };
  const o = await w.buy(); await w.verify(o);
  let v = w.order(o); assert.equal(v.status, 'reversed'); assert.equal(v.refund_status, 'pending'); assert.match(v.status_message, /on its way to the card or bank/); assert.ok(!/wallet/i.test(v.status_message));
  assert.deepEqual(w.refunds, [{ transaction: o.charge_id, amount: 500_00, reference: 'rf_' + o.id }]);
  assert.equal(w.bal('refunds_due'), 500_00); assert.equal(w.ctx.orders.openRefunds().length, 1);
  w.refund = 'processed'; w.ctx.orders.nudgeRefund('rf_' + o.id); await w.ctx.payments.tick(); await w.ctx.payments.tick();
  v = w.order(o); assert.equal(v.refund_status, 'processed'); assert.equal(w.bal('refunds_due'), 0); assert.equal(w.bal('settlement:PAYSTACK'), 0); assert.equal(w.refunds.length, 1); w.clean();
});

test('refund refused by Paystack is kept as owed and tried again with the same reference; a 409 is not a second refund', async () => {
  const w = world(); w.bill = { code: '016' }; w.refundHttp = 400;
  const o = await w.buy(); await w.verify(o); assert.equal(w.order(o).refund_status, 'due'); assert.equal(w.bal('refunds_due'), 500_00);
  w.refundHttp = 409; w.refund = 'processed'; w.ctx.db.run('UPDATE bill_payments SET refund_at = 0'); await w.ctx.payments.tick();
  assert.equal(w.refunds[0].reference, w.refunds[1].reference); assert.equal(w.order(o).refund_status, 'processed'); assert.equal(w.bal('refunds_due'), 0); w.clean();
});

test('biller unclear: neither refunded nor bought again', async () => {
  const w = world(); w.bill = { code: '099' }; const o = await w.buy(); await w.verify(o); await w.verify(o);
  assert.equal(w.order(o).status, 'processing'); assert.equal(w.bought.length, 1); assert.equal(w.refunds.length, 0);
});

test('paid after we stopped waiting, or on a second card: still delivered', async () => {
  for (const s of ['expired', 'failed']) {
    const w = world(); w.pay = 'abandoned'; const o = await w.buy();
    w.ctx.db.run('UPDATE charges SET status = ? WHERE id = ?', s, o.charge_id); await w.ctx.orders.tick(); assert.equal(w.order(o).status, 'canceled');
    w.pay = 'success'; w.ctx.payments.reopenCharge(o.charge_id); w.ctx.payments.nudgeCharge(o.charge_id); await w.ctx.payments.tick();
    assert.equal(w.order(o).status, 'successful'); assert.equal(w.bought.length, 1); w.ctx.payments.reopenCharge(o.charge_id); await w.ctx.payments.tick(); assert.equal(w.bought.length, 1);
  }
});

test('server stopped between payment and purchase: bought on restart', async () => {
  const w = world(); const o = await w.buy(); const real = w.ctx.products.deliverBill; w.ctx.products.deliverBill = async () => {};
  await w.verify(o); assert.equal(w.bought.length, 0); w.ctx.products.deliverBill = real;
  w.ctx.db.run('UPDATE bill_payments SET updated_at = 0'); await w.ctx.payments.tick(); assert.equal(w.bought.length, 1); assert.equal(w.order(o).status, 'successful');
});

test('wrong amount paid is held for a person; daily cap applies', async () => {
  const w = world(); w.short = true; const o = await w.buy(); await w.verify(o); assert.equal(w.bought.length, 0); assert.match(w.order(o).status_message, /person is checking/);
  await assert.rejects(world().buy(50_001_00), /up to ₦50,000/);
  const x = world(); await x.verify(await x.buy(49_000_00)); await assert.rejects(x.buy(2_000_00), /₦1,000\.00 left/);
});

test('server refuses everything but airtime and bills in this mode, and orders do not exist with the wallet on', async () => {
  const w = world(); const srv = createServer(w.ctx); await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`; await w.ctx.core.requestOtp('08031112222'); const { token } = w.ctx.core.verifyOtp('08031112222', '123456');
  const call = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: b && JSON.stringify(b) }); return [r.status, await r.json()]; };
  try {
    for (const [m, p] of [['POST', '/v1/wallets/fund'], ['GET', '/v1/wallets'], ['POST', '/v1/p2p'], ['POST', '/v1/transfers'], ['POST', '/v1/fx/quotes'], ['POST', '/v1/bills'], ['POST', '/v1/virtual-accounts'], ['POST', '/v1/business'], ['POST', '/v1/payment_intents'], ['POST', '/v1/sandbox/inbound'], ['POST', '/v1/vaults'], ['POST', '/v1/credit/loans'], ['POST', '/v1/ajo'], ['POST', '/v1/cards']])
      assert.equal((await call(m, p, m === 'POST' ? {} : undefined))[0], 403, p);
    assert.equal((await call('GET', '/v1/meta'))[1].features.wallet, false);
    const [s, o] = await call('POST', '/v1/bills/orders', { category: 'airtime', item_code: 'mtn|', customer: '08011111111', amount: 200_00 }); assert.equal(s, 201, JSON.stringify(o));
    assert.equal((await call('GET', '/v1/bills/orders/' + o.id))[1].id, o.id);
    assert.equal((await call('POST', '/v1/me/close', {}))[0], 201, 'account can be closed without a PIN');
  } finally { srv.close(); }
  assert.throws(() => loadConfig({ LAUNCH_MODE: 'bils' }), /LAUNCH_MODE/);
});

test('production still needs a licence or partner bank reference, in this mode too', () => {
  const p = { STAGE: 'production', LAUNCH_MODE: 'bills', IDENTITY_HASH_PEPPER: 'p', OPS_TOKEN: 't', PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_live_x', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k' };
  assert.throws(() => loadConfig(p), /SPONSOR_BANK_REF/);
});

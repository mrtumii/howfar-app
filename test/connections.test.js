'use strict';
// v2.2: account numbers (virtual accounts), saved cards, direct debit, credit bureau, VTpass and Mono adapters, licence gates.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider, VTpassProvider, MonoProvider, FlutterwaveProvider, DojahProvider, missingConfig } = require('../server/providers');
const { lagosStamp } = require('../server/providers/vtpass');

let ctx, amina, blessing, nkechi;
const U = (phone) => ctx.db.one('SELECT * FROM users WHERE phone = ?', phone);
const bal = (u) => ctx.ledger.balance(`wallet:${u.id}:NGN`);
const balanced = () => { for (const [c, v] of Object.entries(ctx.ledger.trialBalance())) assert.ok(v.balanced, c + ' unbalanced'); };

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url); calls.push({ method: init.method, path: u.pathname + u.search, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const h = routes[init.method + ' ' + u.pathname];
    if (!h) return new Response(JSON.stringify({ message: 'no route ' + init.method + ' ' + u.pathname }), { status: 404 });
    const [status, body] = typeof h === 'function' ? h(u, init) : h;
    return new Response(JSON.stringify(body), { status });
  };
  fn.calls = calls; return fn;
}

test.before(() => {
  ctx = createContext({ config: { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0 }, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  seed(ctx);
  amina = U('+2348000000001'); blessing = U('+2348000000002'); nkechi = U('+2348000000004');
});

test('virtual account: one per customer, bank transfer credited once after verification', async () => {
  const va = await ctx.collections.createVirtualAccount(nkechi, {});
  assert.match(va.account_number, /^\d{10}$/);
  assert.equal((await ctx.collections.createVirtualAccount(nkechi, {})).id, va.id);
  const b0 = bal(nkechi);
  const pid = ctx.providers.sandbox.recordInbound({ tx_ref: ctx.db.one('SELECT tx_ref FROM virtual_accounts WHERE id = ?', va.id).tx_ref, amount: 75_000_00 });
  const r = await ctx.collections.handleInbound(pid);
  assert.equal(r.credited, true);
  assert.equal(bal(nkechi), b0 + 75_000_00);
  assert.equal((await ctx.collections.handleInbound(pid)).reason, 'duplicate');      // webhook retried: no double credit
  assert.equal(bal(nkechi), b0 + 75_000_00);
  assert.equal((await ctx.collections.handleInbound('nope')).credited, false);
  assert.ok(ctx.products.agentDashboard(nkechi).float_account, 'agent sees float top-up account');
  balanced();
});

test('saved card: a ticked hosted card payment saves the token; auto-collect pays an overdue loan only with consent', async () => {
  const u = ctx.core.createUser({ phone: '+2348000000055', name: 'Tunde Card', tier: 3 }); ctx.core.setPin(u, '1357');
  const user = () => ctx.db.one('SELECT * FROM users WHERE id = ?', u.id);
  const chg = await ctx.payments.fund(user(), { amount: 2_000_00, method: 'card', save_card: true });
  await ctx.payments.settleCharge(ctx.db.one('SELECT * FROM charges WHERE id = ?', chg.id));
  const [pm] = ctx.collections.methods(user());
  assert.equal(pm.kind, 'card'); assert.equal(pm.autocollect, false);
  const loan = await ctx.products.applyLoan(user(), { amount: 10_000_00, term_days: 90, accept_terms: true }, '1357');
  // spend the wallet down, then make the first instalment due
  const spend = bal(user());
  ctx.ledger.post({ type: 'TEST_SPEND', userId: u.id, consent: { kind: 'user' }, entries: [{ account: ctx.ledger.wallet(u.id, 'NGN'), dir: 'D', amount: spend, currency: 'NGN' }, { account: ctx.ledger.sys('fees', 'NGN'), dir: 'C', amount: spend, currency: 'NGN' }] });
  const l = ctx.db.one('SELECT * FROM loans WHERE id = ?', loan.id);
  ctx.db.run('UPDATE loans SET installments = ? WHERE id = ?', JSON.stringify(JSON.parse(l.installments).map((i, n) => n === 0 ? { ...i, due_at: Date.now() - 1000 } : i)), loan.id);
  await ctx.products.tick();
  assert.equal(ctx.db.one("SELECT COUNT(*) n FROM charges WHERE user_id = ? AND purpose = 'loan'", u.id).n, 0, 'no consent, no collection');
  ctx.collections.setAutocollect(user(), pm.id, true, '1357');
  ctx.db.run('DELETE FROM collection_attempts');
  await ctx.products.tick();               // starts the token charge
  await ctx.payments.tick();               // verifies it, credits the wallet, repays the instalment
  const after = ctx.products.loans(user())[0];
  assert.ok(after.installments[0].paid_at, JSON.stringify(after.installments[0]));
  await ctx.products.tick();
  assert.equal(ctx.db.one("SELECT COUNT(*) n FROM charges WHERE user_id = ? AND purpose = 'loan'", u.id).n, 1, 'at most one attempt a day');
  balanced();
});

test('direct debit mandate: PIN, explicit maximum, activates, can be removed', async () => {
  await assert.rejects(ctx.collections.startMandate(blessing, { max_amount: 50_000_00 }, '0000'), /PIN/i);
  const m = await ctx.collections.startMandate(blessing, { max_amount: 50_000_00 }, '2580');
  assert.equal(m.status, 'pending'); assert.ok(m.next_action.url);
  const s = await ctx.collections.methodStatus(blessing, m.id);
  assert.equal(s.status, 'active'); assert.equal(s.autocollect, true);
  assert.deepEqual(await ctx.collections.removeMethod(blessing, m.id), { ok: true });
  assert.equal(ctx.collections.methods(blessing).length, 0);
});

test('credit bureau: a delinquent file blocks the loan; key facts are shown before acceptance', async () => {
  const u = ctx.core.createUser({ phone: '+2348000000056', name: 'Bad File', tier: 3 }); ctx.core.setPin(u, '1357');
  const prof = await ctx.products.creditCheck(ctx.db.one('SELECT * FROM users WHERE id = ?', u.id), { bvn: '22222222227' }, '1357');
  assert.equal(prof.eligible, false); assert.match(prof.reason, /overdue loan/);
  const q = ctx.products.loanQuote(amina, { amount: 30_000_00, term_days: 120 });
  assert.equal(q.total_repayable, 30_000_00 + 1_800_00); assert.equal(q.schedule.length, 4); assert.ok(q.apr_pct < 36 && q.apr_pct > 30, String(q.apr_pct));
  for (const p of ctx.products.creditProfile(amina).products) assert.ok(p.apr_pct < 36, `${p.term_days}d APR ${p.apr_pct}`);
});

test('cooling-off: repaying in full within 3 days waives the interest', async () => {
  const u = ctx.core.createUser({ phone: '+2348000000057', name: 'Quick Payer', tier: 3 }); ctx.core.setPin(u, '1357');
  const user = () => ctx.db.one('SELECT * FROM users WHERE id = ?', u.id);
  const loan = await ctx.products.applyLoan(user(), { amount: 10_000_00, term_days: 90, accept_terms: true }, '1357');
  const r = ctx.products.repayLoan(user(), loan.id, {}, '1357');
  assert.equal(r.status, 'repaid'); assert.equal(r.interest, 0); assert.equal(bal(user()), 0);
  balanced();
});

test('production: regulated features switch off without licence references, and the server refuses to boot without a fund holder', () => {
  const live = { STAGE: 'production', IDENTITY_HASH_PEPPER: 'p', OPS_TOKEN: 't', PAYMENTS_PROVIDER: 'flutterwave', FLW_SECRET_KEY: 'k', FLW_SECRET_HASH: 'h', BILLS_PROVIDER: 'flutterwave', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k' };
  assert.throws(() => loadConfig(live), /CBN_LICENCE_REF or SPONSOR_BANK_REF/);
  const c = loadConfig({ ...live, SPONSOR_BANK_REF: 'Partner MFB agreement 2026-11' });
  assert.deepEqual(c.features, { agents: false, loans: false, ajo: false, bills: true });
  const full = loadConfig({ ...live, SPONSOR_BANK_REF: 'x', AGENT_BANKING_REF: 'x', LENDER_NAME: 'Acme Finance', FCCPC_REGISTRATION_REF: 'FCCPC/DLR/0001', AJO_CUSTODIAN_REF: 'x' });
  assert.deepEqual(full.features, { agents: true, loans: true, ajo: true, bills: true });
  assert.deepEqual(missingConfig({ BILLS_PROVIDER: 'vtpass', DIRECT_DEBIT_PROVIDER: 'mono', CREDIT_BUREAU_PROVIDER: 'dojah' }).sort(),
    ['DOJAH_APP_ID', 'DOJAH_SECRET_KEY', 'MONO_SECRET_KEY', 'MONO_WEBHOOK_SECRET', 'VTPASS_API_KEY', 'VTPASS_PUBLIC_KEY', 'VTPASS_SECRET_KEY']);
});

test('VTpass: catalog, meter verify, prepaid token, requery and auth headers', async () => {
  const f = fakeFetch({
    'GET /api/service-variations': [200, { content: { variations: [{ variation_code: 'mtn-10mb-100', name: '100MB 1 day', variation_amount: '100.00', fixedPrice: 'Yes' }] } }],
    'POST /api/merchant-verify': [200, { code: '000', content: { Customer_Name: 'MUSA ABDULLAHI', Address: 'Ikeja' } }],
    'POST /api/pay': [200, { code: '000', content: { transactions: { status: 'delivered' } }, purchased_code: 'Token : 1234-5678-9012-3456-7890', units: '22.4' }],
    'POST /api/requery': [200, { code: '099' }]
  });
  const env = { VTPASS_API_KEY: 'ak', VTPASS_PUBLIC_KEY: 'PK_x', VTPASS_SECRET_KEY: 'SK_x' };
  const p = new VTpassProvider({ env, fetchImpl: f, clock: () => new Date('2026-11-30T21:05:00Z') });
  const data = await p.billCatalog('data');
  assert.equal(data[0].amount, 100_00); assert.equal(data[0].item_code, 'mtn-data|mtn-10mb-100');
  assert.equal(f.calls[0].headers['public-key'], 'PK_x'); assert.equal(f.calls[0].headers['secret-key'], undefined);
  const items = await p.billCatalog('electricity');
  const v = await p.validateBill(items[0], '45012345678');
  assert.deepEqual([v.valid, v.customer_name], [true, 'MUSA ABDULLAHI']);
  const last = () => f.calls[f.calls.length - 1];
  assert.equal(last().headers['secret-key'], 'SK_x'); assert.equal(last().body.type, 'prepaid');
  const r = await p.payBill({ ref: 'bill_abc123', item: items[0], customer: '45012345678', amount: 5_000_00, phone: '+2348031234567', createdAt: Date.parse('2026-11-30T21:05:00Z') });
  assert.deepEqual([r.status, r.token, r.units], ['successful', '1234-5678-9012-3456-7890', '22.4 kWh']);
  assert.equal(last().body.request_id, '202611302205billabc123');      // Lagos time first, then our bill id
  assert.equal(last().body.amount, 5000); assert.equal(last().body.phone, '08031234567');
  assert.equal((await p.verifyBill('202611302205billabc123')).status, 'pending');
  assert.equal(lagosStamp(new Date('2026-12-31T23:30:00Z')), '202701010030');
});

test('Flutterwave: billers API payment, static virtual account, transaction verify, tokenized charge', async () => {
  const f = fakeFetch({
    'GET /v3/bills/UTILITYBILLS/billers': [200, { data: [{ biller_code: 'BIL112', name: 'EKEDC PREPAID TOPUP' }] }],
    'GET /v3/billers/BIL112/items': [200, { data: [{ item_code: 'UB157', name: 'EKEDC PREPAID TOPUP', amount: 0, fee: 100, label_name: 'Meter Number' }] }],
    'POST /v3/billers/BIL112/items/UB157/payment': [200, { status: 'success', data: { code: '200', recharge_token: '1111-2222', reference: 'bill_1' } }],
    'POST /v3/virtual-account-numbers': [200, { status: 'success', data: { response_code: '02', account_number: '7824822527', bank_name: 'WEMA BANK', order_ref: 'URF_1' } }],
    'GET /v3/transactions/555/verify': [200, { status: 'success', data: { id: 555, tx_ref: 'va_1', amount: 1500, currency: 'NGN', status: 'successful', payment_type: 'bank_transfer' } }],
    'POST /v3/tokenized-charges': [200, { status: 'success', data: { status: 'successful' } }]
  });
  const p = new FlutterwaveProvider({ env: { FLW_SECRET_KEY: 'FLWSECK_TEST-x', FLW_SECRET_HASH: 'h' }, fetchImpl: f, publicUrl: 'https://api.example.com' });
  const [item] = await p.billCatalog('electricity');
  assert.deepEqual([item.biller_code, item.item_code, item.fee], ['BIL112', 'UB157', 100_00]);
  const pay = await p.payBill({ ref: 'bill_1', item, customer: '45012345678', amount: 5_000_00 });
  assert.deepEqual([pay.status, pay.token], ['successful', '1111-2222']);
  assert.equal(f.calls[2].body.customer_id, '45012345678'); assert.equal(f.calls[2].body.amount, 5000);
  const va = await p.createVirtualAccount({ ref: 'va_1', user: { id: 'u', name: 'Ngozi Bello' }, bvn: '22222222221' });
  assert.equal(va.account_number, '7824822527'); assert.equal(f.calls[3].body.is_permanent, true); assert.equal(f.calls[3].body.bvn, '22222222221');
  const t = await p.verifyTransaction('555');
  assert.deepEqual([t.status, t.amount, t.tx_ref], ['successful', 1500_00, 'va_1']);
  const c = await p.chargeToken({ ref: 'chg_9', token: 'flw-t1', amount: 2_500_00, currency: 'NGN', customer: { id: 'u' } });
  assert.equal(c.status, 'pending', 'still confirmed by verify_by_reference'); assert.equal(f.calls[5].body.amount, 2500);
});

test('Mono and Dojah: mandate flow, debit, webhook secret, bureau summary', async () => {
  const f = fakeFetch({
    'POST /v2/customers': [201, { data: { id: 'cus_1' } }],
    'POST /v2/payments/initiate': [200, { data: { id: 'mmc_1', mono_url: 'https://authorise.mono.co/x' } }],
    'GET /v3/payments/mandates/mmc_1': [200, { data: { status: 'approved', ready_to_debit: true, institution: { name: 'GTBank' }, account_number: '0123456789' } }],
    'POST /v3/payments/mandates/mmc_1/debit': [200, { data: { status: 'successful', reference: 'chg_1' } }],
    'GET /api/v1/credit_bureau': [200, { entity: { score: { totalNoOfDelinquentFacilities: [{ source: 'crc', value: 0 }, { source: 'firstCentral', value: 2 }], totalMonthlyInstallment: [{ source: 'crc', value: 15000 }], loanPerformance: [{ source: 'crc', value: [{ noOfNonPerforming: 1 }] }] } } }]
  });
  const m = new MonoProvider({ env: { MONO_SECRET_KEY: 'live_sk_x', MONO_WEBHOOK_SECRET: 'whs' }, fetchImpl: f, publicUrl: 'https://api.example.com' });
  const r = await m.createMandate({ ref: 'pm_1', user: { id: 'u', name: 'Ada Obi' }, bvn: '22222222221', maxAmount: 50_000_00, startDate: '2026-12-01', endDate: '2027-12-01' });
  assert.equal(r.next_action.url, 'https://authorise.mono.co/x'); assert.equal(f.calls[0].headers['mono-sec-key'], 'live_sk_x');
  assert.equal(f.calls[1].body.amount, 50_000_00); assert.equal(f.calls[1].body.type, 'recurring-debit');
  assert.deepEqual(await m.mandateStatus('mmc_1'), { status: 'active', bank: 'GTBank', last4: '6789' });
  assert.equal((await m.debit({ ref: 'chg_1', mandateId: 'mmc_1', amount: 10_000_00 })).status, 'successful');
  assert.equal(m.verifyWebhook({ 'mono-webhook-secret': 'whs' }), true); assert.equal(m.verifyWebhook({ 'mono-webhook-secret': 'whx' }), false);
  const d = new DojahProvider({ env: { DOJAH_APP_ID: 'a', DOJAH_SECRET_KEY: 's' }, fetchImpl: f });
  const s = await d.creditReport({ bvn: '22222222221' });
  assert.deepEqual([s.found, s.delinquent_facilities, s.non_performing, s.monthly_installments_ngn], [true, 2, 1, 15_000_00]);
});

test('API: meta exposes features and providers; account number and mandate endpoints work over HTTP', async () => {
  const { createServer } = require('../server/app');
  const srv = createServer(ctx); await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (m, p, body, tok) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); return [r.status, await r.json()]; };
  const [, meta] = await j('GET', '/v1/meta');
  assert.equal(meta.features.loans, true); assert.equal(meta.providers.bills, 'sandbox');
  await j('POST', '/v1/auth/otp:request', { identifier: '08000000002' });
  const [, auth] = await j('POST', '/v1/auth/otp:verify', { identifier: '08000000002', code: '123456' });
  const [s1, va] = await j('POST', '/v1/virtual-accounts', {}, auth.token);
  assert.equal(s1, 201, JSON.stringify(va));
  const [s2, inb] = await j('POST', '/v1/sandbox/virtual-accounts/inbound', { amount: 1_000_00 }, auth.token);
  assert.equal(s2, 201); assert.equal(inb.credited, true);
  const [s3, q] = await j('POST', '/v1/credit/quote', { amount: 10_000_00, term_days: 180 }, auth.token);
  assert.equal(s3, 201); assert.equal(q.schedule.length, 6); assert.equal(q.schedule_raw, undefined);
  srv.close();
});

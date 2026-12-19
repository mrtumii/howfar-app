'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, loadConfig } = require('../server/app');
const { seed } = require('../server/seed');
const { SandboxProvider } = require('../server/providers');

let ctx, amina, blessing, nkechi;
const U = (phone) => ctx.db.one('SELECT * FROM users WHERE phone = ?', phone);
const bal = (u) => ctx.ledger.balance(`wallet:${u.id}:NGN`);
const balanced = () => { for (const [c, v] of Object.entries(ctx.ledger.trialBalance())) assert.ok(v.balanced, c + ' unbalanced'); };

test.before(() => {
  ctx = createContext({ config: { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0 }, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: () => {} });
  seed(ctx);
  amina = U('+2348000000001'); blessing = U('+2348000000002'); nkechi = U('+2348000000004');
});

test('agent cash-in: code, two-sided confirmation, fee split, single use', () => {
  const agent = ctx.products.nearby({ lat: 6.60, lng: 3.35, amount: 20_000_00 })[0];
  assert.equal(agent.business_name, 'Mama Nkechi POS');
  assert.ok(agent.available);
  const a0 = bal(blessing), n0 = bal(nkechi);
  const c = ctx.products.initiateAgent(blessing, { agent_id: agent.id, amount: 20_000_00, kind: 'cash_in' });
  assert.match(c.code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  const r = ctx.products.confirmAgent(nkechi, { code: c.code.toLowerCase() }, '2580');
  assert.equal(r.kind, 'cash_in');
  assert.equal(bal(blessing), a0 + 20_000_00 - c.fee);
  assert.equal(bal(nkechi), n0 - 20_000_00 + r.commission);
  assert.throws(() => ctx.products.confirmAgent(nkechi, { code: c.code }, '2580'), /wrong or expired/);
  balanced();
});

test('agent cash-out debits at initiation and returns the money if the code expires', async () => {
  const agent = ctx.products.nearby({ lat: 6.60, lng: 3.35, kind: 'cash_out' })[0];
  const b0 = bal(blessing);
  const c = ctx.products.initiateAgent(blessing, { agent_id: agent.id, amount: 5_000_00, kind: 'cash_out' }, '2580');
  assert.equal(bal(blessing), b0 - c.debited);
  ctx.db.run("UPDATE agent_codes SET expires_at = 0 WHERE id = ?", c.id);
  await ctx.products.tick();
  assert.equal(bal(blessing), b0);
  const c2 = ctx.products.initiateAgent(blessing, { agent_id: agent.id, amount: 5_000_00, kind: 'cash_out' }, '2580');
  const n0 = bal(nkechi);
  ctx.products.confirmAgent(nkechi, { code: c2.code }, '2580');
  assert.ok(bal(nkechi) > n0 + 5_000_00 - 1);
  balanced();
});

test('loans: scored offer, disbursement, interest-first repayment, auto-debit when due', async () => {
  const prof = ctx.products.creditProfile(amina);
  assert.ok(prof.eligible, JSON.stringify(prof));
  assert.equal(prof.needs_bureau_check, true);
  await assert.rejects(ctx.products.applyLoan(amina, { amount: 20_000_00, term_days: 90 }, '2580'), /key facts/);
  const loan = await ctx.products.applyLoan(amina, { amount: 20_000_00, term_days: 90, accept_terms: true }, '2580');
  assert.equal(loan.installments.length, 3);
  assert.equal(loan.total, 20_000_00 + 950_00);
  await assert.rejects(ctx.products.applyLoan(amina, { amount: 5_000_00, term_days: 120, accept_terms: true }, '2580'), /Repay your current loan/);
  ctx.db.run('UPDATE loans SET created_at = ? WHERE id = ?', Date.now() - 4 * 86400_000, loan.id);   // past the cooling-off window
  const part = ctx.products.repayLoan(amina, loan.id, { amount: 900_00 }, '2580');
  assert.equal(part.outstanding, loan.total - 900_00);
  // make both instalments due, then the worker collects
  const l = ctx.db.one('SELECT * FROM loans WHERE id = ?', loan.id);
  ctx.db.run('UPDATE loans SET installments = ? WHERE id = ?', JSON.stringify(JSON.parse(l.installments).map(i => ({ ...i, due_at: Date.now() - 1000 }))), loan.id);
  await ctx.products.tick();
  assert.equal(ctx.products.loans(amina)[0].status, 'repaid');
  assert.equal(ctx.ledger.balance('loan:' + loan.id), 0);
  balanced();
});

test('ajo: circle fills, rounds collect, the pot rotates, auto-debit when due', async () => {
  const circle = ctx.products.createCircle(amina, { name: 'Market women', contribution: 10_000_00, frequency: 'weekly', size: 3 });
  ctx.products.joinCircle(blessing, { code: circle.join_code });
  const started = ctx.products.joinCircle(nkechi, { code: circle.join_code, auto_debit: true }, '2580'); // nkechi opts in to auto-debit
  assert.equal(started.status, 'active');
  const a0 = bal(amina);
  ctx.products.contribute(amina, circle.id, '2580');
  ctx.products.contribute(blessing, circle.id, '2580');
  ctx.db.run('UPDATE ajo_circles SET next_due_at = 0 WHERE id = ?', circle.id);
  await ctx.products.tick();          // nkechi is auto-debited, round 1 pays position 1 (amina)
  assert.equal(bal(amina), a0 - 10_000_00 + 30_000_00);
  const v = ctx.products.circleView(circle.id, amina.id);
  assert.equal(v.cycle, 2);
  assert.ok(v.members.find(m => m.you).received);
  assert.equal(ctx.ledger.balance('ajo:' + circle.id), 0);
  balanced();
});

test('bills: validated electricity purchase returns a token; a biller rejection refunds in full', async () => {
  const items = await ctx.products.billCatalog('electricity');
  const b0 = bal(blessing);
  const v = await ctx.products.validateBill('electricity', { item_code: items[0].item_code, customer: '45012345678' });
  assert.ok(v.valid);
  const bill = await ctx.products.payBill(blessing, { category: 'electricity', item_code: items[0].item_code, customer: '45012345678', amount: 5_000_00 }, '2580');
  assert.equal(bill.status, 'successful');
  assert.match(bill.token, /^\d{4}(-\d{4}){4}$/);
  assert.equal(bal(blessing), b0 - 5_000_00 - items[0].fee);
  await assert.rejects(ctx.products.payBill(blessing, { category: 'electricity', item_code: items[0].item_code, customer: '45012340000', amount: 5_000_00 }, '2580'), /not found/);
  const sb = ctx.providers.bills;
  const orig = sb.payBill; sb.payBill = async () => { const e = new Error('rejected'); e.retryable = false; throw e; };
  const b1 = bal(blessing);
  const r = await ctx.products.payBill(blessing, { category: 'airtime', item_code: 'MTN-AIRTIME', customer: '08031234567', amount: 1_000_00 }, '2580');
  sb.payBill = orig;
  assert.equal(r.status, 'reversed');
  assert.equal(bal(blessing), b1);
  balanced();
});

test('account closure: refused with money left, succeeds at zero and frees the phone number', () => {
  assert.throws(() => ctx.core.closeAccount(amina, '2580'), /balances/);
  const u = ctx.core.createUser({ phone: '+2348000000099', name: 'Temp User' });
  ctx.core.setPin(u, '4826');
  assert.deepEqual(ctx.core.closeAccount(ctx.db.one('SELECT * FROM users WHERE id = ?', u.id), '4826'), { closed: true });
  assert.equal(ctx.db.one("SELECT 1 x FROM users WHERE phone = '+2348000000099'"), undefined);
});

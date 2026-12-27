'use strict';
// complaints.md #1 "Support never answers": the people on duty are told, and the customer is told when they are answered.
const test = require('node:test'), assert = require('node:assert/strict');
const { createContext, loadConfig } = require('../server/app');

function world(extra = {}) {
  const env = { STAGE: 'beta', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k', SUPPORT_ALERT_PHONES: '+234 803 000 0009, 15150000000', PUBLIC_URL: 'https://api.test', ...extra };
  const sms = [], ctx = createContext({ config: loadConfig(env), env, dbFile: ':memory:', log: () => {}, fetchImpl: async (u, i) => { sms.push(JSON.parse(i.body)); return new Response('{"code":"ok"}'); } });
  const user = (phone, name) => ctx.core.createUser({ phone, name });
  const ada = user('+2348031112222', 'Ada Obi'), ask = (u = ada, message = 'My 5000 did not arrive') => ctx.support.open(u, { topic: 'money_missing', message });
  return { ctx, sms, user, ada, ask, settle: () => new Promise(r => setTimeout(r, 20)) };
}

test('a new request texts everyone on duty, without the customer\'s name or words', async () => {
  const w = world(), c = w.ask(); await w.settle();
  assert.deepEqual(w.sms.map(s => s.to), ['2348030000009', '15150000000']);
  assert.match(w.sms[0].sms, new RegExp(c.number)); assert.match(w.sms[0].sms, /reply by .*WAT/); assert.match(w.sms[0].sms, /https:\/\/api\.test\/staff\//); assert.doesNotMatch(w.sms[0].sms, /Ada|5000/);
});

test('a rush of requests is one text now and one summary later, not one each', async () => {
  const w = world(); w.ask(); for (let i = 1; i < 6; i++) w.ask(w.user('+23480311133' + i + '0', 'U' + i)); await w.settle(); assert.equal(w.sms.length, 2);
  w.ctx.support.tick(); await w.settle(); assert.equal(w.sms.length, 2);
  w.ctx.support.alertedAt -= 6 * 60_000; w.ctx.support.tick(); w.ctx.support.tick(); await w.settle(); assert.equal(w.sms.length, 4); assert.match(w.sms[2].sms, /5 customers are waiting/);
});

test('late: the team is texted once, and a second missed promise is flagged again', async () => {
  const w = world(), c = w.ask(), late = () => w.ctx.db.run('UPDATE support_cases SET reply_by = 1 WHERE id = ?', c.id); late(); w.ctx.support.tick(); w.ctx.support.tick(); await w.settle();
  assert.equal(w.sms.filter(s => /LATE/.test(s.sms)).length, 2); assert.match(w.ctx.support.view(w.ctx.support.get(c.id)).messages.at(-1).body, /texted the team again/);
  w.ctx.support.agentReply(c.id, { body: 'Looking', agent: 'Bola' }); assert.equal(w.ctx.support.reply(w.ada, c.id, 'Still nothing').overdue, false);
  late(); w.ctx.support.tick(); await w.settle(); assert.equal(w.sms.filter(s => /LATE/.test(s.sms)).length, 4);
});

test('nobody on duty is set: the customer is not told that someone was alerted', async () => {
  const w = world({ SUPPORT_ALERT_PHONES: '' }), c = w.ask(); w.ctx.db.run('UPDATE support_cases SET reply_by = 1 WHERE id = ?', c.id); w.ctx.support.tick(); await w.settle();
  assert.equal(w.sms.length, 0); assert.doesNotMatch(JSON.stringify(w.ctx.support.view(w.ctx.support.get(c.id))), /alerted|texted|team lead/);
});

test('a reply texts the customer without its contents, unless they have the app open or are a demo account', async () => {
  const w = world({ SUPPORT_ALERT_PHONES: '' }), c = w.ask(), answer = (id) => w.ctx.support.agentReply(id, { body: 'Your refund of 5000 was sent', agent: 'Bola' }); answer(c.id); await w.settle();
  assert.equal(w.sms.length, 1); assert.equal(w.sms[0].to, '2348031112222'); assert.match(w.sms[0].sms, /Bola replied to your request HF-/); assert.doesNotMatch(w.sms[0].sms, /refund|5000/); assert.ok(w.sms[0].sms.length <= 300);
  w.ctx.core.registerDevice(w.ada, 'web_' + 'a'.repeat(28)); answer(c.id); await w.settle(); assert.equal(w.sms.length, 1, 'has the app open');
  const demo = w.user('+2348000000001', 'Demo'), d = w.ask(demo); answer(d.id); await w.settle(); assert.equal(w.sms.length, 1, 'demo account');
});

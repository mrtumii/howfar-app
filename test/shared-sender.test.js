'use strict';
// Termii's shared sender IDs (OE Alert, N-Alert) are approved for one-time codes only. Any other text could get the account blocked.
const test = require('node:test'), assert = require('node:assert/strict');
const { createContext, loadConfig } = require('../server/app');

function world(sender) {
  const env = { STAGE: 'beta', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k', TERMII_SENDER_ID: sender, SUPPORT_ALERT_PHONES: '2348030000009', PUBLIC_URL: 'https://api.test' };
  const sms = [], ctx = createContext({ config: loadConfig(env), env, dbFile: ':memory:', log: () => {}, fetchImpl: async (u, i) => { sms.push(JSON.parse(i.body)); return new Response('{"code":"ok"}'); } });
  const ada = ctx.core.createUser({ phone: '+2348031112222', name: 'Ada Obi' });
  return { ctx, sms, ada, settle: () => new Promise(r => setTimeout(r, 20)) };
}
async function useSupport(w) {
  const c = w.ctx.support.open(w.ada, { topic: 'money_missing', message: 'My 5000 did not arrive' });
  w.ctx.support.agentReply(c.id, { body: 'Looking', agent: 'Bola' });
  await w.ctx.notifier.sendText('+2348031112222', 'Your Howfar account is now on a new phone.');
  await w.settle(); return c;
}

for (const sender of ['OE Alert', 'N-Alert', 'oe alert ']) test(`${sender}: codes are sent on the DND route, no other text is`, async () => {
  const w = world(sender), c = await useSupport(w);
  assert.equal(w.sms.length, 0);
  assert.equal(w.ctx.support.alertsOn, false, 'so a late customer is not told that the team was texted');
  assert.match(JSON.stringify(w.ctx.support.view(w.ctx.support.get(c.id)).messages), /Looking/, 'the reply is still in the app');
  await w.ctx.core.requestOtp('+2348031112222');
  assert.equal(w.sms.length, 1); assert.equal(w.sms[0].channel, 'dnd'); assert.equal(w.sms[0].from, sender.trim()); assert.match(w.sms[0].sms, /\b\d{6}\b/);
});

test('our own approved sender ID: support and security texts are sent', async () => {
  const w = world('Howfar'); await useSupport(w);
  assert.equal(w.sms.length, 3); assert.equal(w.ctx.support.alertsOn, true);
});

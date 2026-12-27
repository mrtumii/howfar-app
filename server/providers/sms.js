'use strict';
// OTP and security SMS. Sandbox: nothing is sent (fixed code). Live: Termii (SMS_PROVIDER=termii).
//   TERMII_API_KEY     from the Termii dashboard, server only
//   TERMII_BASE_URL    each Termii account has its own base URL, shown on its dashboard
//   TERMII_SENDER_ID   approved sender ID, 3-11 characters
//                      OE Alert and N-Alert are Termii's shared IDs, approved for one-time codes only: with them, no other text is sent
//   TERMII_CHANNEL     dnd (default; must be activated by Termii) | generic (not delivered to DND numbers)
const { client, ProviderError } = require('./http');
const CODES_ONLY = /^(oe|n)[ -]?alert$/i;
function buildNotifier({ env = process.env, fetchImpl } = {}) {
  const name = env.SMS_PROVIDER;
  if (!name || name === 'sandbox') return { name: 'none', texts: false, async sendOtp() {}, async sendText() {} };
  if (name !== 'termii') throw new Error(`SMS_PROVIDER=${name} is not a known provider`);
  const api = client('termii', { baseUrl: (env.TERMII_BASE_URL || 'https://api.ng.termii.com').replace(/\/+$/, ''), fetchImpl, headers: () => ({}) });
  const from = (env.TERMII_SENDER_ID || 'Howfar').trim(), texts = !CODES_ONLY.test(from);
  const send = async (to, sms) => {
    const r = await api('POST', '/api/sms/send', { api_key: env.TERMII_API_KEY, to: String(to).replace(/^\+/, ''), from, sms, type: 'plain', channel: env.TERMII_CHANNEL || 'dnd' });
    if (r.code !== 'ok') throw new ProviderError('termii', r.message || 'SMS was not accepted', { retryable: false });
  };
  return {
    name: 'termii',
    texts,     // may this sender ID carry texts that are not codes?
    async sendOtp(kind, to, code) {
      if (kind !== 'phone') throw new Error('Email OTP needs an email provider; only phone OTP is wired for production');
      await send(to, `Your Howfar code is ${code}. It expires in 5 minutes. Never share it.`);
    },
    // Everything that is not a code: security notices and support texts.
    async sendText(to, text) { if (texts) await send(to, String(text).slice(0, 300)); }
  };
}
module.exports = { buildNotifier };

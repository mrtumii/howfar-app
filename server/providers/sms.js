'use strict';
// OTP and security SMS. Sandbox: nothing is sent (fixed code). Live: Termii (SMS_PROVIDER=termii).
//   TERMII_API_KEY     from the Termii dashboard, server only
//   TERMII_BASE_URL    each Termii account has its own base URL, shown on its dashboard
//   TERMII_SENDER_ID   approved sender ID, 3-11 characters
//   TERMII_CHANNEL     dnd (default; must be activated by Termii) | generic (not delivered to DND numbers)
const { client, ProviderError } = require('./http');
function buildNotifier({ env = process.env, fetchImpl } = {}) {
  const name = env.SMS_PROVIDER;
  if (!name || name === 'sandbox') return { name: 'none', async sendOtp() {}, async sendText() {} };
  if (name !== 'termii') throw new Error(`SMS_PROVIDER=${name} is not a known provider`);
  const api = client('termii', { baseUrl: (env.TERMII_BASE_URL || 'https://api.ng.termii.com').replace(/\/+$/, ''), fetchImpl, headers: () => ({}) });
  const send = async (to, sms) => {
    const r = await api('POST', '/api/sms/send', { api_key: env.TERMII_API_KEY, to: String(to).replace(/^\+/, ''), from: env.TERMII_SENDER_ID || 'Howfar', sms, type: 'plain', channel: env.TERMII_CHANNEL || 'dnd' });
    if (r.code !== 'ok') throw new ProviderError('termii', r.message || 'SMS was not accepted', { retryable: false });
  };
  return {
    name: 'termii',
    async sendOtp(kind, to, code) {
      if (kind !== 'phone') throw new Error('Email OTP needs an email provider; only phone OTP is wired for production');
      await send(to, `Your Howfar code is ${code}. It expires in 5 minutes. Never share it.`);
    },
    // Security notices (new phone confirmed, old phone signed out). Never carries a code or a link.
    async sendText(to, text) { await send(to, String(text).slice(0, 300)); }
  };
}
module.exports = { buildNotifier };

'use strict';
// OTP delivery. Sandbox: nothing is sent (fixed code). Live: Termii SMS (SMS_PROVIDER=termii).
const { client } = require('./http');
function buildNotifier({ env = process.env, fetchImpl, log = () => {} } = {}) {
  if (env.SMS_PROVIDER !== 'termii') return { name: 'none', async sendOtp() {}, async sendText() {} };
  const api = client('termii', { baseUrl: env.TERMII_BASE_URL || 'https://api.ng.termii.com', fetchImpl, headers: () => ({}) });
  return {
    name: 'termii',
    async sendOtp(kind, to, code) {
      if (kind !== 'phone') throw new Error('Email OTP needs an email provider; only phone OTP is wired for production');
      await api('POST', '/api/sms/send', { api_key: env.TERMII_API_KEY, to: to.replace(/^\+/, ''), from: env.TERMII_SENDER_ID || 'Howfar', sms: `Your Howfar code is ${code}. It expires in 5 minutes. Never share it.`, type: 'plain', channel: 'dnd' });
    },
    // Security notices (new phone confirmed, old phone signed out). Never carries a code or a link.
    async sendText(to, text) {
      await api('POST', '/api/sms/send', { api_key: env.TERMII_API_KEY, to: String(to).replace(/^\+/, ''), from: env.TERMII_SENDER_ID || 'Howfar', sms: String(text).slice(0, 300), type: 'plain', channel: 'dnd' });
    }
  };
}
module.exports = { buildNotifier };

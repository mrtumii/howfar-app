'use strict';
// Landing page after a provider-hosted payment. The redirect itself proves nothing: we poll our own API,
// which only marks the charge paid after verifying with the provider.
(async () => {
  const { api, h, icon, money } = HF; const app = document.getElementById('app');
  const q = new URLSearchParams(location.search); const ref = q.get('ref') || '';
  const appHome = (window.HOWFAR_CONFIG?.appPath ?? '/app/') + '#/';
  // Straight back to the order, even if the customer does not wait for the confirmation.
  const back = q.get('mandate') ? 'autopay' : /^bill_[a-z0-9]+$/.test(q.get('order') || '') ? 'order/' + q.get('order') : 'home';
  const paint = (title, sub, ok) => app.replaceChildren(h('div.screen', h('div.success', ok ? h('div.ring', icon('check', 34)) : h('div', { style: { margin: '20px auto' } }, h('span.spinner')), h('h2', title), h('p.muted', sub)), h('a.btn', { href: appHome + back, style: { textDecoration: 'none' } }, 'Back to Howfar')));
  if (q.get('mandate')) return paint('Direct debit authorised', 'Return to Howfar. Your bank confirms the mandate within a few minutes; you will see it as Active.', true);
  if (q.get('cancelled')) return paint('Payment canceled', 'Nothing was taken from your account. Return to Howfar to try again.');
  paint('Confirming your payment', 'This usually takes a few seconds.');
  if (!ref.startsWith('chg_')) return paint('Payment received', 'You can return to the app.', true);
  for (let i = 0; i < 40; i++) {
    try {
      const c = await api(i % 3 === 0 ? 'POST' : 'GET', '/v1/charges/' + encodeURIComponent(ref) + (i % 3 === 0 ? '/verify' : ''));
      if (c.status === 'succeeded' && c.purpose === 'bill') return paint('Payment received', 'We are delivering your order now. Go back to Howfar to see it.', true);
      if (c.status === 'succeeded') return paint('Money added', money(c.net, c.currency) + ' is in your wallet.', true);
      if (c.status === 'failed' || c.status === 'expired') return paint('Payment not completed', 'Nothing was taken from your account.');
    } catch (e) { if (e.status === 401) return paint('Payment received', 'Sign in to see your updated balance.', true); }
    await new Promise(r => setTimeout(r, 2000));
  }
  paint('Still confirming', 'We will credit your wallet as soon as the provider confirms. You can close this page.');
})();

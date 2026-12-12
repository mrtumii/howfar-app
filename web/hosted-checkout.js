'use strict';
// In-app checkout screen for provider-hosted payments (Paystack, Flutterwave).
// The provider's page opens in the system in-app browser (SFSafariViewController / Chrome Custom Tabs via
// @capacitor/browser), which is what Paystack recommends instead of an embedded WebView, and keeps the app's
// strict CSP (no third-party scripts). Card details never touch Howfar's app or server.
// Coming back from the browser proves nothing: the screen asks our API to verify with the provider, and the wallet
// is credited only after that verify says the payment succeeded for the full amount.
(() => {
  const { h, icon, money, api } = HF;
  const { toast, go, render, kv, withBusy, success, topbar, statusBadge, every, loadAll, state: S } = window.HFApp;
  const BRAND = { paystack: 'Paystack', flutterwave: 'Flutterwave' };
  const METHOD = { card: 'Debit card', bank_transfer: 'Bank transfer', ussd: 'USSD', enaira: 'eNaira' };

  // On the web the payment page replaces this tab, so the checkout is kept in sessionStorage to survive the round trip.
  const KEY = 'hf_checkout';
  const save = () => { try { S.checkout ? sessionStorage.setItem(KEY, JSON.stringify(S.checkout)) : sessionStorage.removeItem(KEY); } catch {} };
  const restore = () => { try { const v = JSON.parse(sessionStorage.getItem(KEY) || 'null'); if (v) { v.checking = false; S.checkout = v; } } catch {} };
  const end = () => { S.checkout = null; save(); };

  // Called by the Add money screen with the charge returned by POST /v1/wallets/fund.
  function startCheckout(charge, method) {
    S.checkout = { charge, action: charge.next_action, method, opened: false, checking: false }; save();
    go('checkout/' + charge.id);
  }

  async function check(manual) {
    const st = S.checkout; if (!st || st.checking) return;
    st.checking = true;
    try {
      // POST …/verify runs a provider verify now; GET just reads our record (used for quiet background polls).
      const c = await api(st.opened || manual ? 'POST' : 'GET', `/v1/charges/${encodeURIComponent(st.charge.id)}${st.opened || manual ? '/verify' : ''}`);
      const changed = c.status !== st.charge.status; st.charge = { ...st.charge, ...c }; save();
      if (c.status === 'succeeded') return finish();
      if (changed || manual) paint();
      if (manual && c.status === 'pending') toast('Not confirmed yet. If you paid, it can take a minute.');
    } catch (e) { if (manual) toast(e.message, true); }
    finally { st.checking = false; }
  }
  async function finish() {
    const st = S.checkout; end(); S.add = null;
    await loadAll().catch(() => {});
    // Show the receipt after the home screen has rendered (rendering clears open sheets).
    const show = () => success('Money added', money(st.charge.net, st.charge.currency), [kv('Method', METHOD[st.method] || st.method), kv('Paid with', BRAND[st.action?.provider] || 'Secure checkout'), kv('Fee', money(st.charge.fee, st.charge.currency)), kv('Reference', st.charge.id)]);
    if (location.hash === '#/home') { render(); show(); }
    else { window.addEventListener('hashchange', () => setTimeout(show, 0), { once: true }); go('home'); }
  }
  function open() {
    const st = S.checkout; st.opened = true; save();
    HF.openExternal(st.action.url);
    paint();
  }
  // Re-check the moment the customer closes the payment page or returns to the app.
  const B = window.Capacitor?.Plugins?.Browser, A = window.Capacitor?.Plugins?.App;
  if (B?.addListener) B.addListener('browserFinished', () => { if (S.checkout?.opened) check(false); });
  if (A?.addListener) A.addListener('resume', () => { if (S.checkout?.opened) check(false); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.checkout?.opened) check(false); });

  let paint = () => {};
  function checkoutScreen() {
    if (!S.checkout) restore();
    const st = S.checkout;
    const id = location.hash.split('/')[2];
    if (!st || st.charge.id !== id) {
      return h('div.screen', topbar('Checkout', { back: 'add' }), h('div.card', h('p.muted', 'This checkout has ended. Start again from Add money.')), h('button.btn', { onclick: () => go('add') }, 'Add money'));
    }
    const c = st.charge, brand = BRAND[st.action?.provider] || 'our payment partner';
    const done = c.status === 'failed' || c.status === 'expired';
    const statusLine = done ? h('div.banner', icon('shield', 18), h('span', 'This payment was not completed. Nothing was taken from your account.'))
      : st.opened ? h('div.banner', h('span.spinner'), h('span', 'Waiting for ' + brand + ' to confirm your payment. Keep this screen open or come back any time; we credit you as soon as it is confirmed.'))
      : null;
    const payBtn = h('button.btn', { onclick: open, disabled: done }, icon('lock', 18), st.opened ? 'Open payment page again' : `Pay ${money(c.amount, c.currency)} with ${brand}`);
    const checkBtn = h('button.btn.ghost', { onclick: (e) => withBusy(e.currentTarget, () => check(true)) }, 'I have paid, check now');
    const screen = h('div.screen', topbar('Secure checkout', { back: () => { end(); go('add'); } }),
      h('div.card',
        h('div.row.between', h('strong', 'Add money'), statusBadge(c.status)),
        h('div', { style: { fontSize: '32px', fontWeight: 650, letterSpacing: '-.02em', margin: '8px 0 4px' } }, money(c.amount, c.currency)),
        h('div.divider'),
        kv('Method', METHOD[st.method] || st.method), kv('Fee', money(c.fee, c.currency)), kv('You receive', money(c.net, c.currency), 'good'), kv('Reference', c.id)),
      h('p.muted.small', `You will pay on ${brand}'s secure page. Howfar never sees your card details or bank PIN.`),
      statusLine, done ? h('button.btn', { onclick: () => { end(); go('add'); } }, 'Try again') : payBtn, !done && st.opened ? checkBtn : null,
      h('button.btn.ghost', { onclick: () => { end(); go('add'); } }, 'Cancel'));
    paint = () => { if (location.hash.startsWith('#/checkout/')) render(); };
    if (!done) { every(st.opened ? 4000 : 15000, () => check(false)); if (st.opened) setTimeout(() => check(false), 300); }
    return screen;
  }

  Object.assign(window.HFApp.screens, { checkout: checkoutScreen });
  window.HFApp.startCheckout = startCheckout;
})();

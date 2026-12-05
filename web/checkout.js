'use strict';
/* Hosted checkout. Card data goes straight to the API over TLS and is never stored; only brand and last4 persist. */
(() => {
  const { api, h, icon, money, token, uuid } = HF;
  const app = document.getElementById('app');
  const [piId, ...rest] = location.hash.slice(1).split(':'); const secret = rest.join(':');
  const st = { method: token.get() ? 'wallet' : 'card', walletCcy: null, view: null, idem: uuid() };
  const q = () => `/v1/checkout/${encodeURIComponent(piId)}?client_secret=${encodeURIComponent(secret)}`;
  const toast = (m, bad) => { document.querySelectorAll('.toast').forEach(t => t.remove()); const t = h('div.toast' + (bad ? '.bad' : ''), m); document.body.append(t); setTimeout(() => t.remove(), 3500); };

  async function load() {
    try { st.view = await api('GET', q()); }
    catch (e) { return app.replaceChildren(h('div.screen', h('div.empty', h('h2', 'Checkout unavailable'), h('p.muted', e.message)))); }
    if (st.view.wallet_options && !st.walletCcy) st.walletCcy = (st.view.wallet_options.find(w => w.currency === st.view.currency && w.sufficient) || st.view.wallet_options.find(w => w.sufficient) || st.view.wallet_options[0])?.currency;
    paint();
  }
  function done(pi) {
    app.replaceChildren(h('div.screen', h('div.success', h('div.ring', icon('check', 34)), h('h2', 'Payment successful'), h('div', { style: { fontSize: '30px', fontWeight: 650, margin: '8px 0' } }, money(pi.amount, pi.currency)), h('p.muted', `Paid to ${st.view.merchant.name}`)),
      h('div.card', pi.payer_currency && pi.payer_currency !== pi.currency ? h('div.kv', h('span', 'Charged'), h('span', money(pi.payer_amount, pi.payer_currency))) : null, h('div.kv', h('span', 'Method'), h('span', pi.card ? `${pi.card.brand} ••${pi.card.last4}` : 'Howfar wallet')), h('div.kv', h('span', 'Reference'), h('span.mono', pi.id))),
      h('p.faint.small', { style: { textAlign: 'center' } }, 'You can close this page.')));
  }
  async function pay(btn, body) {
    btn.disabled = true; const label = [...btn.childNodes]; btn.replaceChildren(h('span.spinner'));
    try {
      const r = await api('POST', `/v1/checkout/${encodeURIComponent(piId)}/pay`, { client_secret: secret, ...body });
      if (r.next_action?.type === 'redirect' && r.next_action.url) { location.href = r.next_action.url; return; }
      if (r.status === 'requires_action') return threeDS(r);
      if (r.status === 'succeeded' || r.status === 'requires_capture') return done(r);
      toast('Payment status: ' + r.status);
    } catch (e) { toast(e.message, true); }
    finally { if (btn.isConnected) { btn.disabled = false; btn.replaceChildren(...label); } }
  }
  function threeDS(r) {
    const code = h('input.input', { inputmode: 'numeric', maxlength: 6, placeholder: '6-digit code', autofocus: true });
    const btn = h('button.btn', { onclick: () => pay(btn, { method: 'card', otp: code.value }) }, 'Verify');
    app.replaceChildren(h('div.screen', h('div.topbar', h('img.logo', { src: 'icon.svg', alt: '' }), h('h2.grow', 'Verify it’s you')), h('div.card', h('div.row', icon('shield'), h('strong', '3-D Secure')),
      h('p.muted.small', `Your bank sent a code for ${money(st.view.amount, st.view.currency)} at ${st.view.merchant.name}.`), r.next_action?.hint ? h('p.faint.small', r.next_action.hint) : null, code, btn)));
  }
  function paint() {
    const v = st.view;
    if (v.status === 'succeeded' || v.status === 'requires_capture') return done({ ...v, id: v.id });
    if (v.status === 'canceled') return app.replaceChildren(h('div.screen', h('div.empty', h('h2', 'This payment was canceled'))));
    const seg = h('div.seg', h('button' + (st.method === 'wallet' ? '.on' : ''), { onclick: () => { st.method = 'wallet'; paint(); } }, 'Howfar wallet'), h('button' + (st.method === 'card' ? '.on' : ''), { onclick: () => { st.method = 'card'; paint(); } }, 'Card'));
    let body;
    if (st.method === 'wallet') {
      if (!v.wallet_options) body = h('div.card', h('p.muted', 'Sign in to Howfar in this browser to pay from any of your currency wallets.'), h('a.btn', { href: '/#/home', style: { textDecoration: 'none' } }, 'Sign in to Howfar'), h('p.faint.small', 'Then come back to this page.'));
      else {
        const opt = v.wallet_options.find(w => w.currency === st.walletCcy);
        const pinIn = h('input.input', { type: 'password', inputmode: 'numeric', maxlength: 4, placeholder: 'PIN (sandbox 2580)', autocomplete: 'off', 'aria-label': 'PIN' });
        const btn = h('button.btn', { disabled: !opt?.sufficient, onclick: () => pay(btn, { method: 'wallet', wallet_currency: st.walletCcy, pin: pinIn.value }) }, `Pay ${opt ? money(opt.pay_amount, opt.currency) : ''}`);
        body = h('div', h('div.tiny.faint', { style: { margin: '4px 0 8px' } }, 'Pay from'),
          v.wallet_options.map(w => h('button.option' + (w.currency === st.walletCcy ? '.on' : ''), { onclick: () => { st.walletCcy = w.currency; paint(); } },
            h('div.row.between', h('strong', `${HF.FLAG[w.currency] || ''} ${w.currency} wallet`), h('span.amt', money(w.pay_amount, w.currency))),
            h('div.row.between.small', h('span.faint', `Balance ${money(w.balance, w.currency)}`), w.currency !== v.currency ? h('span.faint', `1 ${w.currency} = ${w.rate} ${v.currency}`) : h('span.faint', 'No conversion')),
            !w.sufficient ? h('div.bad.small', 'Not enough balance') : null)),
          h('label.field', { style: { marginTop: '10px' } }, h('span', 'Howfar PIN'), pinIn), btn);
      }
    } else {
      const num = h('input.input', { inputmode: 'numeric', autocomplete: 'cc-number', placeholder: '4242 4242 4242 4242', 'aria-label': 'Card number', oninput: (e) => (e.target.value = e.target.value.replace(/\D/g, '').slice(0, 19).replace(/(.{4})/g, '$1 ').trim()) });
      const exp = h('input.input', { inputmode: 'numeric', autocomplete: 'cc-exp', placeholder: 'MM/YY', 'aria-label': 'Expiry', oninput: (e) => { let x = e.target.value.replace(/\D/g, '').slice(0, 4); if (x.length > 2) x = x.slice(0, 2) + '/' + x.slice(2); e.target.value = x; } });
      const cvc = h('input.input', { inputmode: 'numeric', autocomplete: 'cc-csc', placeholder: 'CVC', maxlength: 4, 'aria-label': 'CVC' });
      const btn = h('button.btn', { onclick: () => pay(btn, { method: 'card', card: { number: num.value.replace(/\s/g, ''), exp: exp.value, cvc: cvc.value } }) }, `Pay ${money(v.amount, v.currency)}`);
      body = h('div', h('label.field', h('span', 'Card number'), num), h('div.row', h('label.field.grow', h('span', 'Expiry'), exp), h('label.field.grow', h('span', 'CVC'), cvc)), btn,
        v.test_mode ? h('div.card', { style: { marginTop: '14px' } }, h('div.tiny.faint', 'Test cards'), ...[['4242 4242 4242 4242', 'Succeeds'], ['4000 0000 0000 3220', '3-D Secure (code 123456)'], ['4000 0000 0000 0002', 'Declined'], ['5555 5555 5555 4444', 'Mastercard succeeds']].map(([n, d]) =>
          h('button.kv', { style: { width: '100%', background: 'none', border: 0, padding: '6px 0' }, onclick: () => { num.value = n; exp.value = '12/30'; cvc.value = '123'; } }, h('span.mono', n), h('span.faint.small', d)))) : null);
    }
    app.replaceChildren(h('div.screen',
      h('div.topbar', h('img.logo', { src: 'icon.svg', alt: '' }), h('div.grow', h('div.faint.small', 'Pay'), h('strong', v.merchant.name)), v.test_mode ? h('span.chip', 'TEST MODE') : null),
      h('div.card', { style: { textAlign: 'center', marginBottom: '14px' } }, h('div.muted.small', v.description || 'Payment'), h('div', { style: { fontSize: '34px', fontWeight: 650, letterSpacing: '-.02em' } }, money(v.amount, v.currency))),
      seg, body,
      h('div.row', { style: { justifyContent: 'center', marginTop: '18px', gap: '6px' } }, icon('lock', 14), h('span.faint.small', 'Secured by Howfar · Card details are never stored'))));
  }
  load();
})();

'use strict';
// Payment link: create a fresh payment intent and hand over to the hosted checkout.
(async () => {
  const { api, h } = HF; const app = document.getElementById('app');
  const id = location.hash.slice(1);
  try {
    const r = await api('POST', `/v1/links/${encodeURIComponent(id)}/checkout`, null, { auth: false });
    location.replace('/checkout.html#' + r.id + ':' + r.client_secret);
  } catch (e) {
    app.replaceChildren(h('div.screen', h('div.empty', h('h2', 'Link unavailable'), h('p.muted', e.message))));
  }
})();

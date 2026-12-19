// Website helpers: theme, mobile menu, old app links, and live rates from the same API the apps use.
(function () {
  try { const t = localStorage.getItem('hf_theme'); if (t) document.documentElement.dataset.theme = t; } catch (e) {}
  // Links from the v2 web app were /#/screen. Send them to the app, which now lives at /app/.
  if (/^#\//.test(location.hash) && !/\/app\//.test(location.pathname)) location.replace('/app/' + location.hash);
  const api = (window.HOWFAR_CONFIG && window.HOWFAR_CONFIG.apiBase) || '';
  document.addEventListener('DOMContentLoaded', function () {
    const btn = document.querySelector('.menu'), links = document.querySelector('nav.links');
    if (btn) btn.addEventListener('click', function () { const o = links.classList.toggle('open'); btn.setAttribute('aria-expanded', String(o)); });
    // Never leave a skeleton or "…" on screen: give the API 8 seconds on a slow network, then say where rates live.
    const get = function (p) {
      const ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 8000);
      return fetch(api + p, { signal: ctl.signal }).then(function (r) { clearTimeout(t); if (!r.ok) throw new Error(r.status); return r.json(); });
    };
    const box = document.getElementById('rates');
    if (box) get('/v1/fx/rates?base=USD').then(function (d) {
      const show = [['NGN', '₦'], ['GBP', '£'], ['EUR', '€'], ['GHS', 'GH₵'], ['KES', 'KSh'], ['CAD', 'C$']].filter(([c]) => d.rates && d.rates[c]);
      if (!show.length) throw new Error('no rates');
      box.replaceChildren(...show.map(function ([c, sym]) {
        const el = document.createElement('div'); el.className = 'rate';
        const b = document.createElement('b'); b.textContent = sym + d.rates[c].customer.toLocaleString(undefined, { maximumFractionDigits: c === 'NGN' || c === 'KES' ? 2 : 4 });
        const s = document.createElement('span'); s.textContent = '1 USD → ' + c + ' · ' + (d.rates[c].markup_bps / 100).toFixed(2) + '% markup, shown';
        el.append(b, s); return el;
      }));
    }).catch(function () {
      const el = document.createElement('p'); el.className = 'small-note';
      el.textContent = 'Live rates could not load just now. You always see the rate, our markup and the total in the app before you send.';
      box.replaceWith(el);
    });
    // True status: the beta strip and the licence line come from the same API the app uses.
    const lic = document.getElementById('licence'), beta = document.getElementById('beta');
    get('/v1/meta').then(function (m) {
      if (lic && m.licence_line) lic.textContent = m.licence_line;
      if (beta && m.sandbox === false) beta.hidden = true;
    }).catch(function () {});
  });
})();

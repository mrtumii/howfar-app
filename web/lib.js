'use strict';
// Shared browser helpers: API client, money formatting, and a tiny DOM builder (no innerHTML, so no XSS from data).
(function () {
  const DEC = { XOF: 0 };
  const SYM = { NGN: '₦', USD: '$', GBP: '£', EUR: '€', CAD: 'C$', GHS: 'GH₵', KES: 'KSh ', ZAR: 'R', XOF: 'CFA ', AED: 'AED ', INR: '₹', CNY: '¥' };
  const FLAG = { NGN: '🇳🇬', USD: '🇺🇸', GBP: '🇬🇧', EUR: '🇪🇺', CAD: '🇨🇦', GHS: '🇬🇭', KES: '🇰🇪', ZAR: '🇿🇦', XOF: '🇸🇳', AED: '🇦🇪', INR: '🇮🇳', CNY: '🇨🇳' };
  const dec = (c) => (c in DEC ? DEC[c] : 2);
  const money = (minor, ccy, { sign = false, compact = false } = {}) => {
    const d = dec(ccy); const v = (minor || 0) / 10 ** d;
    const s = Math.abs(v).toLocaleString('en-US', compact && Math.abs(v) >= 1e6 ? { notation: 'compact', maximumFractionDigits: 2 } : { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (minor < 0 ? '−' : '+') : minor < 0 ? '−' : '') + (SYM[ccy] || ccy + ' ') + s;
  };
  const toMinor = (str, ccy) => {
    const n = Number(String(str || '').replace(/[,\s]/g, ''));
    if (!isFinite(n) || n <= 0) return 0;
    return Math.round(n * 10 ** dec(ccy));
  };
  const token = {
    get() { try { return localStorage.getItem('hf_token'); } catch { return null; } },
    set(t) { try { t ? localStorage.setItem('hf_token', t) : localStorage.removeItem('hf_token'); } catch {} }
  };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

  // A random id for this install. Sessions are bound to it on the server, so a copied token is useless elsewhere.
  const device = (() => {
    // Prefix tells support which kind of install it is (ios_, and_, web_); the server only checks the format.
    const plat = window.Capacitor?.getPlatform?.(); const pre = plat === 'ios' ? 'ios_' : plat === 'android' ? 'and_' : 'web_';
    try { let d = localStorage.getItem('hf_device'); if (!d) { d = pre + uuid().replace(/-/g, ''); localStorage.setItem('hf_device', d); } return d; }
    catch { return pre + uuid().replace(/-/g, ''); }
  })();
  // Money requests carry an idempotency key, so asking twice moves money once. The key belongs to one request: the same
  // details sent again after a lost reply reuse it, changed details get a new one, and a clear answer (yes or no) retires it.
  // idem: the form's own state object, or true for a one-tap action (remembered for 2 minutes).
  const formKeys = new WeakMap(), tapKeys = new Map();
  function idemKey(idem, method, path, body) {
    const { pin, ...rest } = body || {}, what = `${method} ${path} ${JSON.stringify(rest)}`;
    const store = typeof idem === 'object' ? { get: () => formKeys.get(idem), set: v => formKeys.set(idem, v), del: () => formKeys.delete(idem) }
      : { get: () => tapKeys.get(what), set: v => tapKeys.set(what, v), del: () => tapKeys.delete(what) };
    let k = store.get();
    if (!k || k.what !== what || (idem === true && Date.now() - k.at > 120_000)) store.set(k = { what, key: uuid(), at: Date.now() });
    return { key: k.key, done: () => { if (store.get() === k) store.del(); } };
  }
  const WAIT = { GET: 15_000, POST: 25_000, PATCH: 25_000 };
  const net = (up) => window.dispatchEvent(new CustomEvent('hf:net', { detail: up }));
  const netError = (msg, code) => Object.assign(new Error(msg), { code });
  async function api(method, path, body, { idem = false, auth = true, headers = {}, wait } = {}) {
    const h = { 'content-type': 'application/json', 'x-howfar-device': device, ...headers };
    const t = token.get();
    if (auth && t) h.authorization = 'Bearer ' + t;
    const k = idem ? idemKey(idem, method, path, body) : null;
    if (k) h['idempotency-key'] = k.key;
    if (method !== 'GET' && navigator.onLine === false) { net(false); throw netError('You are offline. Nothing was sent.', 'offline'); }
    // Photos of an ID or a face are large, so they get longer than everything else.
    wait ||= path.startsWith('/v1/identity/') ? 120_000 : WAIT[method] || 25_000;
    let res, json;
    for (let tries = method === 'GET' ? 2 : 1; ; ) {
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), wait);
      try {
        res = await fetch((window.HOWFAR_CONFIG?.apiBase || '') + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: stop.signal });
        json = await res.json().catch((e) => { if (e instanceof SyntaxError) return {}; throw e; });
        net(true); break;
      } catch {
        // A read that failed at once is worth one more go. One that timed out is not: the customer has waited long enough.
        if (--tries && !stop.signal.aborted) { await new Promise(r => setTimeout(r, 600)); continue; }
        // The request may have arrived even though the answer did not, so never claim that nothing was sent.
        net(false);
        throw netError(method === 'GET' ? 'No connection to Howfar. Check your signal and try again.'
          : k ? 'The connection dropped before we got an answer. Tap again to finish. It will not be done twice.'
          : 'The connection dropped before we got an answer. Check your signal and try again.', 'offline');
      } finally { clearTimeout(timer); }
    }
    // 503 is our own "we did nothing"; any other 5xx leaves the outcome open, so the key is kept for the next try.
    if (k && (res.status < 500 || json.error?.code === 'provider_unavailable')) k.done();
    if (!res.ok) {
      const e = netError(json.error?.message || (res.status >= 500 ? 'Howfar is not answering right now. Try again in a minute.' : 'Request failed'), json.error?.code);
      e.status = res.status; e.data = json.error;
      if (res.status === 401 && e.code === 'unauthorized' && auth && t && token.get() === t) window.dispatchEvent(new Event('hf:signedout'));
      throw e;
    }
    return json;
  }
  // Things that are safe to show again at once on the next open. Never balances.
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('hf_' + k)); } catch { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem('hf_' + k) : localStorage.setItem('hf_' + k, JSON.stringify(v)); } catch {} }
  };

  // h('div.card#id', { onclick, style, ... }, children...)
  function h(sel, attrs, ...kids) {
    if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
    const [, tag = 'div', rest = ''] = sel.match(/^([a-z0-9-]*)(.*)$/i);
    const el = document.createElement(tag || 'div');
    for (const part of rest.match(/[.#][^.#]+/g) || []) part[0] === '.' ? el.classList.add(part.slice(1)) : (el.id = part.slice(1));
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'class') el.className += ' ' + v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'autofocus') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) return c.forEach(add); el.append(c instanceof Node ? c : document.createTextNode(String(c))); };
    kids.forEach(add);
    return el;
  }
  // Inline SVG icons (stroke style), so the app needs no icon CDN.
  const P = {
    plus: 'M12 5v14M5 12h14', send: 'M4 12l16-8-6 16-3-7-7-1z', swap: 'M7 7h13l-3-3M17 17H4l3 3', down: 'M12 4v14M6 12l6 6 6-6',
    globe: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18', card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    vault: 'M4 5h16v14H4zM12 9a3 3 0 100 6 3 3 0 000-6zM4 19v2M20 19v2', bank: 'M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18', store: 'M4 9l1-5h14l1 5M4 9v11h16V9M4 9h16M9 20v-6h6v6',
    home: 'M4 11l8-7 8 7v9H4z', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-4 5-6 8-6s7 2 8 6',
    bell: 'M6 16V11a6 6 0 1112 0v5l2 2H4zM10 20a2 2 0 004 0', back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12l5 5 9-10',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1', shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', bolt: 'M13 3L5 13h6l-1 8 8-10h-6z',
    qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2v2h-2zM18 14h2v2h-2z', link: 'M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1M14 10a4 4 0 00-6 0l-3 3a4 4 0 006 6l1-1',
    snow: 'M12 3v18M4 7l16 10M20 7L4 17', key: 'M14 10a4 4 0 11-4-4 4 4 0 014 4zM13 13l7 7M17 17l2-2', chev: 'M9 6l6 6-6 6', clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2',
    chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2', out: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10', lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3', sparkle: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z'
  };
  function icon(name, size = 20) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.7'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', P[name] || P.sparkle); s.append(p);
    return s;
  }
  const ago = (iso) => {
    const d = new Date(iso), s = (Date.now() - d) / 1000;
    if (s < 60) return 'Just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  };
  const eta = (sec) => sec <= 0 ? 'Instant' : sec < 60 ? 'Seconds' : sec < 3600 ? `~${Math.round(sec / 60)} min` : sec < 86400 ? `~${Math.round(sec / 3600)} hours` : `${Math.round(sec / 86400)}–${Math.round(sec / 86400) + 1} days`;
  // In the native app, external pages (hosted card payment, provider redirects) open in the system browser.
  const openExternal = (url) => { const B = window.Capacitor?.Plugins?.Browser; if (B) B.open({ url }); else window.location.href = url; };
  window.HF = { openExternal, api, h, icon, money, toMinor, dec, SYM, FLAG, token, store, uuid, ago, eta };
})();

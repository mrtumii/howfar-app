'use strict';
/* Howfar mobile web app (PWA). Talks only to the Howfar API; holds no provider keys. */
const { api, h, icon, money, toMinor, FLAG, token, store, ago, eta, dec } = HF;
const app = document.getElementById('app');

const S = {
  user: null, wallets: [], totalNgn: 0, activity: [], notif: { data: [], unread: 0 }, meta: null, rates: null,
  cur: 'NGN', lang: 'EN', auth: { step: 'id', mode: 'phone', identifier: '' }, send: null, biz: null, timers: []
};

const COPY = {
  EN: { t: 'Your money.\nEverywhere.', s: 'Hold 12 currencies, send to 60+ countries at the real rate, and get paid by anyone, anywhere.', c: 'Continue' },
  HA: { t: 'Kuɗinka.\nKo’ina.', s: 'Riƙe kuɗaɗe 12, aika zuwa ƙasashe 60+, a karɓi kuɗi daga ko’ina.', c: 'Ci gaba' },
  YO: { t: 'Owó rẹ.\nNíbi gbogbo.', s: 'Di owó ilẹ̀ 12 mú, fi ránṣẹ́ sí orílẹ̀-èdè 60+, kí o sì gba owó láti ibikíbi.', c: 'Tẹ̀síwájú' },
  IG: { t: 'Ego gị.\nEbe niile.', s: 'Jide ego mba 12, zipu na mba 60+, nweta ego site n’ebe ọ bụla.', c: 'Gaa n’ihu' }
};
const DESTS = [
  ['GB', 'United Kingdom', 'GBP', '🇬🇧'], ['US', 'United States', 'USD', '🇺🇸'], ['DE', 'Germany', 'EUR', '🇩🇪'], ['FR', 'France', 'EUR', '🇫🇷'],
  ['NL', 'Netherlands', 'EUR', '🇳🇱'], ['IE', 'Ireland', 'EUR', '🇮🇪'], ['CA', 'Canada', 'CAD', '🇨🇦'], ['GH', 'Ghana', 'GHS', '🇬🇭'],
  ['KE', 'Kenya', 'KES', '🇰🇪'], ['ZA', 'South Africa', 'ZAR', '🇿🇦'], ['SN', 'Senegal', 'XOF', '🇸🇳'], ['CI', "Côte d'Ivoire", 'XOF', '🇨🇮'],
  ['IN', 'India', 'INR', '🇮🇳'], ['AE', 'United Arab Emirates', 'AED', '🇦🇪'], ['CN', 'China', 'CNY', '🇨🇳'], ['NG', 'Nigeria (bank account)', 'NGN', '🇳🇬']
];
const NG_BANKS = [['044', 'Access Bank'], ['058', 'GTBank'], ['057', 'Zenith Bank'], ['011', 'First Bank'], ['033', 'UBA'], ['232', 'Sterling Bank'], ['999992', 'OPay'], ['50515', 'Moniepoint'], ['50211', 'Kuda'], ['090267', 'Palmpay']];
const FIELD = {
  bank_code: ['Bank code', '058'], account_number: ['Account number', ''], sort_code: ['Sort code', '040004'], iban: ['IBAN', 'DE89 3704 0044 0532 0130 00'],
  routing_number: ['Routing number (ABA)', '026009593'], bic: ['SWIFT / BIC', 'DEUTDEFF'], msisdn: ['Mobile money number', '+254712345678'], email: ['Email', 'name@example.com'],
  vpa: ['UPI ID', 'name@okbank'], wallet_id: ['eNaira wallet ID', '']
};

// ---------- utilities ----------
function toast(msg, bad = false) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = h('div.toast' + (bad ? '.bad' : ''), { role: bad ? 'alert' : 'status' }, msg);
  document.body.append(t); setTimeout(() => t.remove(), bad ? Math.max(3200, String(msg).length * 75) : 3200);
}
function go(path) { if (location.hash === '#/' + path) render(); else location.hash = '#/' + path; }
function route() { const p = (location.hash || '#/home').slice(2).split('/'); return { name: p[0] || 'home', arg: p[1] }; }
function clearTimers() { S.timers.forEach(clearInterval); S.timers = []; }
function every(ms, fn) { S.timers.push(setInterval(fn, ms)); }
async function withBusy(btn, fn) {
  if (btn.disabled) return;
  const label = [...btn.childNodes]; btn.disabled = true; btn.replaceChildren(h('span.spinner'));
  const slow = setTimeout(() => toast('Still waiting for an answer. Your network looks slow, please keep the app open.'), 7000);
  try { return await fn(); }
  catch (e) { toast(e.message, true); if (e.code === 'limit_new_phone' && S.user?.limits?.new_phone?.can_confirm !== false) setTimeout(() => openConfirmPhone(), 400); }
  finally { clearTimeout(slow); if (btn.isConnected) { btn.disabled = false; btn.replaceChildren(...label); } }
}
const quiet = (p) => p.catch(() => {});
function sheet(build, { onClose } = {}) {
  const scrim = h('div.scrim', { onclick: (e) => { if (e.target === scrim) close(); } });
  const box = h('div.sheet', { role: 'dialog', 'aria-modal': 'true' }, h('div.grabber'));
  const close = () => { scrim.remove(); onClose && onClose(); };
  box.append(...[].concat(build(close)));
  scrim.append(box); document.body.append(scrim);
  return close;
}
function copy(text, what = 'Copied') { navigator.clipboard?.writeText(text).then(() => toast(what), () => toast(text)); }
function topbar(title, { back = 'home', right } = {}) {
  return h('div.topbar', back ? h('button.iconbtn', { onclick: () => (typeof back === 'function' ? back() : go(back)), 'aria-label': 'Back' }, icon('back')) : null, h('h2.grow', title), right || null);
}
function kv(k, v, cls) { return h('div.kv', h('span', k), h('span' + (cls ? '.' + cls : ''), v)); }
function initials(name) { return String(name || '?').split(/\s+/).map(s => s[0]).slice(0, 2).join('').toUpperCase(); }
function wallet(ccy) { return S.wallets.find(w => w.currency === ccy); }
function statusBadge(st) {
  const map = { settled: 'good', succeeded: 'good', processing: 'warn', in_review: 'warn', pending: 'warn', requires_capture: 'warn', requires_payment_method: '', reversed: 'bad', failed: 'bad', canceled: 'bad', open: 'warn', overdue: 'bad', replied: 'good', resolved: 'good' };
  return h('span.badge' + (map[st] ? '.' + map[st] : ''), String(st).replace(/_/g, ' '));
}

// PIN confirmation sheet. Resolves with the PIN, or null if dismissed.
function askPin(title = 'Enter your PIN', sub) {
  return new Promise((resolve) => {
    let pin = ''; let done = false;
    const dots = h('div.pin-dots', [0, 1, 2, 3].map(() => h('i')));
    const paint = () => [...dots.children].forEach((d, i) => d.classList.toggle('on', i < pin.length));
    const close = sheet((close) => [
      h('h2', { style: { textAlign: 'center' } }, title), sub ? h('p.muted.small', { style: { textAlign: 'center', margin: '6px 0 0' } }, sub) : null, dots,
      h('p.faint.small', { style: { textAlign: 'center' } }, 'Sandbox PIN for demo accounts: 2580'),
      h('div.keypad', ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map(k => k === '' ? h('span') : h('button', { 'aria-label': k === '⌫' ? 'Delete' : k, onclick: () => {
        if (k === '⌫') pin = pin.slice(0, -1); else if (pin.length < 4) pin += k;
        paint();
        if (pin.length === 4) { done = true; setTimeout(() => { close(); resolve(pin); }, 120); }
      } }, k)))
    ], { onClose: () => { if (!done) resolve(null); } });
  });
}

// ---------- data ----------
const billsOnly = () => S.meta?.features?.wallet === false;
// The app's settings decide which screens exist, so a dropped request on a weak network must not leave them unknown.
const loadMeta = async () => { const m = await api('GET', '/v1/meta', null, { auth: false }).catch(() => null); if (m) { S.meta = m; store.set('meta', m); } return m; };
async function loadAll() {
  if (!S.meta && !await loadMeta()) throw new Error('We could not reach Howfar. Check your connection and try again.');
  if (billsOnly()) {
    [S.user, S.notif] = await Promise.all([api('GET', '/v1/me'), api('GET', '/v1/notifications')]); S.wallets = []; S.activity = []; S.holds = [];
    // With no wallet there is no balance to go stale, so the next open can start on the buy screen without waiting.
    store.set('me', S.user); return;
  }
  store.set('me', null);
  const [me, w, act, n, hl] = await Promise.all([api('GET', '/v1/me'), api('GET', '/v1/wallets'), api('GET', '/v1/activity?limit=30'), api('GET', '/v1/notifications'), api('GET', '/v1/holds').catch(() => ({ data: [] }))]);
  S.user = me; S.wallets = w.wallets; S.totalNgn = w.total_ngn; S.activity = act.data; S.notif = n; S.holds = hl.data;
  if (!wallet(S.cur)) S.cur = S.wallets[0]?.currency || 'NGN';
}
async function refreshLight() {
  try {
    if (billsOnly()) { const n = await api('GET', '/v1/notifications'), changed = n.unread !== S.notif.unread; S.notif = n; return changed; }
    const [w, act, n, hl] = await Promise.all([api('GET', '/v1/wallets'), api('GET', '/v1/activity?limit=30'), api('GET', '/v1/notifications'), api('GET', '/v1/holds').catch(() => ({ data: S.holds || [] }))]);
    const changed = JSON.stringify(w.wallets) !== JSON.stringify(S.wallets) || n.unread !== S.notif.unread || JSON.stringify(hl.data) !== JSON.stringify(S.holds);
    S.wallets = w.wallets; S.totalNgn = w.total_ngn; S.activity = act.data; S.notif = n; S.holds = hl.data;
    return changed;
  } catch { return false; }
}
function forget() { token.set(null); store.set('me', null); S.user = null; S.orders = null; S.bill = null; }
function signOut() { quiet(api('POST', '/v1/auth/logout')); forget(); S.auth = { step: 'id', mode: 'phone', identifier: '' }; render(); }

// ---------- auth ----------
function authScreen() {
  const a = S.auth; const cp = COPY[S.lang];
  if (a.step === 'otp') return otpScreen();
  if (a.step === 'pin') return pinSetupScreen();
  const idInput = h('input.input', { inputmode: a.mode === 'phone' ? 'tel' : 'email', autocomplete: a.mode === 'phone' ? 'tel' : 'email', placeholder: a.mode === 'phone' ? '0800 000 0001' : 'you@example.com', value: a.identifier, 'aria-label': a.mode === 'phone' ? 'Phone number' : 'Email', oninput: (e) => (a.identifier = e.target.value) });
  const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
    const id = a.mode === 'phone' && !a.identifier.startsWith('+') ? a.identifier : a.identifier;
    const r = await api('POST', '/v1/auth/otp:request', { identifier: id }, { auth: false });
    a.sent = r; a.step = 'otp'; render();
  }) }, cp.c);
  return h('div.screen',
    h('div.row', { style: { marginBottom: '34px' } }, h('img.logo', { src: 'icon.svg', alt: '' }), h('strong', { style: { fontSize: '19px' } }, 'Howfar'), h('span.grow'), S.meta?.sandbox ? h('span.chip', 'SANDBOX') : null),
    S.metaFailed ? h('div.banner', { style: { marginBottom: '16px' } }, icon('bolt', 18), h('div.grow', h('span', 'We cannot reach Howfar. Check your signal. ')), h('button.btn.small.ghost', { style: { width: 'auto' }, onclick: () => start() }, 'Try again')) : null,
    h('h1', cp.t), h('p.muted', { style: { marginTop: 0 } }, cp.s),
    h('div.row', { style: { margin: '18px 0' } }, Object.keys(COPY).map(l => h('button.chip' + (S.lang === l ? '.on' : ''), { onclick: () => { S.lang = l; render(); } }, { EN: 'English', HA: 'Hausa', YO: 'Yorùbá', IG: 'Igbo' }[l]))),
    h('div.seg', h('button' + (a.mode === 'phone' ? '.on' : ''), { onclick: () => { a.mode = 'phone'; render(); } }, 'Phone'), h('button' + (a.mode === 'email' ? '.on' : ''), { onclick: () => { a.mode = 'email'; render(); } }, 'Email')),
    h('label.field', h('span', a.mode === 'phone' ? 'Phone number' : 'Email address'), idInput),
    h('p.faint.small', S.meta?.sandbox ? 'We send a 6-digit code. Demo account: 0800 000 0001, code 123456.' : 'We send a 6-digit code to confirm it is you.'),
    btn,
    h('div.row', { style: { justifyContent: 'center', marginTop: '22px', gap: '14px' } }, h('span.faint.small.row', icon('shield', 14), 'Bank-grade encryption'), h('span.faint.small.row', icon('lock', 14), 'CBN tiered KYC'))
  );
}
function otpScreen() {
  const a = S.auth; const boxes = [];
  const submit = async () => {
    const code = boxes.map(b => b.value).join('');
    if (code.length !== 6 || a.checking) return;
    a.checking = true; note.replaceChildren(h('span.spinner'), ' Checking your code');
    try {
      const r = await api('POST', '/v1/auth/otp:verify', { identifier: a.identifier, code }, { auth: false });
      token.set(r.token);
      await loadAll();
      a.checking = false;
      if (needsPin()) { a.isNew = r.is_new; render(); }
      else { go('home'); render(); if (r.new_phone?.can_confirm) setTimeout(() => openConfirmPhone(), 300); }
    } catch (e) {
      a.checking = false; toast(e.message, true);
      if (token.get()) { S.loadError = e.message; return render(); }          // the code was right, only loading the account failed
      note.replaceChildren(); boxes.forEach(b => (b.value = '')); boxes[0].focus();
    }
  };
  const note = h('p.small.muted.row', { role: 'status', style: { minHeight: '20px' } });
  for (let i = 0; i < 6; i++) boxes.push(h('input', { inputmode: 'numeric', maxlength: 1, autocomplete: i === 0 ? 'one-time-code' : 'off', 'aria-label': 'Digit ' + (i + 1),
    oninput: (e) => {
      const v = e.target.value.replace(/\D/g, '');
      if (v.length > 1) { v.split('').slice(0, 6).forEach((d, j) => boxes[j] && (boxes[j].value = d)); return submit(); }
      e.target.value = v; if (v && boxes[i + 1]) boxes[i + 1].focus(); submit();
    },
    onkeydown: (e) => { if (e.key === 'Backspace' && !e.target.value && boxes[i - 1]) boxes[i - 1].focus(); } }));
  setTimeout(() => boxes[0].focus(), 50);
  return h('div.screen', topbar('', { back: () => { a.step = 'id'; render(); } }),
    h('h1', 'Enter the code'), h('p.muted', `Sent to ${a.sent?.destination || a.identifier}. ${a.sent?.sandbox_hint || ''}`),
    h('div.otp', boxes), note,
    h('button.btn.ghost', { onclick: async (e) => withBusy(e.currentTarget, async () => { a.sent = await api('POST', '/v1/auth/otp:request', { identifier: a.identifier }, { auth: false }); toast('New code sent'); }) }, 'Resend code'));
}
function pinSetupScreen() {
  const a = S.auth;
  const name = h('input.input', { placeholder: 'Full name', value: S.user?.name || '', autocomplete: 'name' });
  const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
    if (!S.user.name || name.value !== S.user.name) await api('PATCH', '/v1/me', { name: name.value });
    const p1 = await askPin('Create a 4-digit PIN', 'You will use it to approve every payment');
    if (!p1) return;
    const p2 = await askPin('Confirm your PIN');
    if (p1 !== p2) return toast('PINs did not match. Try again.', true);
    await api('POST', '/v1/me/pin', { pin: p1 });
    await loadAll(); a.step = 'id'; toast('Wallet ready'); go('verify');
  }) }, 'Create PIN');
  return h('div.screen', h('h1', 'Set up your wallet'), h('p.muted', 'Your name should match your ID. Then pick a transaction PIN.'), h('label.field', h('span', 'Full name'), name), btn);
}

// ---------- home ----------
function homeScreen() {
  const u = S.user; const w = wallet(S.cur) || S.wallets[0];
  const total = money(S.totalNgn, 'NGN');
  const hero = h('div.hero',
    h('div.row.between', h('span.small', { style: { opacity: .8 } }, 'Total balance'), h('span.chip', { style: { borderColor: 'rgba(255,255,255,.25)', color: '#e8e5ff' } }, u.tier_label)),
    h('div.big', w ? money(w.balance, w.currency) : total),
    h('div.small', { style: { opacity: .75 } }, `${w?.name || ''} · all wallets ≈ ${total}`),
    h('div.wallets', S.wallets.map(x => h('button.wallet' + (x.currency === S.cur ? '.on' : ''), { onclick: () => { S.cur = x.currency; render(); } }, h('div.small', `${x.flag} ${x.currency}`), h('div.b', money(x.balance, x.currency)))),
      h('button.wallet', { onclick: openCurrencySheet, 'aria-label': 'Add currency' }, h('div.small', '＋ Add'), h('div.b', 'currency'))),
    h('div.actions',
      h('button.action', { onclick: () => go('add') }, icon('plus'), 'Add'),
      h('button.action', { onclick: () => { S.send = null; go('send'); } }, icon('send'), 'Send'),
      h('button.action', { onclick: () => go('exchange') }, icon('swap'), 'Exchange'),
      h('button.action', { onclick: () => go('receive') }, icon('down'), 'Receive')));
  const svc = (ic, label, fn) => h('button.svc', { onclick: fn }, h('span.ic', icon(ic, 20)), label);
  const f = S.meta?.features || { bills: true, loans: true, ajo: true, agents: true };
  const tiles = h('div.svcs', { style: { marginTop: '14px' } },
    svc('globe', 'Send abroad', () => { S.send = { mode: 'abroad', step: 'dest' }; go('send'); }), f.bills ? svc('bolt', 'Bills & airtime', () => go('bills')) : null,
    f.loans ? svc('chart', 'Loans', () => go('loans')) : null, f.ajo ? svc('user', 'Ajo circles', () => go('ajo')) : null,
    f.agents ? svc('store', 'Cash agents', () => go('agents')) : null, svc('card', 'Virtual card', () => go('cards')),
    svc('vault', 'Vaults', () => go('vaults')), svc('qr', 'Scan & pay', () => go('qr')), svc('bank', 'Account no. & auto-pay', () => go('autopay')));
  const verify = u.tier < 2 ? h('button.banner', { style: { marginTop: '12px', width: '100%', textAlign: 'left', color: 'inherit' }, onclick: () => go('verify') }, icon('shield'), h('div.grow', h('strong', 'Verify your identity'), h('div.muted.small', 'Unlock foreign currencies, international transfers and higher limits.')), icon('chev')) : null;
  return h('div.screen',
    h('div.topbar', h('div.avatar', initials(u.name)), h('div.grow', h('div.faint.small', 'Good to see you'), h('strong', u.name || '@' + u.handle)),
      h('button.iconbtn', { onclick: () => go('notifications'), 'aria-label': 'Notifications' }, icon('bell'), S.notif.unread ? h('span.dot') : null)),
    hero, newPhoneBanner(u.limits?.new_phone), (S.holds || []).map(holdBanner), verify, tiles,
    h('div.row.between', h('h3', 'Recent activity'), h('button.btn.small.ghost', { onclick: () => go('activity') }, 'See all')),
    activityList(S.activity.slice(0, 6)));
}
// ---------- holds (complaints.md #3): what is held, why, what releases it, and when a person decides ----------
// Same clock as the server's messages (Lagos time), whatever timezone the phone is set to.
const decideTime = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' WAT';
function holdBanner(hd) {
  return h('button.banner.hold', { style: { marginTop: '12px', width: '100%', textAlign: 'left', color: 'inherit' }, onclick: () => go('transfer/' + hd.ref_id) },
    icon('shield'), h('div.grow', h('strong', `${money(hd.amount, hd.currency)} held for a check`),
      h('div.muted.small', hd.escalated ? 'We are late deciding. A team lead has it.' : hd.can_self_release ? 'Release it yourself in a minute, or a person decides by ' + decideTime(hd.decide_by) + '.' : 'A person decides by ' + decideTime(hd.decide_by) + '. The rest of your money works as normal.')), icon('chev'));
}
function holdCard(hd) {
  if (!hd || hd.status !== 'open') return null;
  return h('div.card.hold',
    h('div.row', icon('shield', 18), h('strong', `${money(hd.amount, hd.currency)} is held. The rest of your money works as normal.`)),
    h('h4', 'Why'), h('p.small', hd.reason),
    h('h4', 'What happens next'), h('p.small', hd.next_step),
    h('p.small.faint', hd.escalated ? 'We are late deciding, sorry. A team lead now has it.' : 'If you do nothing, a person decides by ' + decideTime(hd.decide_by) + '. We will not keep it longer without telling you.'),
    hd.can_self_release ? h('button.btn', { style: { marginTop: '8px' }, onclick: () => openRelease(hd) }, icon('user', 18), "Confirm it's me") : null,
    h('button.btn.ghost', { style: { marginTop: '8px' }, onclick: () => window.HFApp.openHelp({ kind: 'transfer', id: hd.ref_id, label: `your held ${money(hd.amount, hd.currency)} transfer` }, 'account_locked') }, icon('sparkle', 18), 'Talk to a person'));
}
function openRelease(hd) {
  const st = { type: 'nin' };
  const num = h('input.input', { inputmode: 'numeric', maxlength: 11, placeholder: '11 digits', autocomplete: 'off', 'aria-label': 'BVN or NIN', oninput: (e) => (st.value = e.target.value.replace(/\D/g, '')) });
  const label = h('span', 'Take a live selfie');
  const cam = h('input', { type: 'file', accept: 'image/*', capture: 'user', style: { display: 'none' }, onchange: (e) => { const f = e.target.files[0]; if (f) readImage(f, (d) => { st.selfie = d; label.textContent = 'Selfie added · retake'; }); } });
  const pick = (t) => h('button.chip' + (st.type === t ? '.on' : ''), { onclick: (e) => { st.type = t; [...e.currentTarget.parentNode.children].forEach(c => c.classList.toggle('on', c === e.currentTarget)); } }, t.toUpperCase());
  sheet((close) => [
    h('h2', "Confirm it's you"),
    h('p.muted.small', 'Use the BVN or NIN already on your account, then take a selfie. We match your face to the photo on that ID. If it matches, the transfer goes straight away.'),
    h('div.row', { style: { gap: '8px', margin: '10px 0' } }, pick('nin'), pick('bvn')),
    h('label.field', h('span', 'Number'), num), cam,
    h('button.btn.ghost', { onclick: () => cam.click() }, icon('user', 18), label),
    h('p.faint.small', 'We never store your BVN, NIN or selfie, only the result. Someone with your phone and PIN still cannot pass this.'),
    h('button.btn', { style: { marginTop: '8px' }, onclick: async () => {
      if (String(st.value || '').length !== 11) return toast('Enter all 11 digits', true);
      if (!st.selfie) return toast('Take a selfie first', true);
      close();
      const pin = await askPin("Confirm it's you", 'Enter your PIN to finish'); if (!pin) return;
      try {
        await api('POST', `/v1/identity/holds/${hd.id}/release`, { type: st.type, value: st.value, selfie_image: st.selfie, pin });
        toast('Thanks, it is you. Your transfer is on its way.'); await loadAll(); render();
      } catch (e) { toast(e.message, true); quiet(loadAll().then(render)); }
    } }, 'Check and release')]);
}
// ---------- new phone, same number (complaints.md #4) ----------
function newPhoneBanner(np) {
  if (!np) return null;
  return h('button.banner.hold', { style: { marginTop: '12px', width: '100%', textAlign: 'left', color: 'inherit' }, onclick: () => (np.can_confirm ? openConfirmPhone() : window.HFApp.openHelp(null, 'login')) },
    icon('shield'), h('div.grow', h('strong', 'New phone: up to ' + money(np.limit_ngn, 'NGN') + ' for now'),
      h('div.muted.small', `${money(np.remaining_ngn, 'NGN')} left until ${decideTime(np.until)}. ` + (np.can_confirm ? "Confirm it's you with a selfie for your full limits now." : 'Full limits come back then. Questions? Tap to ask a person.'))), icon('chev'));
}
function openConfirmPhone() {
  if (document.querySelector('.sheet')) return;             // never stack two sheets (double OTP submit, double tap)
  const np = S.user?.limits?.new_phone;
  const st = { type: 'nin', forgot: false };
  const num = h('input.input', { inputmode: 'numeric', maxlength: 11, placeholder: '11 digits', autocomplete: 'off', 'aria-label': 'BVN or NIN', oninput: (e) => (st.value = e.target.value.replace(/\D/g, '')) });
  const label = h('span', 'Take a live selfie');
  const cam = h('input', { type: 'file', accept: 'image/*', capture: 'user', style: { display: 'none' }, onchange: (e) => { const f = e.target.files[0]; if (f) readImage(f, (d) => { st.selfie = d; label.textContent = 'Selfie added · retake'; }); } });
  const pick = (t) => h('button.chip' + (st.type === t ? '.on' : ''), { onclick: (e) => { st.type = t; [...e.currentTarget.parentNode.children].forEach(c => c.classList.toggle('on', c === e.currentTarget)); } }, t.toUpperCase());
  const forgot = h('label.row.small', { style: { gap: '8px', margin: '10px 0' } }, h('input', { type: 'checkbox', onchange: (e) => (st.forgot = e.target.checked) }), "I forgot my PIN: set a new one after the selfie");
  sheet((close) => [
    h('h2', "Confirm it's you"),
    h('p.muted.small', `This is a new phone, so it can send up to ${money(np?.limit_ngn ?? 2_000_000, 'NGN')} for now. Confirm it's you for your full limits straight away. We match your selfie to the photo on the BVN or NIN on your account. Your old phone will be signed out${S.meta?.sms_texts ? ' and we text your number' : ''}.`),
    h('div.row', { style: { gap: '8px', margin: '10px 0' } }, pick('nin'), pick('bvn')),
    h('label.field', h('span', 'Number'), num), cam,
    h('button.btn.ghost', { onclick: () => cam.click() }, icon('user', 18), label), forgot,
    h('p.faint.small', 'We never store your BVN, NIN or selfie, only the result.'),
    h('button.btn', { style: { marginTop: '8px' }, onclick: async () => {
      if (String(st.value || '').length !== 11) return toast('Enter all 11 digits', true);
      if (!st.selfie) return toast('Take a selfie first', true);
      close();
      const body = { type: st.type, value: st.value, selfie_image: st.selfie };
      if (st.forgot) { const a = await askPin('New PIN'); if (!a) return; const b = await askPin('Enter it again'); if (!b) return; if (a !== b) return toast('The PINs did not match. Try again.', true); body.new_pin = a; }
      else { const pin = await askPin("Confirm it's you", 'Enter your PIN to finish'); if (!pin) return; body.pin = pin; }
      try {
        const r = await api('POST', '/v1/identity/new-phone', body);
        toast(`Done. Full limits are back${r.pin_reset ? ' and your new PIN is set' : ''}.${r.signed_out ? ' Your old phone was signed out.' : ''}`); await loadAll(); render();
      } catch (e) { toast(e.message, true); }
    } }, 'Check and confirm')]);
}
// ---------- one line of history: why, how you agreed, the fee, and "Question this" (complaints.md #5) ----------
function openTxn(r) {
  sheet((close) => [
    h('div.muted.small', new Date(r.created_at).toLocaleString()),
    h('h2', { style: { margin: '4px 0' } }, r.title),
    h('div', { style: { fontSize: '26px', fontWeight: 650 } }, money(r.direction === 'in' ? r.amount : -r.amount, r.currency, { sign: true })),
    r.status && r.status !== 'settled' ? h('div', { style: { marginTop: '6px' } }, statusBadge(r.status)) : null,
    r.reason ? [h('h4', 'What it was'), h('p.small', r.reason)] : null,
    r.fee ? [h('h4', 'Fee'), h('p.small', `${money(r.fee, r.currency)} of this was our fee. ${r.fee_note || ''}`)] : r.direction === 'out' ? [h('h4', 'Fee'), h('p.small', 'No fee.')] : null,
    r.how_agreed ? [h('h4', 'How you agreed'), h('p.small', r.how_agreed)] : null,
    r.automatic ? h('p.small.faint', 'This was automatic. See and stop automatic payments in Profile, Automatic payments.') : null,
    h('p.faint.small', 'Ref ' + r.transaction_id),
    r.transfer_id ? h('button.btn.ghost', { style: { marginTop: '8px' }, onclick: () => { close(); go('transfer/' + r.transfer_id); } }, 'Track this transfer') : null,
    r.direction === 'out' ? h('button.btn', { style: { marginTop: '8px' }, onclick: () => { close(); window.HFApp.openHelp({ kind: 'txn', id: r.transaction_id, label: `${money(r.amount, r.currency)} · ${r.title}` }, 'charge'); } }, icon('sparkle', 18), 'Question this') : null].flat().filter(x => x != null && x !== false));
}
function consentsScreen() {
  const box = h('div', h('div.empty', h('span.spinner')));
  api('GET', '/v1/me/consents').then(r => box.replaceChildren(r.data.length ? h('div.list', r.data.map(c => h('div.item', h('div.grow', h('strong', c.label),
    h('div.faint.small', `${c.takes} Since ${new Date(c.since).toLocaleDateString()}.`), c.note ? h('div.faint.small', c.note) : null),
    c.can_turn_off ? h('button.btn.small.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => {
      if (c.kind === 'ajo_auto_debit') await api('POST', `/v1/ajo/${c.ref}/auto-debit`, { on: false });
      else { const pin = await askPin('Turn off', c.label); if (!pin) return; await api('POST', `/v1/payment-methods/${c.ref}/autocollect`, { enabled: false, pin }); }
      toast('Turned off'); render(); }) }, 'Turn off') : null)))
    : h('div.card.empty', 'Nothing can take money from your wallet automatically. Every payment needs your PIN or your card.'))).catch(e => box.replaceChildren(h('div.empty', e.message)));
  return h('div.screen', topbar('Automatic payments', { back: 'profile' }), h('p.small.muted', 'Everything you have allowed to take money without asking each time. Howfar never adds a charge you did not see first.'), box);
}
function tile(ic, title, sub, onclick) { return h('button.tile', { onclick }, h('div.ic', icon(ic)), h('div', h('strong', title), h('div.faint.small', sub))); }
function activityList(rows) {
  if (!rows.length) return h('div.list', h('div.empty', 'No activity yet. Add money to get started.'));
  return h('div.list', rows.map(r => h('button.item', { onclick: () => openTxn(r) },
    h('div.avatar', icon(r.direction === 'in' ? 'down' : r.type === 'FX_CONVERT' ? 'swap' : r.type === 'CARD_SPEND' ? 'card' : 'send', 18)),
    h('div.grow', h('div', { style: { fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, r.title), h('div.faint.small', `${ago(r.created_at)}${r.rail ? ' · ' + r.rail.replace('_', ' ') : ''}`)),
    h('div', { style: { textAlign: 'right' } }, h('div.amt' + (r.direction === 'in' ? '.good' : ''), money(r.direction === 'in' ? r.amount : -r.amount, r.currency, { sign: true })), ['processing', 'in_review', 'reversed'].includes(r.status) ? statusBadge(r.status) : null))));
}
function openCurrencySheet() {
  const all = Object.keys(FLAG).filter(c => !wallet(c));
  sheet((close) => [h('h2', 'Open a currency account'), h('p.muted.small', 'Hold, receive and spend like a local. Free to open.'),
    h('div.list', { style: { marginTop: '12px' } }, all.map(c => h('button.item', { onclick: async () => {
      try { await api('POST', '/v1/wallets', { currency: c }); await loadAll(); S.cur = c; close(); render(); toast(`${c} account opened`); }
      catch (e) { toast(e.message, true); if (e.code === 'tier_required') { close(); go('verify'); } }
    } }, h('span', { style: { fontSize: '22px' } }, FLAG[c]), h('div.grow', h('strong', c), h('div.faint.small', S.meta?.currencies?.[c]?.name || '')), icon('plus', 18))))]);
}

// ---------- add money ----------
function addScreen() {
  const ccy = S.cur;
  const st = S.add ||= { method: ccy === 'NGN' ? 'bank_transfer' : 'card', amount: '' };
  const methods = ccy === 'NGN' ? ['bank_transfer', 'card', 'enaira', 'ussd'] : ['card', 'bank_transfer'];
  if (!methods.includes(st.method)) st.method = methods[0];
  const amt = h('input.amount-input', { inputmode: 'decimal', placeholder: '0.00', value: st.amount, 'aria-label': 'Amount', oninput: (e) => (st.amount = e.target.value) });
  const fm = S.meta?.fund_methods || {};
  const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
    const amount = toMinor(st.amount, ccy); if (!amount) throw new Error('Enter an amount');
    const c = await api('POST', '/v1/wallets/fund', { currency: ccy, amount, method: st.method, save_card: st.method === 'card' && !!st.save }, { idem: true });
    if (c.next_action?.type === 'redirect' && c.next_action.url) { window.HFApp.startCheckout(c, st.method); return; }
    let tries = 0, cur = c;
    while (cur.status === 'pending' && tries++ < 40) { await new Promise(r => setTimeout(r, 700)); cur = await api('GET', '/v1/charges/' + c.id); }
    await loadAll(); S.add = null;
    if (cur.status !== 'succeeded') throw new Error('Payment is still being confirmed. We will credit you once the provider confirms.');
    success('Money added', money(cur.net, ccy), [kv('Method', fm[st.method]?.name || st.method), kv('Fee', money(cur.fee, ccy)), kv('Reference', cur.id)]);
  }) }, 'Add money');
  return h('div.screen', topbar('Add money'),
    currencyPicker(ccy, (c) => { S.cur = c; render(); }),
    h('div.card', h('div.tiny.faint', 'Amount'), h('div.row', h('span', { style: { fontSize: '30px', fontWeight: 600, color: 'var(--text-3)' } }, HF.SYM[ccy]), amt)),
    h('h3', 'Pay with'),
    methods.map(m => h('button.option' + (st.method === m ? '.on' : ''), { onclick: () => { st.method = m; render(); } },
      h('div.row.between', h('strong', fm[m]?.name || m), h('span.faint.small', fm[m]?.bps ? `${fm[m].bps / 100}% fee` : 'Free')))),
    st.method === 'card' ? h('label.row', { style: { margin: '10px 2px', gap: '8px' } }, h('input', { type: 'checkbox', checked: !!st.save, onchange: (e) => (st.save = e.target.checked) }), h('span.small', 'Save this card for faster payments. It is never charged automatically unless you switch on auto-pay.')) : null,
    S.meta?.sandbox ? h('div.banner', icon('bolt', 18), h('span', 'Sandbox: payments confirm in about a second. Your wallet is only credited after we verify the payment with the provider.')) : null,
    btn, ccy === 'NGN' ? h('button.btn.ghost', { onclick: () => go('autopay') }, 'Use my personal account number instead') : h('button.btn.ghost', { onclick: () => go('receive') }, 'Get my account details instead'));
}
function currencyPicker(ccy, onPick) {
  return h('div.row', { style: { gap: '6px', overflowX: 'auto', marginBottom: '12px' } }, S.wallets.map(w => h('button.chip' + (w.currency === ccy ? '.on' : ''), { onclick: () => onPick(w.currency) }, `${w.flag} ${w.currency}`)));
}
function success(title, big, rows = [], actions = []) {
  sheet((close) => [h('div.success', h('div.ring', icon('check', 34)), h('div.muted', title), h('div', { style: { fontSize: '30px', fontWeight: 650, letterSpacing: '-.02em', margin: '4px 0 10px' } }, big)),
    h('div.card', rows), ...actions, h('button.btn', { onclick: () => { close(); go('home'); } }, 'Done')]);
}

// ---------- receive ----------
function receiveScreen() {
  const w = wallet(S.cur) || S.wallets[0]; const d = w.account_details;
  const labels = { bank_name: 'Bank', bank_code: 'Bank code', account_number: 'Account number', account_name: 'Account name', routing_number: 'Routing number', sort_code: 'Sort code', iban: 'IBAN', bic: 'BIC', swift: 'SWIFT', paybill: 'Paybill', account: 'Account', merchant_id: 'Merchant ID' };
  return h('div.screen', topbar('Receive money'), currencyPicker(w.currency, (c) => { S.cur = c; render(); }),
    h('div.card', h('div.row.between', h('strong', `${w.flag} ${w.currency} account`), h('span.badge', d ? d.rail : 'Not set up')), h('div.divider'),
      !d ? h('p.muted.small', w.currency === 'NGN' ? 'Get your own account number, then anyone can pay you from any Nigerian bank app.' : `${w.currency} account details are not available yet.`) : Object.entries(d).filter(([k, v]) => k !== 'rail' && v).map(([k, v]) => h('div.kv', h('span', labels[k] || k), h('button', { style: { background: 'none', border: 0, padding: 0, textAlign: 'right' }, onclick: () => copy(String(v), labels[k] + ' copied') }, h('span.row', { style: { gap: '6px' } }, String(v), icon('copy', 14)))))),
    !d && w.currency === 'NGN' ? h('button.btn', { onclick: () => go('autopay') }, 'Get my account number') : null,
    d && h('p.muted.small', w.currency === 'NGN' ? 'Anyone can pay this account from any Nigerian bank app. It lands in seconds.' : `Share these details with clients, employers or platforms abroad. They pay you like a local ${w.currency} account, no SWIFT fees on your side.`),
    d && h('button.btn.ghost', { onclick: () => copy(Object.entries(d).filter(([k]) => k !== 'rail').map(([k, v]) => `${labels[k] || k}: ${v}`).join('\n'), 'Details copied') }, icon('copy', 18), 'Copy all details'),
    S.meta?.sandbox && h('h3', 'Sandbox'),
    S.meta?.sandbox && h('button.btn.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => {
      const amount = w.currency === 'NGN' ? 25_000_00 : 250 * 10 ** dec(w.currency);
      await api('POST', '/v1/sandbox/inbound', { currency: w.currency, amount, sender_name: w.currency === 'NGN' ? 'Chidi Eze' : 'Upwork Global Inc.' });
      await loadAll(); toast(`Received ${money(amount, w.currency)}`); render();
    }) }, 'Simulate an incoming payment'));
}

// ---------- QR / Howtag ----------
// The QR library is a quarter of the app's code and one screen uses it, so it loads when that screen opens.
let qrLib;
const loadQr = () => qrLib ||= new Promise((ok, no) => { const s = h('script', { src: 'qr.js', onload: ok, onerror: () => { qrLib = null; s.remove(); no(new Error('No connection to Howfar. Check your signal and try again.')); } }); document.head.append(s); });
function qrScreen() {
  if (typeof qrcode === 'undefined') {
    const box = h('div', h('div.empty', h('span.spinner')));
    loadQr().then(() => { if (box.isConnected) render(); }, e => box.replaceChildren(retryBox(e, render)));
    return h('div.screen', topbar('Scan & pay'), box);
  }
  const payload = `howfar://pay?to=@${S.user.handle}`;
  const qr = qrcode(0, 'M'); qr.addData(payload); qr.make();
  const n = qr.getModuleCount(); const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', `0 0 ${n} ${n}`); svg.setAttribute('width', '172'); svg.setAttribute('height', '172'); svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Your Howfar QR code');
  let d = ''; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); p.setAttribute('fill', '#120f26'); svg.append(p);
  const to = h('input.input', { placeholder: '@howtag or phone', 'aria-label': 'Howtag' });
  return h('div.screen', topbar('Scan & pay'),
    h('div.card', { style: { textAlign: 'center' } }, h('div.qrbox', svg), h('h2', { style: { marginTop: '12px' } }, '@' + S.user.handle), h('p.muted.small', 'Anyone on Howfar can scan this to pay you instantly, free.'),
      h('button.btn.ghost', { onclick: () => copy('@' + S.user.handle, 'Howtag copied') }, icon('copy', 18), 'Copy Howtag')),
    h('h3', 'Pay a Howtag'), h('div.card', h('label.field', h('span', 'Recipient'), to),
      h('button.btn', { onclick: () => { S.send = { mode: 'howfar', to: to.value }; go('send'); } }, 'Continue')));
}

// ---------- send ----------
function sendScreen() {
  const st = S.send ||= { mode: 'howfar', step: 'dest' };
  const seg = h('div.seg', h('button' + (st.mode === 'howfar' ? '.on' : ''), { onclick: () => { S.send = { mode: 'howfar' }; render(); } }, 'Howfar user'), h('button' + (st.mode !== 'howfar' ? '.on' : ''), { onclick: () => { S.send = { mode: 'abroad', step: 'dest' }; render(); } }, 'Bank or abroad'));
  return h('div.screen', topbar(st.mode === 'howfar' ? 'Send money' : 'Send to a bank', { back: st.mode === 'abroad' && st.step !== 'dest' ? () => { st.step = { amount: 'dest', rail: 'amount', details: 'rail', review: 'details' }[st.step]; render(); } : 'home' }), seg, st.mode === 'howfar' ? sendHowfar(st) : sendAbroad(st));
}
function sendHowfar(st) {
  const ccy = st.ccy || S.cur;
  const to = h('input.input', { placeholder: '@howtag or phone number', value: st.to || '', 'aria-label': 'Recipient', oninput: (e) => { st.to = e.target.value; st.found = null; } , onblur: async () => { if (!st.to) return; try { st.found = await api('GET', '/v1/recipients/lookup?to=' + encodeURIComponent(st.to)); found.replaceChildren(h('span.good.small.row', icon('check', 14), st.found.name + ' · @' + st.found.handle)); } catch (e) { found.replaceChildren(h('span.bad.small', e.message)); } } });
  const found = h('div', { style: { minHeight: '20px', marginTop: '-4px', marginBottom: '8px' } }, st.found ? h('span.good.small', st.found.name) : null);
  const amt = h('input.amount-input', { inputmode: 'decimal', placeholder: '0.00', value: st.amount || '', 'aria-label': 'Amount', oninput: (e) => (st.amount = e.target.value) });
  const note = h('input.input', { placeholder: "What's it for? (optional)", value: st.note || '', oninput: (e) => (st.note = e.target.value) });
  const w = wallet(ccy);
  const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
    const amount = toMinor(st.amount, ccy); if (!amount) throw new Error('Enter an amount');
    const who = st.found || await api('GET', '/v1/recipients/lookup?to=' + encodeURIComponent(st.to || ''));
    const pin = await askPin('Approve transfer', `${money(amount, ccy)} to ${who.name}`); if (!pin) return;
    const t = await api('POST', '/v1/p2p', { to: st.to, amount, currency: ccy, note: st.note, pin }, { idem: st });
    S.send = null; await loadAll();
    success('Sent to ' + who.name, money(amount, ccy), [kv('Fee', 'Free'), kv('Arrived', 'Instantly'), kv('Reference', t.id)]);
  }) }, 'Send');
  return [h('label.field', h('span', 'To'), to), found,
    currencyPicker(ccy, (c) => { st.ccy = c; render(); }),
    h('div.card', h('div.tiny.faint', 'Amount'), h('div.row', h('span', { style: { fontSize: '30px', fontWeight: 600, color: 'var(--text-3)' } }, HF.SYM[ccy]), amt), h('div.faint.small', `Balance ${money(w?.balance || 0, ccy)} · free and instant`)),
    h('label.field', { style: { marginTop: '12px' } }, h('span', 'Note'), note), btn];
}
function sendAbroad(st) {
  if (st.step === 'dest') {
    const q = h('input.input', { placeholder: 'Search country or currency', 'aria-label': 'Search', oninput: (e) => { const s = e.target.value.toLowerCase(); [...list.children].forEach(el => (el.style.display = el.dataset.k.includes(s) ? '' : 'none')); } });
    const list = h('div.list', DESTS.map(([cc, name, ccy, flag]) => h('button.item', { 'data-k': (name + ' ' + ccy).toLowerCase(), onclick: () => { Object.assign(st, { country: cc, countryName: name, dest: ccy, flag, step: 'amount', src: wallet(S.cur) ? S.cur : 'NGN' }); render(); } },
      h('span', { style: { fontSize: '24px' } }, flag), h('div.grow', h('strong', name), h('div.faint.small', ccy)), icon('chev', 18))));
    const recent = S.bens?.length ? [h('h3', 'Recent recipients'), h('div.list', S.bens.slice(0, 4).map(b => h('button.item', { onclick: () => { const d = DESTS.find(x => x[0] === b.country) || DESTS.find(x => x[2] === b.currency); Object.assign(st, { country: d[0], countryName: d[1], dest: d[2], flag: d[3], step: 'amount', src: S.cur, ben: { ...b.details }, railPref: b.rail }); render(); } },
      h('div.avatar', initials(b.name)), h('div.grow', h('strong', b.name), h('div.faint.small', `${b.currency} · ${b.rail.replace('_', ' ')}`)), icon('chev', 18))))] : [];
    if (!S.bens) api('GET', '/v1/beneficiaries').then(r => { S.bens = r.data; if (r.data.length) render(); }).catch(() => {});
    return [h('p.muted', { style: { marginTop: 0 } }, 'Where is the money going?'), ...recent, h('h3', 'All destinations'), h('label.field', q), list];
  }
  if (st.step === 'amount') {
    const amt = h('input.amount-input', { inputmode: 'decimal', placeholder: '0.00', value: st.amount || '', 'aria-label': 'You send', oninput: (e) => (st.amount = e.target.value) });
    const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
      const amount = toMinor(st.amount, st.src); if (!amount) throw new Error('Enter an amount');
      st.quote = await api('POST', '/v1/transfers/quote', { source_currency: st.src, dest_currency: st.dest, dest_country: st.country, amount });
      st.option = st.quote.options.find(o => o.rail === st.railPref) || st.quote.options.find(o => o.recommended);
      st.step = 'rail'; render();
    }) }, 'Compare routes');
    return [h('div.card', h('div.row.between', h('span.muted.small', 'Sending to'), h('strong', `${st.flag} ${st.countryName}`))),
      h('h3', 'Pay from'), currencyPicker(st.src, (c) => { st.src = c; render(); }),
      h('div.card', h('div.tiny.faint', 'You send'), h('div.row', h('span', { style: { fontSize: '30px', fontWeight: 600, color: 'var(--text-3)' } }, HF.SYM[st.src]), amt), h('div.faint.small', `Balance ${money(wallet(st.src)?.balance || 0, st.src)}`)),
      S.user.tier < 2 ? h('div.banner', { style: { marginTop: '12px' } }, icon('shield', 18), h('span', 'International transfers need Tier 2. ', h('a', { href: '#/verify' }, 'Verify now'))) : null, btn];
  }
  if (st.step === 'rail') {
    const opts = st.quote.options;
    const countdown = h('span.faint.small');
    const exp = opts.find(o => o.expires_at)?.expires_at;
    if (exp) every(1000, () => { const s = Math.max(0, Math.round((new Date(exp) - Date.now()) / 1000)); countdown.textContent = s ? `Rate locked for ${s}s` : 'Rate expired, tap Compare again'; });
    return [h('div.row.between', h('p.muted', { style: { margin: 0 } }, `${opts.length} route${opts.length > 1 ? 's' : ''} to ${st.countryName}`), countdown),
      h('div', { style: { marginTop: '10px' } }, opts.map(o => h('button.option' + (st.option?.rail === o.rail ? '.on' : ''), { onclick: () => { st.option = o; render(); } },
        h('div.row.between', h('strong', o.rail_name), o.recommended ? h('span.badge.good', 'Best value') : null),
        h('div.row.between', { style: { marginTop: '8px' } }, h('div', h('div.faint.small', 'They get'), h('div.amt', { style: { fontSize: '18px' } }, money(o.receive_amount, o.dest_currency))),
          h('div', { style: { textAlign: 'right' } }, h('div.faint.small', 'Arrives'), h('div', { style: { fontWeight: 500 } }, eta(o.eta_seconds)))),
        h('div.divider'),
        kv('Transfer fee', money(o.fee, o.source_currency)),
        o.source_currency !== o.dest_currency ? kv('Our rate', rateText(o.source_currency, o.dest_currency, o.rate)) : null,
        o.source_currency !== o.dest_currency ? kv('Mid-market', `${rateText(o.source_currency, o.dest_currency, o.mid_rate)} · ${(o.markup_bps / 100).toFixed(2)}% markup`) : null,
        kv('Total you pay', money(o.total_debit, o.source_currency)),
        kv('Total cost', o.total_cost_pct + '%', o.total_cost_pct < 2 ? 'good' : o.total_cost_pct > 5 ? 'warn' : null)))),
      h('p.faint.small', 'Total cost is the fee plus FX markup compared with the mid-market rate. Banks and PayPal typically charge 3 to 6% on the same transfer.'),
      h('button.btn', { disabled: !st.option, onclick: () => { st.step = 'details'; st.ben = st.ben || {}; render(); } }, 'Continue with ' + (st.option?.rail_name || ''))];
  }
  if (st.step === 'details') {
    const o = st.option; const ben = st.ben ||= {};
    const fields = o.required_fields.map(f => {
      if (f === 'bank_code' && o.rail === 'NIP') return h('label.field', h('span', 'Bank'), h('select.input', { onchange: (e) => (ben.bank_code = e.target.value) }, h('option', { value: '' }, 'Choose bank'), NG_BANKS.map(([c, n]) => h('option', { value: c, selected: ben.bank_code === c }, n))));
      const [label, ph] = FIELD[f] || [f, ''];
      return h('label.field', h('span', label), h('input.input', { value: ben[f] || '', placeholder: ph, autocomplete: 'off', oninput: (e) => (ben[f] = e.target.value.trim()) }));
    });
    const nameIn = h('input.input', { value: ben.name || '', placeholder: 'As it appears on their account', autocomplete: 'off', oninput: (e) => (ben.name = e.target.value) });
    const verifyBox = h('div');
    const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
      if (!ben.name) throw new Error('Enter the recipient name');
      const missing = o.required_fields.filter(f => !ben[f]); if (missing.length) throw new Error('Fill in ' + missing.map(f => (FIELD[f] || [f])[0]).join(', '));
      const r = await api('POST', '/v1/transfers/name-enquiry', { rail: o.rail, details: ben });
      st.verifiedName = r.account_name; st.step = 'review'; render();
    }) }, 'Review');
    return [h('div.card', kv('Route', o.rail_name), kv('They get', money(o.receive_amount, o.dest_currency))),
      h('h3', 'Recipient details'), h('label.field', h('span', 'Full name'), nameIn), fields, verifyBox,
      h('p.faint.small', 'Sandbox tip: an account number or IBAN ending in 0000 simulates a failed payout so you can see the automatic refund.'), btn];
  }
  if (st.step === 'review') {
    const o = st.option; const ben = st.ben;
    const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
      const pin = await askPin('Approve transfer', `${money(o.total_debit, o.source_currency)} to ${ben.name}`); if (!pin) return;
      try {
        const t = await api('POST', '/v1/transfers', { rail: o.rail, source_currency: o.source_currency, dest_currency: o.dest_currency, amount: o.send_amount, fx_quote_id: o.fx_quote_id, beneficiary: { ...ben, country: st.country }, pin }, { idem: st });
        S.send = null; S.bens = null; await loadAll(); go('transfer/' + t.id);
      } catch (e) {
        if (e.code === 'quote_expired') { st.step = 'amount'; render(); throw new Error('The rate lock expired. Compare again for a fresh rate.'); }
        if (e.code === 'blocked_by_risk') { S.send = null; toast(e.message, true); window.HFApp.openHelp(null, 'account_locked'); return; }
        throw e;
      }
    }) }, 'Send ' + money(o.total_debit, o.source_currency));
    return [h('div.card',
      h('div.row', h('div.avatar', initials(ben.name)), h('div.grow', h('strong', ben.name), h('div.faint.small', `${st.flag} ${st.countryName} · ${o.rail_name}`))),
      st.verifiedName ? h('div.small', { style: { marginTop: '10px' } }, h('span.badge.good', 'Account found'), ' ', h('span.muted', `Bank says: ${st.verifiedName}`)) : null,
      h('div.divider'),
      kv('You send', money(o.send_amount, o.source_currency)), kv('Fee', money(o.fee, o.source_currency)),
      o.source_currency !== o.dest_currency ? kv('Rate (locked)', rateText(o.source_currency, o.dest_currency, o.rate)) : null,
      h('div.divider'), kv('Total debit', money(o.total_debit, o.source_currency)), kv('They get', money(o.receive_amount, o.dest_currency), 'good'), kv('Arrives', eta(o.eta_seconds))),
      h('div.banner', { style: { marginTop: '12px' } }, icon('shield', 18), h('span', 'If the receiving bank rejects it, the full amount including the fee comes back to your wallet automatically.')), btn];
  }
}
const fmtRate = (r) => (r >= 100 ? r.toLocaleString('en-US', { maximumFractionDigits: 2 }) : r >= 1 ? r.toFixed(4) : r.toPrecision(4));
// Show rates the way people think about them: "1 GBP = ₦1,970", not "1 NGN = 0.0005 GBP".
const rateText = (src, dst, r) => (r < 0.5 ? `1 ${dst} = ${fmtRate(1 / r)} ${src}` : `1 ${src} = ${fmtRate(r)} ${dst}`);

// ---------- transfer tracking ----------
function transferScreen(trId) {
  const box = h('div', h('div.empty', h('span.spinner')));
  const paint = (t) => {
    const terminal = ['settled', 'reversed'].includes(t.status);
    const steps = [...t.timeline];
    const late = t.status === 'processing' && t.resolve_by;
    if (!terminal) steps.push({ status: 'pending', note: t.status === 'in_review' ? (t.hold ? 'A person decides by ' + decideTime(t.hold.decide_by) : 'Being checked') : late ? "Waiting for the receiving bank's answer" : `Arriving ${eta(t.eta_seconds).toLowerCase()}` });
    box.replaceChildren(
      h('div.card', { style: { textAlign: 'center' } }, h('div.muted.small', t.status === 'settled' ? 'Delivered' : t.status === 'reversed' ? 'Returned to you' : t.status === 'in_review' ? 'Held for a check' : late ? 'Waiting for the bank' : 'On its way'),
        h('div', { style: { fontSize: '30px', fontWeight: 650, margin: '4px 0' } }, money(t.receive_amount, t.dest_currency)),
        h('div.muted', `to ${t.beneficiary.name}`), h('div', { style: { marginTop: '8px' } }, statusBadge(t.status)),
        t.status_message && !(t.status === 'in_review' && t.hold?.status === 'open') ? h('p.small', { style: { margin: '10px 0 0' } }, t.status_message) : null),
      ...[t.status === 'in_review' ? holdCard(t.hold) : null].filter(Boolean),
      h('h3', 'Tracking'), h('div.card', h('div.timeline', steps.map(s => h('div.ev.' + s.status, h('strong', { style: { textTransform: 'capitalize' } }, s.status.replace('_', ' ')), h('div.muted.small', s.note), s.at ? h('div.faint.small', new Date(s.at).toLocaleString()) : null)))),
      h('h3', 'Details'), h('div.card', kv('Route', t.rail_name), kv('You sent', money(t.send_amount, t.source_currency)), kv('Fee', money(t.fee, t.source_currency)),
        t.source_currency !== t.dest_currency ? kv('Rate', rateText(t.source_currency, t.dest_currency, t.fx_rate)) : null, kv('Total debit', money(t.total_debit, t.source_currency)),
        t.session_id ? h('div.kv', h('span', 'Session ID'), h('button', { style: { background: 'none', border: 0, padding: 0, textAlign: 'right' }, onclick: () => copy(t.session_id, 'Session ID copied') }, h('span.row', { style: { gap: '6px' } }, t.session_id, icon('copy', 14)))) : null,
        t.tracking_ref ? kv('Tracking ref', t.tracking_ref) : null, kv('Reference', t.id), t.failure_reason ? kv('Reason', t.failure_reason, 'bad') : null),
      h('button.btn.ghost', { style: { marginBottom: '10px' }, onclick: () => window.HFApp.openHelp({ kind: 'transfer', id: t.id, label: `your ${money(t.receive_amount, t.dest_currency)} transfer to ${t.beneficiary.name}` }) }, icon('sparkle', 18), 'Get help with this transfer'),
      h('button.btn.ghost', { onclick: () => copy(`Howfar transfer ${t.id}\n${money(t.receive_amount, t.dest_currency)} to ${t.beneficiary.name}\nStatus: ${t.status}${t.session_id ? `\nSession ID: ${t.session_id}` : ''}\nRef: ${t.tracking_ref || t.id}`, 'Receipt copied') }, icon('copy', 18), 'Share receipt'));
    return terminal;
  };
  const load = async () => { try { const t = await api('GET', '/v1/transfers/' + trId); if (paint(t)) { clearTimers(); quiet(refreshLight()); } } catch (e) { box.replaceChildren(h('div.empty', e.message)); clearTimers(); } };
  load(); every(1500, load);
  return h('div.screen', topbar('Transfer', { back: 'activity' }), box);
}

// ---------- exchange ----------
function exchangeScreen() {
  const st = S.fx ||= { sell: S.cur, buy: S.cur === 'USD' ? 'NGN' : 'USD', amount: '' };
  const amt = h('input.amount-input', { inputmode: 'decimal', placeholder: '0.00', value: st.amount, 'aria-label': 'Amount to exchange', oninput: (e) => { st.amount = e.target.value; st.quote = null; schedule(); } });
  const out = h('div.amt', { style: { fontSize: '28px' } }, st.quote ? money(st.quote.buy_amount, st.buy) : '—');
  const info = h('div.faint.small', '');
  let tm;
  const schedule = () => { clearTimeout(tm); tm = setTimeout(getQuote, 350); };
  const getQuote = async () => {
    const a = toMinor(st.amount, st.sell);
    if (!a || st.sell === st.buy) { out.textContent = '—'; info.textContent = ''; return; }
    try {
      st.quote = await api('POST', '/v1/fx/quotes', { sell_currency: st.sell, buy_currency: st.buy, sell_amount: a });
      out.textContent = money(st.quote.buy_amount, st.buy);
      info.textContent = `${rateText(st.sell, st.buy, st.quote.rate)} · markup ${(st.quote.markup_bps / 100).toFixed(2)}% · no fee`;
    } catch (e) { info.textContent = e.message; }
  };
  const ccys = Object.keys(FLAG);
  const sel = (val, on) => h('select.input', { style: { width: 'auto', padding: '8px 10px', fontSize: '14px' }, onchange: (e) => { on(e.target.value); st.quote = null; render(); } }, ccys.map(c => h('option', { value: c, selected: c === val }, `${FLAG[c]} ${c}`)));
  const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
    if (!st.quote || new Date(st.quote.expires_at) < Date.now()) await getQuote();
    if (!st.quote) throw new Error('Enter an amount');
    const pin = await askPin('Confirm exchange', `${money(st.quote.sell_amount, st.sell)} → ${money(st.quote.buy_amount, st.buy)}`); if (!pin) return;
    await api('POST', '/v1/fx/convert', { quote_id: st.quote.id, pin });
    const q = st.quote; S.fx = null; await loadAll(); S.cur = q.buy_currency;
    success('Exchanged', money(q.buy_amount, q.buy_currency), [kv('You sold', money(q.sell_amount, q.sell_currency)), kv('Rate', rateText(q.sell_currency, q.buy_currency, q.rate)), kv('Fee', 'None')]);
  }) }, 'Exchange');
  if (st.amount) setTimeout(getQuote, 0);
  every(20_000, () => st.amount && getQuote());
  return h('div.screen', topbar('Exchange'),
    h('div.card', h('div.row.between', h('span.tiny.faint', 'You sell'), sel(st.sell, (c) => (st.sell = c))), h('div.row', h('span', { style: { fontSize: '30px', fontWeight: 600, color: 'var(--text-3)' } }, HF.SYM[st.sell]), amt), h('div.faint.small', `Balance ${money(wallet(st.sell)?.balance || 0, st.sell)}`)),
    h('div', { style: { display: 'grid', placeItems: 'center', margin: '-6px 0' } }, h('button.iconbtn', { 'aria-label': 'Swap', onclick: () => { [st.sell, st.buy] = [st.buy, st.sell]; st.quote = null; render(); } }, icon('swap'))),
    h('div.card', h('div.row.between', h('span.tiny.faint', 'You get'), sel(st.buy, (c) => (st.buy = c))), out, info),
    h('p.faint.small', 'Rates refresh live and lock for 60 seconds when quoted. What you see is what you get.'), btn);
}
function ratesScreen() {
  const box = h('div.list', h('div.empty', h('span.spinner')));
  const base = S.rateBase ||= 'NGN';
  const load = async () => {
    const r = await api('GET', '/v1/fx/rates?base=' + base, null, { auth: false });
    box.replaceChildren(...Object.entries(r.rates).map(([c, v]) => h('div.item', h('span', { style: { fontSize: '22px' } }, FLAG[c]), h('div.grow', h('strong', c), h('div.faint.small', `mid ${fmtRate(v.mid)}`)), h('div', { style: { textAlign: 'right' } }, h('div.amt', fmtRate(v.customer)), h('div.faint.small', `${(v.markup_bps / 100).toFixed(2)}% markup`)))));
  };
  load(); every(10_000, load);
  return h('div.screen', topbar('Live rates'), h('div.row', { style: { marginBottom: '12px', overflowX: 'auto' } }, ['NGN', 'USD', 'GBP', 'EUR'].map(c => h('button.chip' + (c === base ? '.on' : ''), { onclick: () => { S.rateBase = c; render(); } }, `1 ${c}`))), box,
    h('p.faint.small', 'Customer rate is what you get when you exchange or send. We show the mid-market rate next to it so you can see our markup.'));
}

// ---------- activity & notifications ----------
function activityScreen() {
  every(5000, async () => { if (await refreshLight()) render(); });
  return h('div.screen', topbar('Activity', { back: null }), currencyPicker(S.actCur, (c) => { S.actCur = S.actCur === c ? null : c; render(); }), activityList(S.actCur ? S.activity.filter(a => a.currency === S.actCur) : S.activity));
}
function notificationsScreen() {
  quiet(api('POST', '/v1/notifications/read').then(() => (S.notif.unread = 0)));
  return h('div.screen', topbar('Notifications'), S.notif.data.length ? h('div.list', S.notif.data.map(n => h('div.item', h('div.avatar', icon('bell', 18)), h('div.grow', h('strong', n.title), h('div.muted.small', n.body)), h('span.faint.small', ago(new Date(n.created_at).toISOString()))))) : h('div.list', h('div.empty', 'You are all caught up.')));
}

// ---------- cards ----------
function cardsScreen() {
  const box = h('div', h('div.empty', h('span.spinner')));
  api('GET', '/v1/cards').then(r => {
    if (!r.data.length) return box.replaceChildren(h('div.card', { style: { textAlign: 'center' } }, h('div.ic', { style: { margin: '0 auto 8px', width: '44px', height: '44px', borderRadius: '12px', display: 'grid', placeItems: 'center', background: 'var(--surface-3)' } }, icon('card')), h('h2', 'Virtual dollar card'), h('p.muted', 'Pay for Netflix, Spotify, AWS and shopping abroad. Spend from any wallet at our real rate, not a 3% card markup.'),
      h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', '/v1/cards', { currency: 'USD' }); await loadAll(); render(); toast('Card issued'); }) }, 'Get a free virtual card')));
    box.replaceChildren(...r.data.map(c => h('div', { style: { marginBottom: '18px' } },
      h('div.vcard' + (c.status === 'frozen' ? '.frozen' : ''), h('div.row.between', h('strong', 'Howfar'), h('span.small', c.currency + ' · virtual')), h('div.pan', `•••• •••• •••• ${c.last4}`), h('div.row.between', h('span.small', (S.user.name || '').toUpperCase()), h('span.small', 'EXP ' + c.exp), h('strong', { style: { fontStyle: 'italic' } }, 'VISA'))),
      h('div.row', { style: { marginTop: '10px' } },
        h('button.btn.ghost.small', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/cards/${c.id}/${c.status === 'frozen' ? 'unfreeze' : 'freeze'}`); render(); }) }, icon(c.status === 'frozen' ? 'lock' : 'snow', 16), c.status === 'frozen' ? 'Unfreeze' : 'Freeze'),
        h('button.btn.ghost.small', { onclick: (e) => withBusy(e.currentTarget, async () => { const r = await api('POST', `/v1/sandbox/cards/${c.id}/spend`, { amount: 1199, currency: 'USD', merchant: 'Netflix' }); await loadAll(); toast(`Netflix charged ${money(r.amount, r.currency)}`); render(); }) }, 'Test a $11.99 charge'),
        h('button.btn.ghost.small', { onclick: (e) => withBusy(e.currentTarget, async () => { const r = await api('POST', `/v1/sandbox/cards/${c.id}/spend`, { amount: 2500, currency: 'EUR', merchant: 'Zara.com' }); await loadAll(); toast(`€25 charged as ${money(r.debited, r.debit_currency)}`); render(); }) }, 'Test €25 abroad')),
      h('p.faint.small', `Spends from your ${c.currency} wallet: ${money(wallet(c.currency)?.balance || 0, c.currency)}. Frozen cards decline every charge.`))));
  }).catch(e => box.replaceChildren(h('div.empty', e.message)));
  return h('div.screen', topbar('Cards'), box);
}

// ---------- vaults ----------
function vaultsScreen() {
  const box = h('div', h('div.empty', h('span.spinner')));
  const load = () => api('GET', '/v1/vaults').then(r => box.replaceChildren(...(r.data.length ? r.data.map(v => h('div.card',
    h('div.row.between', h('strong', v.name), h('span.badge.good', `${(v.apy_bps / 100).toFixed(1)}% APY`)),
    h('div', { style: { fontSize: '24px', fontWeight: 650, margin: '6px 0' } }, money(v.balance, v.currency)),
    v.target ? [h('div.bar', h('i', { style: { width: Math.min(100, v.balance / v.target * 100) + '%' } })), h('div.faint.small', { style: { marginTop: '6px' } }, `${Math.round(v.balance / v.target * 100)}% of ${money(v.target, v.currency)}`)] : null,
    h('div.row', { style: { marginTop: '12px' } },
      h('button.btn.small', { onclick: () => vaultMove(v, 'deposit', load) }, 'Add'), h('button.btn.small.ghost', { onclick: () => vaultMove(v, 'withdraw', load) }, 'Withdraw')))) : [h('div.card.empty', 'Lock money away for rent, school fees or a trip. Earn interest daily.')])));
  load();
  const name = h('input.input', { placeholder: 'e.g. Rent 2027' }); const target = h('input.input', { inputmode: 'decimal', placeholder: 'Target (optional)' });
  return h('div.screen', topbar('Vaults'), box, h('h3', 'New vault'), h('div.card', h('label.field', h('span', 'Name'), name), h('label.field', h('span', `Target in ${S.cur}`), target),
    h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', '/v1/vaults', { name: name.value, currency: S.cur, target: toMinor(target.value, S.cur) || null }); name.value = ''; target.value = ''; load(); toast('Vault created'); }) }, 'Create vault')));
}
function vaultMove(v, kind, after) {
  const amt = h('input.input', { inputmode: 'decimal', placeholder: '0.00', autofocus: true });
  sheet((close) => [h('h2', kind === 'deposit' ? `Add to ${v.name}` : `Withdraw from ${v.name}`), h('label.field', { style: { marginTop: '12px' } }, h('span', `Amount (${v.currency})`), amt),
    h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => {
      const amount = toMinor(amt.value, v.currency); if (!amount) throw new Error('Enter an amount');
      let pin; if (kind === 'withdraw') { pin = await askPin('Withdraw from vault'); if (!pin) return; }
      await api('POST', `/v1/vaults/${v.id}/${kind}`, { amount, pin }); close(); await loadAll(); after(); toast('Done');
    }) }, 'Confirm')]);
}

// ---------- identity ----------
// Photos are shrunk to 1280px JPEG on the phone before upload: faster on mobile data, and nothing else leaves the phone.
function readImage(file, cb, max = 1280) {
  const r = new FileReader();
  r.onload = () => { const im = new Image(); im.onload = () => {
    const k = Math.min(1, max / Math.max(im.width, im.height)); const c = document.createElement('canvas');
    c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    cb(c.toDataURL('image/jpeg', 0.85)); }; im.onerror = () => toast('That file is not a photo', true); im.src = r.result; };
  r.readAsDataURL(file);
}
const KYC_REASONS = {
  liveness_failed: 'The selfie did not pass the live-person check. Take a new selfie in good light, facing the camera, not a photo of a photo or a screen.',
  no_face: 'We could not see a face in the selfie. Try again in good light.', multiple_faces: 'Only you should be in the selfie.',
  face_mismatch: 'The selfie does not match the photo on the document.', document_not_authentic: 'The document did not pass our authenticity checks.',
  document_expired: 'This document has expired. Use a valid one.', document_unreadable: 'We could not read the document. Retake it flat, in good light, without glare.',
  document_in_use: 'This document is already linked to another Howfar account.', selfie_mismatch: 'The selfie does not match the photo on your NIMC or BVN record.'
};
function photoButton(label, doneLabel, key, st, capture) {
  const inp = h('input', { type: 'file', accept: 'image/*', ...(capture ? { capture } : {}), style: { display: 'none' }, onchange: (e) => { const f = e.target.files[0]; if (f) readImage(f, (d) => { st[key] = d; toast(doneLabel); render(); }); } });
  return [inp, h('button.btn.ghost', { style: { marginTop: '8px' }, onclick: () => inp.click() }, icon('user', 18), st[key] ? doneLabel + ' · retake' : label)];
}
function verifyScreen() {
  const st = S.kyc ||= { type: 'nin', doc_type: 'PASSPORT' };
  const f = (k, ph, im) => h('input.input', { placeholder: ph, inputmode: im, value: st[k] || '', oninput: (e) => (st[k] = e.target.value) });
  const selfie = h('input', { type: 'checkbox', checked: st.selfie, onchange: (e) => (st.selfie = e.target.checked) });
  const outcome = async (r, title) => {
    await loadAll(); S.kyc = null;
    if (r.status === 'verified') success(title, 'Tier ' + r.tier, [kv('Daily limit', money(r.limits.daily_limit_ngn, 'NGN')), kv('International', r.limits.international ? 'Unlocked' : 'Locked'), kv('Foreign currencies', r.limits.multi_currency ? 'Unlocked' : 'Locked')]);
    else if (r.status === 'review') { toast('We need a quick manual check. Usually under an hour.'); go('home'); }
    else { toast(KYC_REASONS[r.reason] || 'We could not verify this. Contact support.', true); render(); }
  };
  const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
    const r = await api('POST', '/v1/identity/verify', { type: st.type, value: st.value, first_name: st.first, last_name: st.last, dob: st.dob, selfie: st.selfie, selfie_image: st.selfie_image });
    await outcome(r, 'Identity verified');
  }) }, 'Verify');
  const docBtn = h('button.btn', { onclick: () => withBusy(docBtn, async () => {
    if (!st.front || !st.doc_selfie) throw Object.assign(new Error('Add a photo of the document and a selfie'), { code: 'local' });
    const r = await api('POST', '/v1/identity/document', { document_type: st.doc_type, front_image: st.front, back_image: st.back, selfie_image: st.doc_selfie });
    await outcome(r, 'Document verified');
  }) }, 'Check document');
  const tiers = S.meta?.tiers || {};
  const DOCS = [['PASSPORT', 'Passport'], ['NIN_SLIP', 'NIN slip'], ['DRIVING_LICENSE', "Driver's licence"], ['VOTER_CARD', "Voter's card"]];
  return h('div.screen', topbar('Verify identity'),
    h('div.list', Object.entries(tiers).map(([n, t]) => h('div.item', h('div.avatar' + (S.user.tier >= n ? '.good' : ''), S.user.tier >= n ? icon('check', 18) : n), h('div.grow', h('strong', t.label), h('div.faint.small', `${money(t.daily, 'NGN', { compact: true })} daily · ${t.balance ? money(t.balance, 'NGN', { compact: true }) + ' balance cap' : 'no balance cap'}${t.international ? ' · global' : ''}`))))),
    S.user.tier >= 3 ? h('div.banner', { style: { marginTop: '14px' } }, icon('check', 18), 'You are fully verified.') : [
      h('h3', 'Verify with'), h('div.seg', ['nin', 'bvn'].map(t => h('button' + (st.type === t ? '.on' : ''), { onclick: () => { st.type = t; render(); } }, t.toUpperCase()))),
      h('label.field', h('span', st.type.toUpperCase() + ' (11 digits)'), f('value', st.type === 'nin' ? '12345678901' : '22123456781', 'numeric')),
      h('div.row', h('label.field.grow', h('span', 'First name'), f('first', 'Amina')), h('label.field.grow', h('span', 'Last name'), f('last', 'Olawale'))),
      h('label.field', h('span', 'Date of birth'), h('input.input', { type: 'date', value: st.dob || '', onchange: (e) => (st.dob = e.target.value) })),
      photoButton('Take a live selfie for Tier 3', 'Selfie added', 'selfie_image', st, 'user'),
      S.meta?.sandbox ? h('label.row.small', { style: { margin: '10px 0 6px' } }, selfie, 'Sandbox: pretend a selfie passed') : null,
      h('p.faint.small', 'Your selfie is checked for a live person, then matched to the photo on your NIMC or BVN record. We never store your NIN, BVN or selfie, only the result.'), btn,
      S.user.tier >= 2 && S.user.doc_status !== 'verified' ? [
        h('h3', { style: { marginTop: '22px' } }, 'Or verify with an ID document'),
        h('div.seg', DOCS.map(([k, l]) => h('button' + (st.doc_type === k ? '.on' : ''), { onclick: () => { st.doc_type = k; render(); } }, l))),
        photoButton('Photo of the front', 'Front added', 'front', st, 'environment'),
        photoButton('Photo of the back (if it has one)', 'Back added', 'back', st, 'environment'),
        photoButton('Live selfie', 'Selfie added', 'doc_selfie', st, 'user'),
        h('p.faint.small', 'We check the document is genuine and in date, that the selfie is a live person, and that the face matches the document photo. Images are not kept.'), docBtn] : null]);
}

// ---------- profile ----------
// Bills-only mode: no wallet, so no limits, PIN, Howtag or saved money settings to show.
function billsProfileScreen() {
  const row = (ic, title, sub, onclick) => h('button.item', { onclick }, h('div.avatar', icon(ic, 18)), h('div.grow', h('strong', title), sub ? h('div.faint.small', sub) : null), icon('chev', 18));
  return h('div.screen', topbar('Profile', { back: null }),
    h('div.card', h('strong', S.user.name || 'Howfar customer'), h('div.muted.small', S.user.phone || S.user.email)),
    h('h3', 'Help'), h('div.list', row('sparkle', 'Help and support', 'A person replies, with a promised time', () => window.HFApp.openHelp(null)), row('bell', 'Notifications', null, () => go('notifications'))),
    S.meta?.licence_line ? h('p.faint.small', { style: { margin: '10px 2px' } }, S.meta.licence_line) : null,
    h('h3', 'Account'), h('div.list',
      row('sparkle', 'Light / dark theme', null, () => { const r = document.documentElement; r.dataset.theme = r.dataset.theme === 'light' ? 'dark' : 'light'; try { localStorage.setItem('hf_theme', r.dataset.theme); } catch {} }),
      row('close', 'Close my account', 'Deletes your profile', () => sheet((close) => [h('h2', 'Close account permanently?'), h('p.muted.small', 'Your profile is deleted. Purchase records are kept as the law requires.'),
        h('button.btn.danger', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', '/v1/me/close', {}); close(); forget(); toast('Your account is closed'); render(); }) }, 'Close my account'), h('button.btn.ghost', { onclick: close }, 'Keep it')])),
      row('out', 'Sign out', null, signOut)));
}
function profileScreen() {
  if (billsOnly()) return billsProfileScreen();
  const u = S.user; const l = u.limits;
  const handle = h('input.input', { value: '@' + u.handle });
  return h('div.screen', topbar('Profile', { back: null }),
    h('div.card', h('div.row', h('div.avatar', { style: { width: '52px', height: '52px', fontSize: '18px' } }, initials(u.name)), h('div.grow', h('h2', u.name || 'Howfar user'), h('div.muted.small', `@${u.handle} · ${u.phone || u.email}`)))),
    h('h3', 'Limits today'), h('div.card', h('div.row.between', h('strong', u.tier_label), u.tier < 3 ? h('button.btn.small', { onclick: () => go('verify') }, 'Upgrade') : h('span.badge.good', 'Max tier')),
      h('div.bar', { style: { margin: '12px 0 6px' } }, h('i', { style: { width: Math.min(100, l.used_today_ngn / l.daily_limit_ngn * 100) + '%' } })),
      h('div.faint.small', `${money(l.used_today_ngn, 'NGN')} of ${money(l.daily_limit_ngn, 'NGN')} used · resets on a rolling 24h window`)),
    h('h3', 'Howtag'), h('div.card', h('div.row', handle, h('button.btn.small', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('PATCH', '/v1/me', { handle: handle.value }); await loadAll(); toast('Howtag updated'); render(); }) }, 'Save'))),
    h('h3', 'Money in and auto-pay'), h('div.list', h('button.item', { onclick: () => go('autopay') }, h('div.avatar', icon('bank', 18)), h('div.grow', h('strong', 'Account number, cards and direct debit'), h('div.faint.small', 'Fund by bank transfer, manage saved cards and auto-pay consent')), icon('chev', 18))),
    S.meta?.licence_line ? h('p.faint.small', { style: { margin: '10px 2px' } }, S.meta.licence_line) : null,
    h('h3', 'Payments'), h('div.list', h('button.item', { onclick: () => go('consents') }, h('div.avatar', icon('shield', 18)), h('div.grow', h('strong', 'Automatic payments'), h('div.faint.small', 'See and stop anything that can take money without your PIN')), icon('chev', 18))),
    h('h3', 'Help'), h('div.list', h('button.item', { onclick: () => window.HFApp.openHelp(null) }, h('div.avatar', icon('sparkle', 18)), h('div.grow', h('strong', 'Help and support'), h('div.faint.small', 'A person replies, with a promised time')), icon('chev', 18)),
      h('a.item', { href: 'https://x.com/howfarpay', target: '_blank', rel: 'noopener', style: { color: 'inherit', textDecoration: 'none' } }, h('div.avatar', 'X'), h('div.grow', h('strong', 'Follow Howfar on X'), h('div.faint.small', '@howfarpay · news and service updates')), icon('chev', 18)),
      h('a.item', { href: 'https://instagram.com/howfarpay', target: '_blank', rel: 'noopener', style: { color: 'inherit', textDecoration: 'none' } }, h('div.avatar', 'IG'), h('div.grow', h('strong', 'Follow Howfar on Instagram'), h('div.faint.small', '@howfarpay')), icon('chev', 18))),
    h('h3', 'Security'), h('div.list',
      h('button.item', { onclick: async () => { const cur = await askPin('Current PIN'); if (!cur) return; const p1 = await askPin('New PIN'); if (!p1) return; try { await api('POST', '/v1/me/pin', { pin: p1, current_pin: cur }); toast('PIN changed'); } catch (e) { toast(e.message, true); } } }, h('div.avatar', icon('key', 18)), h('div.grow', h('strong', 'Change PIN'), h('div.faint.small', 'Locks for 15 minutes after 5 wrong tries')), icon('chev', 18)),
      h('button.item', { onclick: () => { const r = document.documentElement; r.dataset.theme = r.dataset.theme === 'light' ? 'dark' : 'light'; try { localStorage.setItem('hf_theme', r.dataset.theme); } catch {} } }, h('div.avatar', icon('sparkle', 18)), h('div.grow', h('strong', 'Light / dark theme')), icon('chev', 18)),
      h('button.item', { onclick: async () => {
        const pin = await askPin('Close account permanently?', 'Your profile is deleted. Transaction records are kept as the law requires.'); if (!pin) return;
        try { await api('POST', '/v1/me/close', { pin }); forget(); toast('Your account is closed'); render(); }
        catch (e) { toast(e.message, true); }
      } }, h('div.avatar', icon('close', 18)), h('div.grow', h('strong', 'Close my account'), h('div.faint.small', 'Deletes your profile. Balances must be zero first.')), icon('chev', 18)),
      h('button.item', { onclick: signOut }, h('div.avatar', icon('out', 18)), h('div.grow', h('strong', 'Sign out'), h('div.faint.small', 'Your money stays safe on the server')), icon('chev', 18))));
}

// ---------- business (merchant gateway dashboard) ----------
function businessScreen() {
  const box = h('div', h('div.empty', h('span.spinner')));
  const load = async () => {
    let b;
    try { b = await api('GET', '/v1/business'); }
    catch (e) { if (e.code === 'not_merchant') return box.replaceChildren(bizSetup()); throw e; }
    const [pays, links, stl, evs] = await Promise.all([api('GET', '/v1/business/payments'), api('GET', '/v1/business/links'), api('GET', '/v1/business/settlements'), api('GET', '/v1/business/events')]);
    S.biz = { ...b, pays: pays.data, links: links.data, stl: stl.data, evs: evs.data };
    box.replaceChildren(bizDashboard(load));
  };
  load().catch(e => box.replaceChildren(h('div.empty', e.message)));
  return h('div.screen', topbar('Business'), box);
}
function bizSetup() {
  const name = h('input.input', { placeholder: 'Business name' });
  const ccy = h('select.input', Object.keys(FLAG).map(c => h('option', { value: c }, `${FLAG[c]} ${c}`)));
  return h('div', h('div.card', h('h2', 'Accept payments anywhere'), h('p.muted', 'Wallet, card and bank payments from customers in any currency. Payment links, QR, a hosted checkout and a developer API with webhooks.'),
    kv('Howfar wallet payments', '1.0%'), kv('Local cards (NGN)', '1.4% + ₦100, capped ₦2,000'), kv('International cards', '2.9% + $0.30'), kv('Settlement', 'Same day, auto-converted if you want')),
    h('h3', 'Set up'), h('div.card', h('label.field', h('span', 'Business name'), name), h('label.field', h('span', 'Settle my money in'), ccy),
      h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const r = await api('POST', '/v1/business', { name: name.value, settlement_currency: ccy.value, auto_convert: true }); await loadAll(); showSecret(r.secret_key, r.webhook_secret); go('business'); }) }, 'Create business account')));
}
function showSecret(sk, whsec) {
  sheet((close) => [h('h2', 'Your secret API key'), h('p.muted.small', 'Shown once. Store it in your server’s secret manager. Never put it in an app or website.'),
    h('div.card.mono', sk), h('button.btn.ghost', { onclick: () => copy(sk, 'Secret key copied') }, icon('copy', 18), 'Copy key'),
    whsec ? [h('h3', 'Webhook signing secret'), h('div.card.mono', whsec)] : null, h('button.btn', { onclick: close }, 'I saved it')]);
}
function bizDashboard(reload) {
  const b = S.biz; const m = b.merchant;
  const bal = b.balances.filter(x => x.pending || x.available || x.currency === m.settlement_currency); if (!bal.length) bal.push({ currency: m.settlement_currency, pending: 0, available: 0 });
  const linkTitle = h('input.input', { placeholder: 'What are you selling?' }); const linkAmt = h('input.input', { inputmode: 'decimal', placeholder: 'Price' });
  const linkCcy = h('select.input', Object.keys(FLAG).map(c => h('option', { value: c, selected: c === m.settlement_currency }, c)));
  const hook = h('input.input', { value: m.webhook_url || '', placeholder: 'https://your-server.com/howfar/webhooks' });
  return h('div',
    h('div.hero', h('div.row.between', h('strong', m.name), h('span.chip', { style: { color: '#e8e5ff', borderColor: 'rgba(255,255,255,.3)' } }, m.mode.toUpperCase() + ' MODE')),
      bal.map(x => h('div', { style: { marginTop: '10px' } }, h('div.small', { style: { opacity: .75 } }, `${FLAG[x.currency]} ${x.currency} available`), h('div.big', { style: { fontSize: '26px' } }, money(x.available, x.currency)), h('div.small', { style: { opacity: .7 } }, `${money(x.pending, x.currency)} settling`)))),
    h('div.row', { style: { marginTop: '10px' } },
      h('button.btn.small', { onclick: (e) => withBusy(e.currentTarget, async () => { const r = await api('POST', '/v1/business/settlements:run'); toast(r.data.length ? `Settled ${r.data.length} batch${r.data.length > 1 ? 'es' : ''}` : 'Nothing to settle yet'); reload(); }) }, 'Settle now'),
      h('button.btn.small.ghost', { onclick: () => bizWithdraw(bal, reload) }, 'Move to wallet'),
      h('button.btn.small.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { const pi = await api('POST', '/v1/business/payments', { amount: 15_000_00, currency: m.settlement_currency === 'NGN' ? 'NGN' : m.settlement_currency, description: 'Test order' }); window.open(pi.checkout_url.replace(/^https?:\/\/[^/]+/, ''), '_blank'); }) }, 'Test checkout')),
    h('div.tiles', { style: { marginTop: '14px' } },
      h('div.tile', h('div.faint.small', 'Payments (30d)'), h('strong', { style: { fontSize: '22px' } }, String(b.stats.payments_30d))),
      h('div.tile', h('div.faint.small', 'Success rate'), h('strong', { style: { fontSize: '22px' } }, b.stats.success_rate == null ? '—' : b.stats.success_rate + '%'))),
    h('h3', 'Payment links'),
    h('div.list', b.links.map(l => h('div.item', h('div.avatar', icon('link', 18)), h('div.grow', h('strong', l.title), h('div.faint.small', `${money(l.amount, l.currency)} · ${l.payments} paid · ${money(l.collected, l.currency)}`)),
      h('button.btn.small.ghost', { onclick: () => copy(l.url, 'Link copied') }, 'Copy'), h('button.btn.small.ghost', { onclick: () => window.open('/pay.html#' + l.id, '_blank') }, 'Open'))), b.links.length ? null : h('div.empty', 'No links yet')),
    h('div.card', { style: { marginTop: '10px' } }, h('label.field', h('span', 'New link'), linkTitle), h('div.row', h('div.grow', linkAmt), h('div', { style: { width: '110px' } }, linkCcy)),
      h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', '/v1/business/links', { title: linkTitle.value, amount: toMinor(linkAmt.value, linkCcy.value), currency: linkCcy.value }); toast('Link created'); reload(); }) }, 'Create payment link')),
    h('h3', 'Payments'),
    h('div.list', b.pays.length ? b.pays.slice(0, 15).map(p => h('button.item', { onclick: () => bizPayment(p, reload) }, h('div.avatar', icon(p.payment_method === 'card' ? 'card' : 'bolt', 18)),
      h('div.grow', h('strong', p.description || p.id), h('div.faint.small', `${ago(p.created_at)} · ${p.payment_method || 'awaiting payment'}${p.card ? ' ••' + p.card.last4 : ''}${p.payer_currency && p.payer_currency !== p.currency ? ' · paid in ' + p.payer_currency : ''}`)),
      h('div', { style: { textAlign: 'right' } }, h('div.amt', money(p.amount, p.currency)), statusBadge(p.amount_refunded ? 'refunded ' + money(p.amount_refunded, p.currency) : p.status)))) : h('div.empty', 'No payments yet')),
    h('h3', 'Settlements'),
    h('div.list', b.stl.length ? b.stl.slice(0, 8).map(s => h('div.item', h('div.avatar', icon('down', 18)), h('div.grow', h('strong', `${money(s.net, s.currency)} from ${s.count} payment${s.count > 1 ? 's' : ''}`), h('div.faint.small', `${ago(s.created_at)} · fees ${money(s.fees, s.currency)}${s.payout_currency !== s.currency ? ` · ${rateText(s.currency, s.payout_currency, s.fx_rate)}` : ''}`)), h('div.amt.good', money(s.payout_amount, s.payout_currency)))) : h('div.empty', 'Settlements appear here')),
    h('h3', 'Developers'),
    h('div.card', kv('Mode', m.mode), m.keys.map(k => kv(k.kind === 'secret' ? 'Secret key' : 'Publishable key', k.prefix)),
      h('button.btn.ghost', { onclick: async () => { const r = await api('POST', '/v1/business/keys:rotate'); showSecret(r.secret_key); reload(); } }, icon('key', 18), 'Rotate keys'),
      h('label.field', { style: { marginTop: '14px' } }, h('span', 'Webhook endpoint'), hook),
      h('button.btn.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('PATCH', '/v1/business', { webhook_url: hook.value || null }); toast('Webhook saved'); reload(); }) }, 'Save endpoint'),
      h('p.faint.small', 'Events are signed with HMAC-SHA256 in the Howfar-Signature header and retried with backoff for 24 hours. See docs/API.md.')),
    h('div.list', { style: { marginTop: '10px' } }, b.evs.slice(0, 10).map(ev => h('div.item', h('div.grow', h('div.mono', ev.type), h('div.faint.small', `${ago(ev.created_at)} · ${ev.attempts} attempt${ev.attempts === 1 ? '' : 's'}${ev.last_error ? ' · ' + ev.last_error : ''}`)), statusBadge(ev.status === 'delivered' ? 'succeeded' : ev.status), ev.status !== 'delivered' && m.webhook_url ? h('button.btn.small.ghost', { onclick: async () => { await api('POST', `/v1/business/events/${ev.id}/resend`); toast('Queued'); } }, 'Retry') : null))));
}
function bizPayment(p, reload) {
  const amt = h('input.input', { inputmode: 'decimal', placeholder: 'Full amount' });
  sheet((close) => [h('h2', money(p.amount, p.currency)), h('div', { style: { margin: '6px 0 12px' } }, statusBadge(p.status)),
    h('div.card', kv('Description', p.description || '—'), kv('Method', p.payment_method || '—'), p.card ? kv('Card', `${p.card.brand} ••${p.card.last4}`) : null, p.payer_currency ? kv('Customer paid', money(p.payer_amount, p.payer_currency)) : null,
      kv('Fee', money(p.fee || 0, p.currency)), p.net != null ? kv('Net', money(p.net, p.currency)) : null, kv('Refunded', money(p.amount_refunded, p.currency)), kv('ID', p.id)),
    p.status === 'succeeded' && p.amount_refunded < p.amount_captured ? [h('label.field', { style: { marginTop: '12px' } }, h('span', 'Refund amount'), amt),
      h('button.btn.danger', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/business/payments/${p.id}/refund`, { amount: amt.value ? toMinor(amt.value, p.currency) : undefined }, { idem: true }); close(); toast('Refunded'); reload(); }) }, 'Refund')] : null,
    p.status === 'requires_capture' ? [h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/business/payments/${p.id}/capture`, {}); close(); toast('Captured'); reload(); }) }, 'Capture'), h('button.btn.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/business/payments/${p.id}/cancel`); close(); reload(); }) }, 'Cancel and release')] : null,
    p.status === 'requires_payment_method' ? h('button.btn.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/business/payments/${p.id}/cancel`); close(); reload(); }) }, 'Cancel') : null]);
}
function bizWithdraw(bal, reload) {
  let ccy = bal.find(b => b.available > 0)?.currency || bal[0].currency;
  const amt = h('input.input', { inputmode: 'decimal', placeholder: '0.00' });
  sheet((close) => [h('h2', 'Move to my wallet'), h('p.muted.small', 'Instant and free. From your wallet you can send anywhere.'),
    h('select.input', { style: { margin: '12px 0' }, onchange: (e) => (ccy = e.target.value) }, bal.map(b => h('option', { value: b.currency }, `${b.currency} · ${money(b.available, b.currency)} available`))), amt,
    h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin('Move funds'); if (!pin) return; await api('POST', '/v1/business/withdraw', { currency: ccy, amount: toMinor(amt.value, ccy), pin }, { idem: true }); close(); await loadAll(); toast('Moved to wallet'); reload(); }) }, 'Move')]);
}

// ---------- shell ----------
const TABS = [['home', 'home', 'Home'], ['send', 'send', 'Send'], ['activity', 'list', 'Activity'], ['business', 'store', 'Business'], ['profile', 'user', 'Me']];
function render() {
  clearTimers();
  document.querySelectorAll('.scrim').forEach(s => s.remove());
  if (!token.get() || S.auth.step === 'pin') { app.replaceChildren(authScreen()); return; }
  if (!S.user) { app.replaceChildren(waitingScreen()); return; }
  const r = route();
  const screens = { ...window.HFApp.screens, home: homeScreen, add: addScreen, receive: receiveScreen, send: sendScreen, exchange: exchangeScreen, activity: activityScreen, transfer: () => transferScreen(r.arg), cards: cardsScreen, vaults: vaultsScreen, verify: verifyScreen, consents: consentsScreen, profile: profileScreen, business: businessScreen, notifications: notificationsScreen, qr: qrScreen, rates: ratesScreen };
  if (billsOnly()) {
    // Only these screens exist in this mode; any other address opens the bills screen.
    const only = { home: screens.bills, bills: screens.bills, orders: screens.orders, order: () => screens.order(r.arg), help: screens.help, case: screens.case, profile: profileScreen, notifications: notificationsScreen };
    const tabs = [['home', 'bolt', 'Buy'], ['orders', 'list', 'Orders'], ['help', 'sparkle', 'Help'], ['profile', 'user', 'Me']];
    app.replaceChildren((only[r.name] || screens.bills)(), h('nav.tabbar', { style: { gridTemplateColumns: 'repeat(4, 1fr)' } }, tabs.map(([k, ic, label]) => h('button' + (r.name === k ? '.on' : ''), { onclick: () => { if (k === 'help') return window.HFApp.openHelp(null); go(k); }, 'aria-label': label }, icon(ic, 22), label))));
    window.scrollTo(0, 0); return;
  }
  const screen = (screens[r.name] || homeScreen)();
  if (r.name === 'home') every(6000, async () => { if (await refreshLight() && route().name === 'home' && !document.querySelector('.scrim')) render(); });
  app.replaceChildren(screen, h('nav.tabbar', TABS.map(([k, ic, label]) => h('button' + (r.name === k ? '.on' : ''), { onclick: () => { if (k === 'send') S.send = null; go(k); }, 'aria-label': label }, icon(ic, 22), label))));
  window.scrollTo(0, 0);
}
window.HFApp = { retryBox, toast, go, render, sheet, kv, askPin, withBusy, success, topbar, statusBadge, every, loadAll, state: S, screens: { rates: () => ratesScreen() } };
window.addEventListener('hashchange', render);
window.addEventListener('hf:signedout', () => { forget(); S.auth = { step: 'id', mode: 'phone', identifier: '' }; render(); toast('Please sign in again.', true); });

// ---------- start-up ----------
// A failed load always says so and offers the next step.
function retryBox(e, again) { return h('div.empty', h('p', { style: { margin: '0 0 12px' } }, e.message), h('button.btn.ghost', { onclick: again }, 'Try again')); }
// Signed in, but the account has not loaded: never show this customer the sign-in screen.
function waitingScreen() {
  const brand = h('div.row', { style: { marginBottom: '34px' } }, h('img.logo', { src: 'icon.svg', alt: '' }), h('strong', { style: { fontSize: '19px' } }, 'Howfar'));
  if (!S.loadError) return h('div.screen', brand, h('div.empty', h('span.spinner')));
  return h('div.screen', brand, h('h2', 'No connection right now'), h('p.muted', 'You are still signed in. ' + S.loadError),
    h('button.btn', { onclick: () => start() }, 'Try again'), h('p.faint.small', 'We also try again by ourselves when your signal comes back.'));
}
const needsPin = () => !S.user.has_pin && !billsOnly() && !!(S.auth.step = 'pin');
let starting = null;
const start = () => starting ||= (async () => {
  const feats = () => JSON.stringify(S.meta?.features), had = S.meta && feats(), who = S.user?.phone, signedIn = !!token.get(), wasDown = !!S.metaFailed;
  if (!S.user && S.loadError) { S.loadError = null; render(); }
  const meta = loadMeta();
  const load = async () => { try { if (!S.meta) await meta; await loadAll(); needsPin(); S.loadError = null; } catch (e) { S.loadError = e.message; } };
  if (signedIn) await load();
  S.metaFailed = !await meta && !S.meta;
  const switched = had && had !== feats();
  if (switched && token.get()) await load();             // wallet switched on or off since the last visit
  // Repaint only when something on screen depends on it, and never under someone's fingers.
  if (signedIn ? !S.user || switched || S.user.phone !== who : !token.get() && S.auth.step === 'id' && !typing() && (switched || !had || wasDown !== S.metaFailed)) render();
})().finally(() => { starting = null; });
const typing = () => document.activeElement?.matches?.('input, textarea');
// While Howfar cannot be reached, say so on every screen and keep trying, so nobody has to guess or restart the app.
let netbar = null;
window.addEventListener('hf:net', (e) => {
  if (e.detail === !netbar) return;
  if (e.detail) { netbar.remove(); netbar = null; document.documentElement.classList.remove('no-net'); if (S.loadError || S.metaFailed) start(); return; }
  document.body.append(netbar = h('div.netbar', { role: 'status' }, 'No connection. Trying again…')); document.documentElement.classList.add('no-net');
  const ping = () => netbar && setTimeout(async () => { if (!document.hidden) await quiet(api('GET', '/v1/health', null, { auth: false })); ping(); }, 5000); ping();
});

function boot() {
  try { const t = localStorage.getItem('hf_theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
  if ('serviceWorker' in navigator && !window.Capacitor) {
    // A new version takes over on the next open, or at once if nobody has touched this one yet.
    let touched = false; const had = !!navigator.serviceWorker.controller;
    for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => (touched = true), { once: true, capture: true });
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !touched) location.reload(); });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  S.meta = store.get('meta');
  if (token.get() && billsOnly()) S.user = store.get('me');
  render(); start();
}
// Signed in, the first screen may live in one of the files loaded after this one. The sign-in screen does not, so it need not wait.
if (token.get() && document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

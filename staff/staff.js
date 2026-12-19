'use strict';
/* Howfar Support staff screen: answer help requests before their reply-by time. Talks only to /v1/ops/support*.
   The ops token is kept in this browser tab only (sessionStorage) and is never put in a URL. */
(() => {
  const root = document.getElementById('staff');
  const el = (tag, attrs = {}, ...kids) => {
    const [name, ...cls] = tag.split('.');
    const n = document.createElement(name);
    if (cls.length) n.className = cls.join(' ');
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'style') Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : String(c));
    return n;
  };
  const S = { token: sessionStorage.getItem('hf_ops') || '', agent: localStorage.getItem('hf_agent') || '', status: 'open', sel: null, queue: [], stats: null };
  const naira = k => '₦' + (k / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const left = iso => { const m = Math.round((Date.parse(iso) - Date.now()) / 60000); return m < 0 ? `${-m} min late` : m < 60 ? `${m} min left` : `${Math.floor(m / 60)} h ${m % 60} min left`; };
  async function api(method, path, body) {
    const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-ops-token': S.token }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { const was = !!sessionStorage.getItem('hf_ops'); S.token = ''; sessionStorage.removeItem('hf_ops'); if (was) paint(); throw new Error('Token rejected'); }
    if (!r.ok) throw new Error(j.error?.message || 'Request failed');
    return j;
  }

  function signIn() {
    const tok = el('input.input', { type: 'password', placeholder: 'Ops token', autocomplete: 'off' });
    const name = el('input.input', { placeholder: 'Your first name (shown to customers)', value: S.agent });
    const err = el('p.small.bad');
    root.replaceChildren(el('div.card', { style: { maxWidth: '420px', margin: '60px auto' } },
      el('h2', {}, 'Howfar Support'), el('p.small.muted', {}, 'Staff only. Never ask a customer for their PIN, OTP or card number.'),
      el('label.field', {}, el('span', {}, 'Your name'), name), el('label.field', {}, el('span', {}, 'Ops token'), tok), err,
      el('button.btn', { onclick: async () => {
        if (!name.value.trim()) { err.textContent = 'Enter your name: customers see who replied.'; return; }
        S.token = tok.value.trim(); S.agent = name.value.trim();
        try { await load(); sessionStorage.setItem('hf_ops', S.token); localStorage.setItem('hf_agent', S.agent); paint(); }
        catch (e) { err.textContent = e.message; }
      } }, 'Open the queue')));
  }

  async function load() {
    const r = await api('GET', '/v1/ops/support?status=' + S.status);
    S.queue = r.data; S.stats = r.stats;
  }
  async function openCase(id) { S.sel = await api('GET', '/v1/ops/support/' + id); paint(); }

  function caseView(c) {
    const reply = el('textarea.input', { placeholder: `Reply as ${S.agent}, Howfar Support`, maxlength: 2000 });
    const resolve = el('input', { type: 'checkbox' });
    const err = el('p.small.bad');
    const t = c.transaction;
    return el('div', {},
      el('div.card', {},
        el('div.row.between', {}, el('h2', { style: { margin: 0 } }, c.number), el('span.badge' + (c.overdue ? '.bad' : c.status === 'open' ? '.warn' : '.good'), {}, c.overdue ? 'overdue' : c.status.replace(/_/g, ' '))),
        el('p.small', {}, `${c.topic_label} · ${c.user?.name || 'Customer'} (${c.user?.phone || 'no phone'}, tier ${c.user?.tier ?? '?'})`),
        c.status === 'open' ? el('p.small' + (c.overdue ? '.bad' : ''), {}, `Reply by ${new Date(c.reply_by).toLocaleString()} · ${left(c.reply_by)}`) : null),
      t ? el('div.card', {}, el('strong', {}, 'Transaction'),
        el('p.small', {}, t.type === 'transfer' ? `${naira(t.total_debit)} to ${t.beneficiary?.name} · ${t.status}` : t.type === 'bill' ? `${t.item} for ${t.customer} · ${naira(t.amount + t.fee)} · ${t.status}` : `${t.method} top-up ${naira(t.amount)} · ${t.status}`),
        t.status_message ? el('p.small.muted', {}, t.status_message) : null,
        el('p.small.faint', {}, [t.id, t.session_id && `session ${t.session_id}`, t.tracking_ref && `ref ${t.tracking_ref}`, t.provider_ref && `provider ${t.provider_ref}`, t.token && `token ${t.token}`].filter(Boolean).join(' · '))) : null,
      el('div.card', {}, c.messages.map(m => el('div.msg.' + m.author, {}, el('div.small', { style: { fontWeight: 600 } }, m.author === 'user' ? (c.user?.name || 'Customer') : m.author === 'agent' ? `${m.name} (staff)` : 'Automatic'), m.body, el('div.faint.small', {}, new Date(m.at).toLocaleString())))),
      c.status === 'resolved' ? el('p.small.muted', {}, 'Resolved.') : el('div.card', {}, reply,
        el('label.row', { style: { gap: '8px', margin: '10px 0' } }, resolve, el('span.small', {}, 'This fully answers it: mark resolved')), err,
        el('button.btn', { onclick: async (e) => {
          if (!reply.value.trim()) { err.textContent = 'Write a reply first.'; return; }
          e.currentTarget.disabled = true;
          try { await api('POST', `/v1/ops/support/${c.id}/reply`, { body: reply.value, agent: S.agent, resolve: resolve.checked }); await load(); await openCase(c.id); }
          catch (x) { err.textContent = x.message; e.currentTarget.disabled = false; }
        } }, 'Send reply')));
  }

  function paint() {
    if (!S.token) return signIn();
    const st = S.stats || {};
    root.replaceChildren(
      el('div.row.between', {}, el('h2', {}, 'Help requests'), el('div.row', { style: { gap: '8px' } },
        el('span.small.muted', {}, `Signed in as ${S.agent}`),
        el('button.btn.ghost.small', { onclick: () => { sessionStorage.removeItem('hf_ops'); S.token = ''; S.sel = null; paint(); } }, 'Sign out'))),
      el('div.stats', {}, el('div', {}, `Open: ${st.open ?? 0}`), el('div' + (st.overdue ? '.bad' : ''), {}, `Overdue: ${st.overdue ?? 0}`), el('div', {}, `Answered on time: ${st.answered_on_time ?? 0} of ${st.total ?? 0}`)),
      el('div.cols', {},
        el('div', {},
          el('div.row', { style: { gap: '8px', marginBottom: '10px' } },
            el('button.btn.small' + (S.status === 'open' ? '' : '.ghost'), { onclick: async () => { S.status = 'open'; await load(); paint(); } }, 'Waiting for us'),
            el('button.btn.small' + (S.status === 'all' ? '' : '.ghost'), { onclick: async () => { S.status = 'all'; await load(); paint(); } }, 'All')),
          S.queue.length ? S.queue.map(c => el('button.qitem' + (S.sel?.id === c.id ? '.on' : '') + (c.overdue ? '.late' : ''), { onclick: () => openCase(c.id) },
            el('strong', {}, `${c.number} · ${c.topic_label}`),
            el('div.small' + (c.overdue ? '.bad' : '.muted'), {}, c.status === 'open' ? left(c.reply_by) : c.status.replace(/_/g, ' ')))) : el('p.muted', {}, 'Nothing waiting. Nice.')),
        S.sel ? caseView(S.sel) : el('div.card', {}, el('p.muted', {}, 'Pick a request. The most urgent is at the top.'))));
  }

  paint();
  if (S.token) load().then(paint).catch(() => {});
  setInterval(() => { if (S.token && document.activeElement?.tagName !== 'TEXTAREA') load().then(paint).catch(() => {}); }, 30000);
})();

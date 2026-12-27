'use strict';
/* Help and support (complaints.md #1): every request gets a case number, an owner and a reply-by time. */
(() => {
  const { api, h, icon, ago } = HF;
  const { retryBox, toast, go, render, withBusy, topbar, statusBadge, every } = window.HFApp;
  const badge = c => c.status === 'open' ? (c.overdue ? 'overdue' : 'open') : c.status === 'waiting_on_customer' ? 'replied' : c.status;
  const arg = () => (location.hash || '').slice(2).split('/')[1];

  // Opened from a transaction: #/help?ref=transfer:tr_123 is awkward on hash routes, so the caller sets this first.
  window.HFApp.openHelp = (ref, topic) => { window.HFApp.helpRef = ref || null; window.HFApp.helpTopic = topic || null; go('help'); };

  function helpScreen() {
    const ref = window.HFApp.helpRef;
    const box = h('div', h('div.empty', h('span.spinner')));
    const load = () => Promise.all([api('GET', '/v1/support/topics'), api('GET', '/v1/support/cases')]).then(([t, c]) => {
      const want = window.HFApp.helpTopic || (ref ? 'money_missing' : null);
      const topic = h('select.input', t.data.map(x => h('option', { value: x.id, selected: x.id === want }, x.label)));
      const msg = h('textarea.input', { rows: 4, maxlength: 2000, placeholder: 'What happened? No PIN, OTP or card numbers, please.' });
      box.replaceChildren(
        h('div.card',
          h('p.small', { style: { margin: '0 0 12px' } }, 'A person from Howfar Support replies here. Money problems: within 2 hours. Anything else: within 8 hours. You get a request number straight away.'),
          ref ? h('p.small.faint', { style: { margin: '0 0 12px' } }, `About ${ref.label}. We attach it for you, no screenshots needed.`) : null,
          h('label.field', h('span', 'What is it about?'), topic),
          h('label.field', h('span', 'Tell us'), msg),
          h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => {
            const body = { topic: topic.value, message: msg.value };
            if (ref) Object.assign(body, { ref_kind: ref.kind, ref_id: ref.id });
            const r = await api('POST', '/v1/support/cases', body);
            window.HFApp.helpRef = null; window.HFApp.helpTopic = null;
            toast(`Request ${r.number} sent`); go('case/' + r.id);
          }) }, 'Send to Howfar Support')),
        c.data.length ? h('h3', 'Your requests') : null,
        c.data.length ? h('div.list', c.data.map(x => h('button.item', { onclick: () => go('case/' + x.id) },
          h('div.avatar', icon('list', 18)),
          h('div.grow', h('strong', `${x.number} · ${x.topic_label}`), h('div.faint.small', x.promise)),
          statusBadge(badge(x))))) : null);
    }).catch(e => box.replaceChildren(retryBox(e, load)));
    load();
    return h('div.screen', topbar('Help', { back: 'profile' }), box);
  }

  function caseScreen() {
    const cid = arg();
    const box = h('div', h('div.empty', h('span.spinner')));
    const input = h('textarea.input', { rows: 3, maxlength: 2000, placeholder: 'Write a reply' });
    let shown = false;
    const paint = (c) => (shown = true) && box.replaceChildren(
      h('div.card', h('div.row.between', h('strong', c.number), statusBadge(badge(c))),
        h('div.muted.small', c.topic_label), h('p.small', { style: { margin: '8px 0 0' } }, c.promise),
        c.ref?.kind === 'transfer' ? h('button.btn.ghost.small', { style: { marginTop: '10px' }, onclick: () => go('transfer/' + c.ref.id) }, 'View the transfer') : null),
      h('div.list', c.messages.map(m => h('div.item', { style: { alignItems: 'flex-start' } },
        h('div.avatar', icon(m.author === 'user' ? 'user' : m.author === 'agent' ? 'sparkle' : 'bolt', 16)),
        h('div.grow', h('strong.small', m.author === 'system' ? 'Howfar (automatic)' : m.author === 'agent' ? `${m.name}, Howfar Support` : 'You'),
          h('div', { style: { whiteSpace: 'pre-wrap', margin: '2px 0' } }, m.body), h('div.faint.small', ago(m.at)))))),
      c.status === 'resolved' ? h('p.faint.small', 'This request is closed. Start a new one from Help if you still need us.')
        : h('div.card', input, h('button.btn', { style: { marginTop: '10px' }, onclick: (e) => withBusy(e.currentTarget, async () => {
          if (!input.value.trim()) return; paint(await api('POST', `/v1/support/cases/${cid}/messages`, { message: input.value })); input.value = '';
        }) }, 'Send')));
    const load = () => api('GET', '/v1/support/cases/' + cid).then(c => { if (document.activeElement !== input) paint(c); }).catch(e => { if (!shown) box.replaceChildren(retryBox(e, load)); });      // never replace a conversation, or a half-written reply, with an error
    load(); every(15000, load);
    return h('div.screen', topbar('Request', { back: 'help' }), box);
  }

  Object.assign(window.HFApp.screens, { help: helpScreen, case: caseScreen });
})();

'use strict';
/* Screens for bills, loans, Ajo circles and the agent network. Loaded after app.js and registered into SCREENS. */
(() => {
  const { api, h, icon, money, toMinor, ago, store } = HF;
  const { retryBox, toast, go, render, sheet, kv, askPin, withBusy, success, topbar, statusBadge, every, loadAll, state: S } = window.HFApp;

  // ---------------- Bills ----------------
  const CATS = [['airtime', 'Airtime', 'bolt'], ['data', 'Data', 'globe'], ['electricity', 'Electricity', 'sparkle'], ['tv', 'Cable TV', 'card']];
  const item_code_of = b => b.item_code || (b.category === 'electricity' && /prepaid/i.test(b.item) ? 'PREPAID' : '');
  // Product lists are shown at once from the last visit and refreshed behind it. The server prices every order itself, and the
  // customer sees that price before paying, so an old list can never charge an old price. With a wallet the PIN sheet shows
  // the price from this list, so there it is kept only for as long as the server keeps its own copy.
  const FRESH = 10 * 60_000, lists = {}, noWallet = () => S.meta?.features?.wallet === false;
  const listFor = (cat) => { const l = lists[cat] ||= noWallet() ? store.get('items_' + cat) : null; return l && (noWallet() || Date.now() - l.at < FRESH) ? l : null; };
  const fetchList = async (cat) => { const r = await api('GET', `/v1/bills/${cat}/items`); lists[cat] = { at: Date.now(), data: r.data }; if (noWallet()) store.set('items_' + cat, lists[cat]); return lists[cat]; };
  function billsScreen() {
    const st = S.bill ||= { cat: 'airtime' };
    const box = h('div', h('div.empty', h('span.spinner')));
    const paint = (r) => {
      if (!r.data.length) return box.replaceChildren(retryBox(new Error('Nothing to buy here right now. The provider may be having trouble.'), refresh));
      if (!st.item || !r.data.find(i => i.item_code === st.item)) st.item = r.data[0]?.item_code;
      const item = r.data.find(i => i.item_code === st.item);
      const cust = h('input.input', { value: st.customer || (st.cat === 'airtime' || st.cat === 'data' ? (S.user.phone || '').replace('+234', '0') : ''), inputmode: 'numeric', placeholder: item?.label, oninput: (e) => { st.customer = e.target.value; st.validated = null; } });
      st.customer = cust.value;
      const amt = h('input.input', { inputmode: 'decimal', placeholder: 'Amount in ₦', value: st.amount || '', oninput: (e) => (st.amount = e.target.value) });
      const who = h('div.small', { style: { minHeight: '18px', margin: '-4px 0 10px' } });
      const check = async () => {
        if (!cust.value) return;
        try { const v = await api('POST', `/v1/bills/${st.cat}/validate`, { item_code: st.item, customer: cust.value }); who.replaceChildren(v.valid ? h('span.good', '✓ ' + (v.customer_name || 'Looks like a valid number. Check it is the right one.')) : h('span.bad', v.reason)); }
        catch (e) { who.replaceChildren(h('span.bad', e.message)); }
      };
      cust.addEventListener('blur', check);
      const btn = h('button.btn', { onclick: () => withBusy(btn, async () => {
        const amount = item.amount || toMinor(st.amount, 'NGN'); if (!amount) throw new Error('Enter an amount');
        if (S.meta?.features?.wallet === false) {
          const o = await api('POST', '/v1/bills/orders', { category: st.cat, item_code: st.item, customer: cust.value, amount }, { idem: st });
          S.bill = { cat: st.cat }; remember(o); fresh = o.id; return go('order/' + o.id);
        }
        const pin = await askPin('Pay bill', `${money(amount + item.fee, 'NGN')} · ${item.name}`); if (!pin) return;
        const b = await api('POST', '/v1/bills', { category: st.cat, item_code: st.item, customer: cust.value, amount, pin }, { idem: st });
        S.bill = { cat: st.cat }; await loadAll();
        if (b.status === 'reversed') throw new Error('The biller declined it. You have been refunded in full.');
        success(b.status === 'successful' ? (b.token || !/PREPAID/i.test(item_code_of(b)) ? 'Payment successful' : 'Paid, token on its way') : 'Payment processing', money(b.amount, 'NGN'), [b.status_message ? h('p.small', { style: { margin: '0 0 8px' } }, b.status_message) : null, kv('Product', b.item), kv('Customer', b.customer_name || b.customer), b.fee ? kv('Fee', money(b.fee, 'NGN')) : null,
          b.token ? h('div', { style: { marginTop: '8px' } }, h('div.tiny.faint', 'Meter token'), h('div', { style: { fontSize: '20px', fontWeight: 650, letterSpacing: '.06em' } }, b.token), b.units ? h('div.faint.small', b.units) : null) : null]);
      }) }, S.meta?.features?.wallet === false ? 'Continue' : 'Pay');
      box.replaceChildren(...[ // replaceChildren turns null into the text "null", so drop empty slots
        h('label.field', h('span', 'Provider / plan'), h('select.input', { onchange: (e) => { st.item = e.target.value; paint(r); box.querySelector('select')?.focus(); } }, r.data.map(i => h('option', { value: i.item_code, selected: i.item_code === st.item }, i.name + (i.amount ? ' · ' + money(i.amount, 'NGN') : ''))))),
        h('label.field', h('span', item?.label || 'Customer'), cust), who,
        item && !item.amount ? h('label.field', h('span', 'Amount'), amt) : null,
        item?.fee ? h('p.faint.small', `Convenience fee ${money(item.fee, 'NGN')}`) : null, btn].filter(Boolean));
    };
    const refresh = () => {
      const had = listFor(st.cat);
      if (had) paint(had); else box.replaceChildren(h('div.empty', h('span.spinner')));
      if (had && Date.now() - had.at < FRESH) return;
      fetchList(st.cat).then(l => { if (had && JSON.stringify(had.data) === JSON.stringify(l.data)) return;
        // What was typed is kept in st; put the cursor back too.
        const at = [...box.querySelectorAll('input, select')].indexOf(document.activeElement); paint(l); if (at >= 0) box.querySelectorAll('input, select')[at]?.focus();
      }).catch(e => { if (!had) box.replaceChildren(retryBox(e, refresh)); });
    };
    refresh();
    const hist = h('div');
    if (noWallet()) return h('div.screen', topbar('Buy airtime and pay bills', { back: null }), h('div.seg', CATS.map(([k, l]) => h('button' + (st.cat === k ? '.on' : ''), { onclick: () => { S.bill = { cat: k }; render(); } }, l))), box);
    api('GET', '/v1/bills').then(r => r.data.length && hist.replaceChildren(h('h3', 'Recent'), h('div.list', r.data.slice(0, 6).map(b => h('div.item', h('div.avatar', icon('bolt', 18)), h('div.grow', h('strong', b.item), h('div.faint.small', `${b.customer} · ${ago(b.created_at)}${b.token ? ' · token ' + b.token : ''}`), b.status !== 'successful' || (!b.token && b.category === 'electricity') ? h('div.small', { style: { marginTop: '4px' } }, b.status_message) : null), h('div', { style: { textAlign: 'right' } }, h('div.amt', money(b.amount, 'NGN')), b.status !== 'successful' ? statusBadge(b.status) : null)))))).catch(() => {});
    return h('div.screen', topbar('Pay bills'), h('div.seg', CATS.map(([k, l]) => h('button' + (st.cat === k ? '.on' : ''), { onclick: () => { S.bill = { cat: k }; render(); } }, l))), box, hist);
  }

  // ---------------- Loans ----------------
  function loansScreen() {
    const box = h('div', h('div.empty', h('span.spinner')));
    Promise.all([api('GET', '/v1/credit/profile'), api('GET', '/v1/credit/loans')]).then(([p, l]) => {
      const open = l.data.find(x => x.status === 'active' || x.status === 'overdue');
      const parts = [];
      if (open) {
        const paidPct = Math.round((open.total - open.outstanding) / open.total * 100);
        parts.push(h('div.card', h('div.row.between', h('strong', 'Current loan'), statusBadge(open.status === 'overdue' ? 'overdue' : 'active')),
          h('div', { style: { fontSize: '28px', fontWeight: 650, margin: '6px 0' } }, money(open.outstanding, 'NGN')), h('div.faint.small', `left of ${money(open.total, 'NGN')}`),
          h('div.bar', { style: { margin: '10px 0' } }, h('i', { style: { width: paidPct + '%' } })),
          open.next_due ? kv('Next payment', `${money(open.next_due.amount, 'NGN')} · ${new Date(open.next_due.due_at).toLocaleDateString()}`) : null,
          h('div.list', { style: { margin: '10px 0' } }, open.installments.map(i => h('div.item', h('div.grow', `Instalment ${i.n}`, h('div.faint.small', new Date(i.due_at).toLocaleDateString())), h('span.amt', money(i.amount, 'NGN')), i.paid >= i.amount ? h('span.badge.good', 'paid') : null))),
          h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin('Repay loan', money(open.outstanding, 'NGN')); if (!pin) return; await api('POST', `/v1/credit/loans/${open.id}/repay`, { pin }, { idem: true }); await loadAll(); toast('Repayment received'); render(); }) }, 'Repay in full'),
          h('p.faint.small', 'Instalments are collected from your wallet on the due date. If you switched on auto-pay, a shortfall is collected from your saved card or bank. No hidden penalties.'),
          h('button.btn.ghost', { onclick: () => go('autopay') }, 'Manage auto-pay')));
      } else if (p.needs_bureau_check) {
        const bvn = h('input.input', { inputmode: 'numeric', maxlength: 11, placeholder: '11-digit BVN' });
        parts.push(h('div.card', h('h2', 'Check what you can borrow'), h('p.muted', `We check your credit file with the licensed credit bureaus (CRC, CreditRegistry, FirstCentral). This does not affect your score.`),
          h('label.field', h('span', 'BVN (the one you verified with)'), bvn), S.meta?.sandbox ? h('p.faint.small', 'Sandbox: any 11 digits. Ending in 7 shows a bad credit file, 8 shows no file.') : null,
          h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin('Credit check', 'Authorise a credit bureau check'); if (!pin) return; await api('POST', '/v1/credit/check', { bvn: bvn.value, pin }); render(); }) }, 'Check eligibility'),
          p.lender?.name ? h('p.faint.small', `Loans are provided by ${p.lender.name}${p.lender.registration ? ' (FCCPC ' + p.lender.registration + ')' : ''}.`) : null));
      } else if (p.eligible) {
        const st = S.loan ||= { term: 90, amount: '' };
        const prod = p.products.find(x => x.term_days === st.term);
        const amt = h('input.amount-input', { inputmode: 'decimal', placeholder: '0', value: st.amount, oninput: (e) => { st.amount = e.target.value; paint(); } });
        const summary = h('div');
        const paint = () => { const a = toMinor(st.amount, 'NGN'); const i = Math.ceil(a * prod.flat_rate_pct / 100); summary.replaceChildren(kv('Interest (flat)', `${money(i, 'NGN')} · ${prod.flat_rate_pct}%`), kv('Total to repay', money(a + i, 'NGN')), kv('Instalments', `${prod.installments} × ${money(Math.ceil((a + i) / prod.installments), 'NGN')}`), kv('Effective APR', prod.apr_pct + '%')); };
        paint();
        parts.push(h('div.hero', h('div.small', { style: { opacity: .8 } }, 'You can borrow up to'), h('div.big', money(p.limit, 'NGN')), h('div.small', { style: { opacity: .75 } }, `Howfar score ${p.score}/100 · paid straight to your wallet`)),
          h('h3', 'How much?'), h('div.card', h('div.row', h('span', { style: { fontSize: '28px', color: 'var(--text-3)', fontWeight: 600 } }, '₦'), amt)),
          h('h3', 'Repay over'), h('div.seg', p.products.map(x => h('button' + (st.term === x.term_days ? '.on' : ''), { onclick: () => { st.term = x.term_days; render(); } }, x.term_days + ' days'))),
          h('div.card', summary),
          h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const a = toMinor(st.amount, 'NGN'); if (!a) throw new Error('Enter an amount'); const q = await api('POST', '/v1/credit/quote', { amount: a, term_days: st.term }); keyFacts(q); }) }, 'Review key facts'),
          h('p.faint.small', 'All costs are shown before you accept. Interest is flat for the term; repaying early never costs extra.'));
      } else {
        parts.push(h('div.card', h('h2', 'Loans'), h('p.muted', p.reason || 'Not available yet'), h('div.faint.small', `Howfar score ${p.score}/100`)));
      }
      parts.push(h('h3', 'What builds your score'), h('div.list', p.factors.map(f => h('div.item', h('div.grow', f.factor.replace(/_/g, ' ')), h('span.amt', '+' + f.points)))));
      if (l.data.filter(x => x.status === 'repaid').length) parts.push(h('h3', 'History'), h('div.list', l.data.filter(x => x.status === 'repaid').map(x => h('div.item', h('div.grow', money(x.principal, 'NGN'), h('div.faint.small', `${x.term_days} days · ${ago(x.created_at)}`)), h('span.badge.good', 'repaid')))));
      box.replaceChildren(...parts);
    }).catch(e => box.replaceChildren(h('div.empty', e.message)));
    return h('div.screen', topbar('Loans'), box);
  }

  // FCCPC-style key facts statement: every cost and date, accepted explicitly before money moves.
  function keyFacts(q) {
    let ok = false;
    sheet((close) => {
      const accept = h('button.btn', { disabled: true, onclick: (e) => withBusy(e.currentTarget, async () => {
        const pin = await askPin('Accept loan', `${money(q.amount, 'NGN')} over ${q.term_days} days`); if (!pin) return;
        await api('POST', '/v1/credit/loans', { amount: q.amount, term_days: q.term_days, accept_terms: true, pin }, { idem: true });
        S.loan = null; close(); await loadAll(); toast('Loan sent to your wallet'); render();
      }) }, 'Accept and get loan');
      return [h('h2', 'Loan key facts'), h('p.faint.small', q.lender?.name ? `Lender: ${q.lender.name}${q.lender.registration ? ' · FCCPC ' + q.lender.registration : ''}` : ''),
        h('div.card', kv('You receive', money(q.amount, 'NGN')), kv('Interest', money(q.interest, 'NGN')), kv('Fees', money(q.fees, 'NGN')), kv('Total to repay', money(q.total_repayable, 'NGN')), kv('APR', q.apr_pct + '%')),
        h('h3', 'Repayment schedule'), h('div.list', q.schedule.map(x => h('div.item', h('div.grow', `Instalment ${x.n}`, h('div.faint.small', `Day ${x.due_in_days}`)), h('span.amt', money(x.amount, 'NGN'))))),
        h('p.small.muted', q.late_fees), h('p.small.muted', q.cooling_off),
        h('label.row', { style: { margin: '10px 2px', gap: '8px' } }, h('input', { type: 'checkbox', onchange: (e) => { ok = e.target.checked; accept.disabled = !ok; } }), h('span.small', 'I have read the key facts and agree to the repayment schedule.')),
        accept];
    });
  }

  // ---------------- Account number, saved cards and direct debit ----------------
  function autopayScreen() {
    const box = h('div', h('div.empty', h('span.spinner')));
    const load = () => Promise.all([api('GET', '/v1/virtual-accounts'), api('GET', '/v1/payment-methods')]).then(([va, pm]) => {
      const acct = va.data[0];
      const bvn = h('input.input', { inputmode: 'numeric', maxlength: 11, placeholder: '11-digit BVN' });
      const parts = [h('h3', 'Your personal account number'),
        acct ? h('div.card', kv('Bank', acct.bank_name), kv('Account number', h('strong.mono', acct.account_number)), kv('Name', acct.account_name || S.user.name),
            h('div.row', { style: { marginTop: '10px' } }, h('button.btn.small.ghost', { onclick: () => navigator.clipboard?.writeText(acct.account_number).then(() => toast('Account number copied')) }, 'Copy'),
              S.meta?.sandbox ? h('button.btn.small.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { const r = await api('POST', '/v1/sandbox/virtual-accounts/inbound', { amount: 25_000_00 }); await loadAll(); toast(r.credited ? '₦25,000 transfer received' : 'Held for review'); }) }, 'Sandbox: receive ₦25,000') : null),
            h('p.faint.small', 'Transfers from any Nigerian bank arrive in your NGN wallet, usually within a minute. Agents use this to top up float.'))
          : h('div.card', h('p.muted', 'Get a dedicated account number so anyone can pay you by bank transfer.'), S.meta?.providers?.payments !== 'sandbox' ? h('label.field', h('span', 'BVN (required by the bank)'), bvn) : null,
            h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', '/v1/virtual-accounts', { bvn: bvn.value }); toast('Account number ready'); load(); }) }, 'Get my account number'))];
      parts.push(h('h3', 'Saved cards and direct debit'),
        pm.data.length ? h('div.list', pm.data.map(m => h('div.item', h('div.avatar', icon(m.kind === 'card' ? 'card' : 'bank', 18)), h('div.grow', h('strong', m.label), h('div.faint.small', m.status === 'pending' ? 'Waiting for your bank to confirm' : m.autocollect ? `Auto-pay on${m.max_amount ? ' · up to ' + money(m.max_amount, 'NGN') : ''}` : 'Auto-pay off')),
          m.status === 'pending' ? h('button.btn.small.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('GET', '/v1/payment-methods/' + m.id); load(); }) }, 'Refresh')
            : h('button.btn.small' + (m.autocollect ? '.ghost' : ''), { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin(m.autocollect ? 'Turn off auto-pay' : 'Turn on auto-pay', m.autocollect ? '' : 'Only overdue loan instalments and Ajo contributions you agreed to'); if (!pin) return; await api('POST', `/v1/payment-methods/${m.id}/autocollect`, { enabled: !m.autocollect, pin }); load(); }) }, m.autocollect ? 'Turn off' : 'Turn on'),
          h('button.iconbtn', { 'aria-label': 'Remove', onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/payment-methods/${m.id}/remove`); toast('Removed'); load(); }) }, icon('close', 16)))))
          : h('div.card.empty', 'No saved cards or mandates. Tick "Save this card" when you add money by card, or set up direct debit below.'));
      const max = h('input.input', { inputmode: 'decimal', placeholder: 'Maximum per debit (₦)' }), bvn2 = h('input.input', { inputmode: 'numeric', maxlength: 11, placeholder: 'BVN' });
      parts.push(h('h3', 'Set up direct debit from your bank'), h('div.card', h('p.muted.small', 'Used only when your wallet cannot cover a loan instalment or Ajo contribution on its due date. You can cancel any time here.'),
        h('label.field', h('span', 'Maximum per debit'), max), S.meta?.providers?.directDebit !== 'sandbox' ? h('label.field', h('span', 'BVN'), bvn2) : null,
        h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin('Authorise direct debit'); if (!pin) return; const r = await api('POST', '/v1/payment-methods/mandates', { max_amount: toMinor(max.value, 'NGN'), bvn: bvn2.value, pin }); if (r.next_action?.url && !S.meta?.sandbox) HF.openExternal(r.next_action.url); else toast('Mandate created'); load(); }) }, 'Continue to my bank')));
      box.replaceChildren(...parts);
    }).catch(e => box.replaceChildren(h('div.empty', e.message)));
    load();
    return h('div.screen', topbar('Account number & auto-pay', { back: 'profile' }), box);
  }

  // ---------------- Ajo ----------------
  function ajoScreen() {
    const box = h('div', h('div.empty', h('span.spinner')));
    api('GET', '/v1/ajo').then(r => box.replaceChildren(...(r.data.length ? r.data.map(c => h('div.card',
      h('div.row.between', h('strong', c.name), statusBadge(c.status === 'forming' ? 'pending' : c.status === 'completed' ? 'settled' : 'processing')),
      h('div.faint.small', `${money(c.contribution, 'NGN')} ${c.frequency} · ${c.size} members · pot ${money(c.pot, 'NGN')}`),
      c.status === 'forming' ? h('div.banner', { style: { marginTop: '10px' } }, icon('link', 18), h('div.grow', h('div', `Invite code: `, h('strong', { style: { letterSpacing: '.1em' } }, c.join_code)), h('div.faint.small', `${c.members.length} of ${c.size} joined. The circle starts when it is full.`)), h('button.btn.small.ghost', { onclick: () => navigator.clipboard?.writeText(c.join_code).then(() => toast('Code copied')) }, 'Copy')) : null,
      c.status === 'active' ? [h('div.kv', h('span', `Round ${c.cycle} of ${c.size}`), h('span', `${c.collected_this_round}/${c.size} paid`)), h('div.bar', h('i', { style: { width: (c.collected_this_round / c.size * 100) + '%' } })),
        h('div.faint.small', { style: { marginTop: '6px' } }, `Due ${new Date(c.next_due_at).toLocaleDateString()} · ${c.your_auto_debit ? 'taken from your wallet automatically, as you chose' : 'auto-debit is off: we remind you and you tap Pay'}`)] : null,
      c.status !== 'completed' ? h('label.row.small', { style: { gap: '8px', margin: '10px 0 0' } }, h('input', { type: 'checkbox', checked: !!c.your_auto_debit, onchange: async (e) => {
        const on = e.target.checked; let pin;
        if (on) { pin = await askPin('Turn on auto-debit', `${money(c.contribution, 'NGN')} ${c.frequency} for ${c.name}`); if (!pin) { e.target.checked = false; return; } }
        try { await api('POST', `/v1/ajo/${c.id}/auto-debit`, { on, pin }); toast(on ? 'Auto-debit on. We tell you each time.' : 'Auto-debit off. Nothing is taken without your PIN.'); }
        catch (x) { toast(x.message, true); e.target.checked = !on; }
      } }), 'Take my contribution automatically when it is due') : null,
      h('div.list', { style: { marginTop: '10px' } }, c.members.map(m => h('div.item', h('div.avatar', String(m.position)), h('div.grow', h('strong', m.you ? 'You' : m.name), h('div.faint.small', m.received ? 'Collected the pot' : `Collects in round ${m.position}`)), c.status === 'active' ? (m.paid_this_round ? h('span.badge.good', 'paid') : h('span.badge.warn', 'due')) : null))),
      c.status === 'active' && !c.you_contributed_this_round ? h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin('Contribute', `${money(c.contribution, 'NGN')} to ${c.name}`); if (!pin) return; await api('POST', `/v1/ajo/${c.id}/contribute`, { pin }); await loadAll(); toast('Contribution made'); render(); }) }, 'Pay this round') : null))
      : [h('div.card.empty', 'Ajo, esusu, susu: save with people you trust. Everyone contributes each round and one member collects the whole pot, in turn. Howfar keeps the pot safe and the records honest.')])))
      .catch(e => box.replaceChildren(h('div.empty', e.message)));
    const name = h('input.input', { placeholder: 'e.g. Balogun market women' }), amt = h('input.input', { inputmode: 'decimal', placeholder: 'Each contribution (₦)' }), size = h('input.input', { inputmode: 'numeric', placeholder: 'Members (2 to 30)' });
    const freq = h('select.input', ['daily', 'weekly', 'monthly'].map(f => h('option', { value: f, selected: f === 'weekly' }, f)));
    const code = h('input.input', { placeholder: 'Invite code', style: { textTransform: 'uppercase' } });
    const autoJoin = h('input', { type: 'checkbox' }), autoNew = h('input', { type: 'checkbox' });
    const autoLabel = (box) => h('label.row.small', { style: { gap: '8px', margin: '10px 0' } }, box, 'Take my contribution automatically when it is due (asks for your PIN, turn off any time)');
    const withConsent = async (box, title) => { if (!box.checked) return {}; const pin = await askPin('Turn on auto-debit', title); if (!pin) throw new Error('Auto-debit not turned on'); return { auto_debit: true, pin }; };
    return h('div.screen', topbar('Ajo circles'), box,
      h('h3', 'Join with a code'), h('div.card', h('div.row', h('div.grow', code), h('button.btn.small', { onclick: (e) => withBusy(e.currentTarget, async () => { const c2 = await withConsent(autoJoin, 'For this circle'); await api('POST', '/v1/ajo/join', { code: code.value, ...c2 }); toast('Joined'); render(); }) }, 'Join')), autoLabel(autoJoin)),
      h('h3', 'Start a circle'), h('div.card', h('label.field', h('span', 'Name'), name), h('label.field', h('span', 'Contribution'), amt), h('div.row', h('label.field.grow', h('span', 'How often'), freq), h('label.field.grow', h('span', 'Members'), size)),
        autoLabel(autoNew),
        h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const c2 = await withConsent(autoNew, name.value || 'Your new circle'); await api('POST', '/v1/ajo', { ...c2, name: name.value, contribution: toMinor(amt.value, 'NGN'), frequency: freq.value, size: Number(size.value) }); toast('Circle created. Share the code.'); render(); }) }, 'Create circle')));
  }

  // ---------------- Agents ----------------
  function agentsScreen() {
    const st = S.agent ||= { tab: 'find', kind: 'cash_in' };
    const seg = h('div.seg', h('button' + (st.tab === 'find' ? '.on' : ''), { onclick: () => { st.tab = 'find'; render(); } }, 'Get or deposit cash'), h('button' + (st.tab === 'mine' ? '.on' : ''), { onclick: () => { st.tab = 'mine'; render(); } }, 'I am an agent'));
    return h('div.screen', topbar('Cash agents'), seg, st.tab === 'find' ? findAgent(st) : myAgent());
  }
  function findAgent(st) {
    const list = h('div', h('div.empty', 'Finding agents near you…'));
    const amt = h('input.input', { inputmode: 'decimal', placeholder: 'Amount (₦)', value: st.amount || '', oninput: (e) => (st.amount = e.target.value) });
    const search = (lat, lng) => api('GET', `/v1/agents/nearby?lat=${lat}&lng=${lng}&radius_km=25&kind=${st.kind}&amount=${toMinor(st.amount, 'NGN')}`).then(r => list.replaceChildren(r.data.length ? h('div.list', r.data.map(a => h('button.item', { disabled: !a.available, onclick: () => startCode(a, st) },
      h('div.avatar', icon('store', 18)), h('div.grow', h('strong', a.business_name), h('div.faint.small', `${a.address || ''} · ${a.distance_km} km`)), a.available ? icon('chev', 18) : h('span.badge.warn', 'low cash')))) : h('div.empty', 'No agents within 25 km yet.')));
    const locate = () => {
      if (!navigator.geolocation) return search(6.6018, 3.3515);
      navigator.geolocation.getCurrentPosition(p => search(p.coords.latitude, p.coords.longitude), () => { toast('Location off: showing agents around Ikeja, Lagos'); search(6.6018, 3.3515); }, { timeout: 6000 });
    };
    setTimeout(locate, 0);
    return [h('div.seg', h('button' + (st.kind === 'cash_in' ? '.on' : ''), { onclick: () => { st.kind = 'cash_in'; render(); } }, 'Deposit cash'), h('button' + (st.kind === 'cash_out' ? '.on' : ''), { onclick: () => { st.kind = 'cash_out'; render(); } }, 'Withdraw cash')),
      h('div.card', h('label.field', h('span', 'Amount'), amt), h('button.btn.ghost', { onclick: locate }, 'Search agents')),
      h('p.faint.small', st.kind === 'cash_in' ? 'Fee 0.5% (max ₦500). Give the agent cash, they confirm your code, your wallet is credited instantly.' : 'Fee 1% (max ₦500). We set the money aside now; the agent pays you cash when they confirm your code. Unused codes refund after 5 minutes.'),
      h('h3', 'Nearby agents'), list];
  }
  async function startCode(a, st) {
    const amount = toMinor(st.amount, 'NGN'); if (!amount) return toast('Enter an amount first', true);
    let pin; if (st.kind === 'cash_out') { pin = await askPin('Withdraw cash', `${money(amount, 'NGN')} at ${a.business_name}`); if (!pin) return; }
    try {
      const r = await api('POST', `/v1/agents/${st.kind === 'cash_in' ? 'cash-in' : 'cash-out'}:initiate`, { agent_id: a.id, amount, pin });
      await loadAll();
      const left = h('span.faint.small');
      const end = Date.now() + r.expires_in * 1000;
      const t = setInterval(() => { const s = Math.max(0, Math.round((end - Date.now()) / 1000)); left.textContent = s ? `Expires in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Expired'; if (!s) clearInterval(t); }, 500);
      sheet((close) => [h('div', { style: { textAlign: 'center' } }, h('div.muted', `Show this code at ${r.agent}`), h('div', { style: { fontSize: '44px', fontWeight: 700, letterSpacing: '.12em', margin: '10px 0' } }, r.code), left),
        h('div.card', { style: { marginTop: '12px' } }, kv(st.kind === 'cash_in' ? 'You hand over' : 'You receive', money(r.amount, 'NGN')), kv('Fee', money(r.fee, 'NGN')), st.kind === 'cash_in' ? kv('Wallet credit', money(r.you_get, 'NGN')) : kv('Set aside from wallet', money(r.debited, 'NGN'))),
        h('button.btn.ghost', { onclick: async () => { clearInterval(t); await api('POST', `/v1/agents/codes/${r.id}/cancel`).catch(() => {}); await loadAll(); close(); toast('Code canceled'); } }, 'Cancel code'), h('button.btn', { onclick: () => { clearInterval(t); close(); go('home'); } }, 'Done')]);
    } catch (e) { toast(e.message, true); }
  }
  function myAgent() {
    const box = h('div', h('div.empty', h('span.spinner')));
    const load = () => api('GET', '/v1/agents/me').then(d => {
      const code = h('input.input', { placeholder: 'e.g. 7Y4-K28', style: { textTransform: 'uppercase', fontSize: '22px', letterSpacing: '.1em', textAlign: 'center' } });
      box.replaceChildren(
        h('div.hero', h('div.row.between', h('strong', d.agent.business_name), h('span.chip', { style: { color: '#e8e5ff', borderColor: 'rgba(255,255,255,.3)' } }, d.agent.level)), h('div.small', { style: { opacity: .75, marginTop: '8px' } }, 'E-float (your NGN wallet)'), h('div.big', money(d.agent.float, 'NGN')),
          h('div.small', { style: { opacity: .75 } }, `Today: ${d.today.count} transactions · ${money(d.today.volume, 'NGN')} · earned ${money(d.today.commission, 'NGN')}`)),
        h('h3', 'Confirm a customer'), h('div.card', code, h('button.btn', { onclick: (e) => withBusy(e.currentTarget, async () => { const pin = await askPin('Confirm transaction'); if (!pin) return; const r = await api('POST', '/v1/agents/confirm', { code: code.value, pin }); await loadAll(); success(r.instruction, money(r.amount, 'NGN'), [kv('Customer', r.customer), kv('Your commission', money(r.commission, 'NGN'))]); }) }, 'Confirm code')),
        h('h3', 'Top up float by bank transfer'), d.float_account ? h('div.card', kv('Bank', d.float_account.bank_name), kv('Account number', h('strong.mono', d.float_account.account_number)), h('p.faint.small', 'Transfers here land in your float within a minute.'))
          : h('button.btn.ghost', { onclick: () => go('autopay') }, 'Get a float account number'),
        h('p.faint.small', `Single transaction limit ${money(d.agent.single_limit, 'NGN')}. Customer cash-ins need enough float. Withdraw float to your bank with Send.`));
    }).catch(e => {
      if (e.code === 'agent_pending') return box.replaceChildren(h('div.card', h('h2', 'Application received'), h('p.muted', e.message)));
      if (e.code !== 'not_agent') return box.replaceChildren(h('div.empty', e.message));
      const n = h('input.input', { placeholder: 'Shop name' }), addr = h('input.input', { placeholder: 'Street address' }), rc = h('input.input', { inputmode: 'numeric', placeholder: 'e.g. 3456789' });
      box.replaceChildren(h('div.card', h('h2', 'Become a Howfar agent'), h('p.muted', 'Earn 60% of every cash-in and cash-out fee. Your NGN wallet is your float. Requires Tier 3 and a CAC-registered business.'), h('label.field', h('span', 'Shop name'), n), h('label.field', h('span', 'Address'), addr), h('label.field', h('span', 'CAC registration number (BN or RC)'), rc),
        h('button.btn', { onclick: (ev) => withBusy(ev.currentTarget, () => new Promise((res, rej) => {
          const go2 = (lat, lng) => api('POST', '/v1/agents', { business_name: n.value, address: addr.value, rc_number: rc.value || undefined, lat, lng }).then((a) => { toast(a.status === 'active' ? 'You are now an agent' : 'Application sent for review'); load(); res(); }, rej);
          navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => go2(p.coords.latitude, p.coords.longitude), () => go2(6.6018, 3.3515), { timeout: 6000 }) : go2(6.6018, 3.3515);
        })) }, 'Register shop')));
    });
    load();
    return box;
  }

  // ---------- bills-only mode: one purchase, paid on the payment provider's page ----------
  const ORDER = { awaiting_payment: ['warn', 'Awaiting payment'], processing: ['warn', 'Delivering'], successful: ['good', 'Delivered'], canceled: ['', 'Not paid'], reversed: ['bad', 'Refunding'] };
  const orderBadge = (o) => { const [c, t] = o.refund_status === 'processed' ? ['good', 'Refunded'] : ORDER[o.status] || ['', o.status]; return h('span.badge' + (c ? '.' + c : ''), t); };
  // Orders already seen are shown at once, then checked with the server.
  let fresh = null;
  const known = (id) => (S.orders || []).find(o => o.id === id);
  const remember = (o) => { S.orders = [o, ...(S.orders || []).filter(x => x.id !== o.id)].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)); };
  function ordersScreen() {
    const box = h('div', h('div.empty', h('span.spinner')));
    const paint = (r) => box.replaceChildren(r.data.length ? h('div.list', r.data.map(o => h('button.item', { onclick: () => go('order/' + o.id) }, h('div.avatar', icon('bolt', 18)),
      h('div.grow', h('strong', o.item), h('div.faint.small', `${o.customer} · ${ago(o.created_at)}`)), h('div', { style: { textAlign: 'right' } }, h('div.amt', money(o.amount + o.fee, 'NGN')), orderBadge(o))))) : h('div.card.empty', 'Nothing bought yet.'));
    const load = () => api('GET', '/v1/bills/orders').then(r => { S.orders = r.data; paint(r); }).catch(e => (S.orders ? toast(e.message + ' This list may be out of date.', true) : box.replaceChildren(retryBox(e, load))));
    if (S.orders) paint({ data: S.orders });
    load();
    return h('div.screen', topbar('Orders', { back: null }), box);
  }
  function orderScreen(id) {
    const box = h('div', h('div.empty', h('span.spinner'))), stale = h('p.small.warn', { role: 'status', style: { margin: '10px 2px' } });
    let shown = '', busy = false;
    const paint = (o) => {
      const key = o.status + o.refund_status + o.token + o.status_message; if (key === shown) return; shown = key;
      const paid = !['awaiting_payment', 'canceled'].includes(o.status), brand = S.meta?.providers?.funding === 'paystack' ? 'Paystack' : 'our payment partner';
      box.replaceChildren(...[
        h('div.card', h('div.row.between', h('strong', o.item), orderBadge(o)), h('div', { style: { fontSize: '32px', fontWeight: 650, margin: '8px 0 4px' } }, money(o.amount + o.fee, 'NGN')), h('p.small', { role: 'status' }, o.status_message),
          h('div.divider'), kv('For', o.customer_name ? `${o.customer_name} · ${o.customer}` : o.customer), kv('Price', money(o.amount, 'NGN')), o.fee ? kv('Howfar fee', money(o.fee, 'NGN')) : null, kv('Order', o.id),
          o.token ? h('div', { style: { marginTop: '8px' } }, h('div.tiny.faint', 'Meter token'), h('div', { style: { fontSize: '20px', fontWeight: 650, letterSpacing: '.06em' } }, o.token), o.units ? h('div.faint.small', o.units) : null) : null),
        o.checkout_url ? h('button.btn', { onclick: () => HF.openExternal(o.checkout_url) }, icon('lock', 18), `Pay ${money(o.amount + o.fee, 'NGN')} with ${brand}`) : null,
        o.checkout_url ? h('p.muted.small', `You pay on ${brand}'s secure page. Howfar never sees your card details. If we cannot deliver, you are refunded in full to the card or bank you paid with.`) : null,
        !paid ? h('button.btn.ghost', { onclick: (e) => withBusy(e.currentTarget, async () => { await api('POST', `/v1/charges/${o.charge_id}/verify`); const n = await load(); if (['awaiting_payment', 'canceled'].includes(n.status)) toast('No payment found yet. If you just paid, it can take a minute.'); }) }, 'I have paid, check now') : null,
        h('button.btn.ghost', { onclick: () => window.HFApp.openHelp({ kind: 'bill', id: o.id, label: `${money(o.amount + o.fee, 'NGN')} · ${o.item}` }, 'money_missing') }, 'Get help with this order')].filter(Boolean));
    };
    const load = async () => {
      if (!busy) busy = api('GET', '/v1/bills/orders/' + encodeURIComponent(id)).finally(() => { busy = false; });    // one question at a time on a slow line
      try { const o = await busy; remember(o); paint(o); stale.replaceChildren(); return o; }
      catch (e) { if (shown) stale.replaceChildren('No connection. This is the last status we saw. We keep checking.'); throw e; }
    };
    const first = () => load().then(o => { if (o.status === 'awaiting_payment') return api('POST', `/v1/charges/${o.charge_id}/verify`).then(load); }).catch(e => { if (!shown) box.replaceChildren(retryBox(e, () => { box.replaceChildren(h('div.empty', h('span.spinner'))); first(); })); });
    if (known(id)) paint(known(id));
    if (fresh === id) fresh = null; else first();       // just created: the server's answer is already on screen
    window.HFApp.every(4000, () => load().catch(() => {}));
    return h('div.screen', topbar('Order', { back: 'orders' }), stale, box);
  }

  Object.assign(window.HFApp.screens, { orders: ordersScreen, order: orderScreen, bills: billsScreen, loans: loansScreen, ajo: ajoScreen, agents: agentsScreen, autopay: autopayScreen });
})();

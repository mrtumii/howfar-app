// Speed and bad-network proof for airtime and bills. Same script for before and after, so the numbers compare.
//   NODE_PATH=$(npm root -g) node proof/weak-network/run.js [app folder] [output folder]
// A small proxy in front of the real server plays a slow 3G line (400 ms each way there and back, 50 KB/s shared) and can also
// stall, drop a reply after the server has acted, or cut the line. The page runs with the CPU slowed 4x at 360x800.
// Paystack, VTpass and Termii are stand-ins shaped like their documentation. No real provider is called.
const http = require('http'), path = require('path'), fs = require('fs'), { spawn } = require('child_process'); const { chromium, devices } = require('playwright');
const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '../..')), OUT = path.resolve(process.argv[3] || __dirname);
const sleep = (ms) => new Promise(r => setTimeout(r, ms)), sms = [], tx = new Map(), inits = []; let F;
const listen = (s) => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const fake = http.createServer(async (q, s) => {
  let raw = ''; for await (const c of q) raw += c; const b = raw ? JSON.parse(raw) : {}, u = new URL(q.url, 'http://x'), last = u.pathname.split('/').pop();
  const out = (o) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)); };
  if (u.pathname === '/api/sms/send') { sms.push(b); return out({ code: 'ok' }); }
  if (u.pathname === '/transaction/initialize') { inits.push(b); if (fake.down) { s.statusCode = 400; return out({ status: false, message: 'down' }); } tx.set(b.reference, Number(b.amount)); return out({ data: { authorization_url: F + '/pay/' + b.reference, access_code: 'x', reference: b.reference } }); }
  if (u.pathname.startsWith('/transaction/verify/')) return out({ data: { id: 1, status: 'abandoned', amount: tx.get(last), currency: 'NGN' } });
  if (u.pathname === '/api/service-variations') return out({ content: { variations: Array.from({ length: 30 }, (_, i) => ({ variation_code: 'p' + i, name: (i + 1) + 'GB - 30 days', variation_amount: String(300 * (i + 1)), fixedPrice: 'Yes' })) } });
  s.statusCode = 404; out({ message: 'no route' });
});
// The slow line. net.mode(path) returns '' | 'stall' | 'drop-reply' | 'cut'.
const net = { rtt: 400, bps: 50 * 1024, free: 0, bytes: 0, reqs: 0, mode: () => '' };
const line = (port) => http.createServer(async (q, s) => {
  net.reqs++; const m = net.mode(q.method + ' ' + q.url);
  if (m === 'cut') return q.socket.destroy(); if (m === 'stall') return;
  const body = []; for await (const c of q) body.push(c); await sleep(net.rtt);
  const p = http.request({ port, host: '127.0.0.1', method: q.method, path: q.url, headers: q.headers }, async (r) => {
    const buf = []; for await (const c of r) buf.push(c); if (m === 'drop-reply') return q.socket.destroy();
    s.writeHead(r.statusCode, r.headers); const all = Buffer.concat(buf); net.bytes += all.length + 300;
    for (let i = 0; i < all.length; i += 4096) { const part = all.subarray(i, i + 4096); net.free = Math.max(net.free, Date.now()) + part.length / net.bps * 1000; await sleep(net.free - Date.now()); s.write(part); }
    s.end();
  }); p.on('error', () => s.destroy()); p.end(Buffer.concat(body));
});
(async () => {
  F = 'http://127.0.0.1:' + await listen(fake); const PORT = 18000 + Math.floor(Math.random() * 900), front = line(PORT), base = 'http://127.0.0.1:' + await listen(front);
  const srv = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env: { PATH: process.env.PATH, STAGE: 'beta', LAUNCH_MODE: 'bills', PORT, PUBLIC_URL: base, HOWFAR_DB: ':memory:', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k', TERMII_BASE_URL: F, PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_test_x', PAYSTACK_BASE_URL: F, BILLS_PROVIDER: 'vtpass', VTPASS_BASE_URL: F + '/api', VTPASS_API_KEY: 'a', VTPASS_PUBLIC_KEY: 'b', VTPASS_SECRET_KEY: 'c' } });
  process.on('exit', () => srv.kill()); for (let i = 0; i < 80; i++) { if (await fetch(`http://127.0.0.1:${PORT}/v1/health`).then(r => r.ok, () => 0)) break; await sleep(100); }
  const browser = await chromium.launch(), res = {}, checks = []; const ok = (n, c, x = '') => { checks.push([!!c, n, x]); console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' · ' + x : '')); };
  const newPhone = async (name, opts) => { const bc = await browser.newContext(opts); await bc.route(/fonts\.(googleapis|gstatic)\.com/, async r => { await sleep(net.rtt); r.request().url().includes('css2') ? r.fulfill({ contentType: 'text/css', body: '' }) : r.abort(); });
    return { bc, name, errs: [], async tab() { const p = await bc.newPage(); p.setDefaultTimeout(30000); p.on('pageerror', e => this.errs.push(e.stack || e.message)); if (name === 'android-3g') { const c = await bc.newCDPSession(p); await c.send('Emulation.setCPUThrottlingRate', { rate: 4 }); } return p; } }; };
  const android = { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const buyField = (p) => p.getByPlaceholder('Amount in ₦'), cont = (p) => p.getByRole('button', { name: 'Continue' }), bodyText = (p) => p.locator('body').innerText();
  const timed = async (k, fn) => { const t = Date.now(); await fn(); res[k] = Date.now() - t; console.log(k, res[k] + ' ms'); };
  const signIn = async (p, num) => { await p.getByLabel('Phone number').last().fill(num); await cont(p).click(); await p.getByText('Enter the code').waitFor(); const code = sms.filter(m => m.to.endsWith(num.slice(1))).at(-1).sms.match(/\b\d{6}\b/)[0]; for (let i = 0; i < 6; i++) await p.getByLabel('Digit ' + (i + 1)).fill(code[i]); await buyField(p).waitFor(); };

  const A = await newPhone('android-3g', android); let p = await A.tab();
  const shot = async (pg, f, n = 'android-3g') => { await sleep(500); await pg.screenshot({ path: `${OUT}/${n}-${f}.png` }); };
  let t0 = Date.now(); const nav = p.goto(base + '/app/', { waitUntil: 'commit' });
  await p.waitForFunction(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime, null, { polling: 50 }); res.first_open_something_visible = Math.round(await p.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0].startTime));
  await p.getByLabel('Phone number').last().waitFor(); res.first_open_can_type = Date.now() - t0; await nav; await p.waitForLoadState('networkidle'); res.first_open_kb = Math.round(net.bytes / 1024);
  console.log(JSON.stringify(res)); await signIn(p, '08032220001'); await p.waitForLoadState('networkidle'); await sleep(1500); await p.close();
  p = await A.tab(); net.bytes = 0; await timed('open_again_ready_to_buy', async () => { await p.goto(base + '/app/', { waitUntil: 'commit' }); await buyField(p).waitFor(); });
  await p.waitForLoadState('networkidle'); res.open_again_kb = Math.round(net.bytes / 1024);
  await p.getByRole('button', { name: 'Data' }).click(); await p.locator('select option').nth(5).waitFor({ state: 'attached' }); await timed('tab_back_to_airtime', async () => { await p.getByRole('button', { name: 'Airtime' }).click(); await buyField(p).waitFor(); });
  await timed('tab_data_second_time', async () => { await p.getByRole('button', { name: 'Data' }).click(); await p.locator('select option').nth(5).waitFor({ state: 'attached' }); });
  await p.getByRole('button', { name: 'Airtime' }).click(); await buyField(p).waitFor(); await shot(p, '1-ready-to-buy');

  // 1. No signal when the app opens: a signed-in customer must not look signed out.
  net.mode = (u) => u.includes('/v1/') ? 'cut' : ''; await p.close(); p = await A.tab(); await p.goto(base + '/app/', { waitUntil: 'commit' }); await sleep(4000); let t = await bodyText(p); await shot(p, '2-opened-with-no-signal');
  ok('opened with no signal: still signed in, and told the truth', !/getting ready to launch|We send a 6-digit code/.test(t) && /offline|connection|signal/i.test(t), t.slice(0, 90).replace(/\n/g, ' '));
  net.mode = () => ''; if (!await buyField(p).isVisible().catch(() => 0)) await p.goto('about:blank'), await p.goto(base + '/app/'); await buyField(p).waitFor(); await sleep(2500);

  // 2. The server took the order but the reply was lost. Never "Nothing was sent"; trying again makes no second order.
  const order = async (amt) => { await p.getByLabel('Phone number').fill('08011111111'); await buyField(p).fill(amt); await cont(p).click(); }; let n0 = inits.length;
  net.mode = (u) => u === 'POST /v1/bills/orders' ? 'drop-reply' : ''; await order('500'); await p.locator('.toast').waitFor(); t = await bodyText(p); await shot(p, '3-reply-lost');
  ok('reply lost: does not claim nothing was sent', !/Nothing was sent/.test(t), (t.match(/[^\n]*(sent|connection|charged)[^\n]*/i) || [''])[0]); net.mode = () => '';
  if (await cont(p).isVisible().catch(() => 0)) await cont(p).click(); await p.getByRole('button', { name: /Pay ₦500.00/ }).waitFor({ timeout: 8000 }).catch(() => {}); ok('trying again: one order, one checkout', inits.length - n0 === 1 && /₦500\.00/.test(await bodyText(p)), `${inits.length - n0} checkout`);

  // 3. Same, but the customer changes the amount before trying again: they must get the new amount.
  await p.getByRole('button', { name: 'Buy' }).click(); await buyField(p).waitFor(); net.mode = (u) => u === 'POST /v1/bills/orders' ? 'drop-reply' : ''; await order('600'); await sleep(4500); net.mode = () => '';
  if (!await buyField(p).isVisible().catch(() => 0)) await p.getByRole('button', { name: 'Buy' }).click(); await order('700'); await sleep(4000); t = await bodyText(p); ok('changed the amount after a lost reply: gets the new amount', /₦700\.00/.test(t) && !/₦600\.00/.test(t), (t.match(/₦[\d,.]+|[^\n]*Idempotency[^\n]*/g) || []).join(' ').slice(0, 90));

  // 4. The payment page could not be opened, then it can: trying again must work.
  await p.getByRole('button', { name: 'Buy' }).click(); await buyField(p).waitFor(); fake.down = true; await order('800'); await sleep(3500); fake.down = false; await cont(p).click(); await sleep(3500); t = await bodyText(p); ok('payment page was down, then back: trying again works', /Pay ₦800/.test(t), t.slice(0, 80).replace(/\n/g, ' '));

  // 5. The line goes silent: the app must stop waiting and say so.
  await p.getByRole('button', { name: 'Buy' }).click(); await buyField(p).waitFor(); net.mode = (u) => u === 'POST /v1/bills/orders' ? 'stall' : ''; await order('900'); t0 = Date.now(); const freed = await p.waitForFunction(() => [...document.querySelectorAll('button.btn')].some(b => /Continue|Try/.test(b.textContent) && !b.disabled), null, { timeout: 27000 }).then(() => 1, () => 0);
  res.silent_line_answer = freed ? Date.now() - t0 : null; ok('silent line: the app answers instead of spinning for ever', freed, freed ? Math.round(res.silent_line_answer / 1000) + ' s' : 'still spinning after 27 s'); await shot(p, '4-silent-line'); net.mode = () => '';

  // 6. A list that failed to load offers a way forward.
  await p.close(); p = await A.tab(); await p.goto(base + '/app/'); await buyField(p).waitFor(); net.mode = (u) => u.includes('/v1/bills/') ? 'cut' : ''; await p.getByRole('button', { name: 'Electricity' }).click(); await sleep(3000); await shot(p, '5-list-failed'); const again = p.getByRole('button', { name: 'Try again' }); const has = await again.isVisible().catch(() => 0); net.mode = () => '';
  if (has) await again.click(); ok('list failed: "Try again" loads it', has && await buyField(p).waitFor({ timeout: 6000 }).then(() => 1, () => 0));
  ok('360x800: nothing wider than the screen', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('android: no page errors', !A.errs.length, A.errs.join(' | '));

  net.rtt = 40; net.bps = 5e6; const I = await newPhone('iphone', devices['iPhone 15']); p = await I.tab(); await p.goto(base + '/app/'); await signIn(p, '08032220002'); await sleep(600); await shot(p, '1-ready-to-buy', 'iphone'); ok('iphone: signs in and can buy, no page errors', !I.errs.length, I.errs.join(' | '));
  const failed = checks.filter(c => !c[0]).length; fs.writeFileSync(OUT + '/after-report.json', JSON.stringify({ ms_and_kb: res, checks: checks.map(([pass, name, note]) => ({ pass, name, note })) }, null, 1) + '\n');
  console.log(JSON.stringify(res), failed ? failed + ' FAILED' : 'ALL PASS'); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

// Proof for bills-only mode. Real server, stand-ins shaped like the Paystack, VTpass and Termii docs.
// Run: NODE_PATH=$(npm root -g) node proof/bills-only/run.js proof/bills-only
const http = require('http'), path = require('path'), { spawn } = require('child_process'); const { chromium, devices } = require('playwright');
const OUT = process.argv[2], ROOT = path.resolve(__dirname, '../..'), sms = [], bought = [], tx = new Map(), refunds = new Map(); let F;
const fake = http.createServer(async (q, s) => {
  let raw = ''; for await (const c of q) raw += c; const b = raw ? JSON.parse(raw) : {}, u = new URL(q.url, 'http://x'), last = u.pathname.split('/').pop();
  const out = (o) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)); };
  if (u.pathname === '/api/sms/send') { sms.push(b); return out({ code: 'ok' }); }
  if (u.pathname === '/transaction/initialize') { tx.set(b.reference, { amount: Number(b.amount), back: b.callback_url, status: 'abandoned' }); return out({ data: { authorization_url: F + '/pay/' + b.reference, access_code: 'x', reference: b.reference } }); }
  if (u.pathname.startsWith('/pay/')) { const t = tx.get(last); if (u.searchParams.get('ok')) { t.status = 'success'; s.writeHead(302, { location: t.back }); return s.end(); } s.setHeader('content-type', 'text/html'); return s.end(`<h1>Stand-in for the Paystack page</h1><a href="?ok=1">Pay ${t.amount / 100}</a>`); }
  if (u.pathname.startsWith('/transaction/verify/')) { const t = tx.get(last); return out({ data: { id: 1, status: t.status, amount: t.amount, currency: 'NGN' } }); }
  if (u.pathname === '/refund') { if (q.method === 'POST') { refunds.set(b.reference, 'pending'); return out({ data: { status: 'pending' } }); } const r = u.searchParams.get('reference'); return out({ data: [{ reference: r, status: refunds.get(r) }] }); }
  if (u.pathname === '/api/merchant-verify') return out({ code: '000', content: { Customer_Name: 'TESTMETER1' } });
  if (u.pathname === '/api/pay') { bought.push(b); return out(b.serviceID === 'ikeja-electric' ? { code: '000', content: { transactions: { status: 'delivered' } }, token: 'Token : 26362054405982757802', units: '79.9 kWh' } : b.phone === '08011111111' ? { code: '000', content: { transactions: { status: 'delivered' } } } : { code: '016', response_description: 'TRANSACTION FAILED' }); }
  s.statusCode = 404; out({ message: 'no route' });
});
(async () => {
  await new Promise(r => fake.listen(0, r)); F = 'http://127.0.0.1:' + fake.address().port; const PORT = process.env.PROOF_PORT || '18083', base = 'http://127.0.0.1:' + PORT;
  const srv = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env: { PATH: process.env.PATH, STAGE: 'beta', LAUNCH_MODE: 'bills', PORT, PUBLIC_URL: base, HOWFAR_DB: ':memory:', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k', TERMII_BASE_URL: F, PAYMENTS_PROVIDER: 'paystack', PAYSTACK_SECRET_KEY: 'sk_test_x', PAYSTACK_BASE_URL: F, BILLS_PROVIDER: 'vtpass', VTPASS_BASE_URL: F + '/api', VTPASS_API_KEY: 'a', VTPASS_PUBLIC_KEY: 'b', VTPASS_SECRET_KEY: 'c' } });
  process.on('exit', () => srv.kill()); for (let i = 0; i < 60; i++) { if (await fetch(base + '/v1/health').then(r => r.ok, () => 0)) break; await new Promise(r => setTimeout(r, 100)); }
  const browser = await chromium.launch(); let fail = 0; const lines = [], pages = {}; const ok = (n, c, x = '') => { lines.push(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); if (!c) fail++; };
  await Promise.all([['android-3g', { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 1], ['iphone', devices['iPhone 15'], 0]].map(async ([name, opts, slow], n) => {
    const bc = await browser.newContext(opts), page = await bc.newPage(), errs = []; page.setDefaultTimeout(20000); pages[name] = page; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => m.type() === 'error' && errs.push(m.text()));
    if (slow) { const c = await bc.newCDPSession(page); await c.send('Network.enable'); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 51200, uploadThroughput: 51200 }); }
    const shot = async (f) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${name}-${f}.png` }); };
    const num = '0803222000' + n; await page.goto(base + '/app/'); await page.getByLabel('Phone number').last().fill(num); await page.locator('button.btn').first().click(); await page.getByText('Enter the code').waitFor();
    const code = sms.filter(m => m.to.endsWith(num.slice(1))).at(-1).sms.match(/\b\d{6}\b/)[0]; for (let i = 0; i < 6; i++) await page.getByLabel('Digit ' + (i + 1)).fill(code[i]);
    await page.getByText('Buy airtime and pay bills').waitFor(); ok(name + ': signed in straight to buying, no PIN or wallet', !/balance|wallet/i.test(await page.locator('body').innerText()));
    const buy = async (who, amt) => { await page.getByLabel('Phone number').fill(who); await page.getByPlaceholder('Amount in ₦').fill(amt); await page.getByRole('button', { name: 'Continue' }).click(); await page.getByRole('button', { name: /Pay ₦.* with Paystack/ }).waitFor(); };
    await shot('1-buy'); const mine = () => bought.filter(b => b.phone === who); let who = '08011111111';
    const before = bought.length; await buy(who, '500'); await shot('2-order'); ok(name + ': order names the price before paying', /₦500\.00/.test(await page.locator('body').innerText()));
    await page.getByRole('button', { name: /with Paystack/ }).click(); await page.getByRole('link', { name: /^Pay/ }).click(); await page.getByText('Payment received').waitFor(); await page.getByRole('link', { name: 'Back to Howfar' }).click();
    await page.getByText('Delivered', { exact: true }).waitFor(); await shot('3-delivered'); ok(name + ': paid, delivered, seen on the order', true);
    await page.getByRole('button', { name: 'Buy' }).click(); who = '0803999999' + n; await buy(who, '700'); await page.getByRole('button', { name: /with Paystack/ }).click(); await page.getByRole('link', { name: /^Pay/ }).click(); await page.getByRole('link', { name: 'Back to Howfar' }).click();
    await page.getByText('Refunding', { exact: true }).waitFor(); await shot('4-refunding'); ok(name + ': refused purchase refunded to the card or bank, once', mine().length === 1 && /back|way to the card or bank/.test(await page.locator('body').innerText()));
    await page.getByRole('button', { name: 'Buy' }).click(); await page.getByRole('button', { name: 'Electricity' }).click(); await page.getByLabel('Meter number').fill('1111111111111'); await page.getByPlaceholder('Amount in ₦').fill('1000'); await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: /Pay ₦1,100/ }).click(); await page.getByRole('link', { name: /^Pay/ }).click(); await page.getByRole('link', { name: 'Back to Howfar' }).click(); await page.getByText('26362054405982757802').first().waitFor(); await shot('5-token'); ok(name + ': meter token shown', true);
    await page.getByRole('button', { name: 'Orders' }).click(); await page.getByText('Refunding').waitFor(); await shot('6-orders');
    await page.evaluate(() => { location.hash = '#/send'; }); await page.getByText('Buy airtime and pay bills').waitFor(); ok(name + ': wallet screens cannot be opened by address', true);
    await page.getByRole('button', { name: 'Help' }).click(); await page.locator('textarea').waitFor(); await page.getByRole('button', { name: 'Me' }).click(); await page.getByText('Close my account').waitFor(); await shot('7-me');
    ok(name + ': no overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok(name + ': no console errors', !errs.length, errs.join(' | ')); await bc.close();
  }).map((p, i) => p.catch(async e => { const k = ['android-3g', 'iphone'][i]; await pages[k].screenshot({ path: '/tmp/fail-' + PORT + k + '.png' }); ok(k + ': run', false, e.message + ' at ' + pages[k].url()); })));
  console.log(lines.join('\n')); console.log(fail ? fail + ' FAILED' : 'ALL PASS'); await browser.close(); process.exit(fail ? 1 : 0);
})();

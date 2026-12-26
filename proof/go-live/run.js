// Proof for the Paystack + VTpass + Termii go-live PR. Runs the real server (server/index.js) against stand-ins that
// answer in the shapes of each provider's docs. Run: NODE_PATH=$(npm root -g) node proof/go-live/run.js proof/go-live
const http = require('http'), path = require('path'), os = require('os'), fs = require('fs'), crypto = require('crypto');
const { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const OUT = process.argv[2], ROOT = path.resolve(__dirname, '../..');
const sms = [], vt = [], paid = new Map();
const fake = http.createServer(async (q, s) => {
  let raw = ''; for await (const c of q) raw += c; const b = raw ? JSON.parse(raw) : {}; const u = new URL(q.url, 'http://x');
  const out = (o) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)); };
  if (u.pathname === '/api/sms/send') { sms.push(b); return out({ code: 'ok', message: 'Successfully Sent', message_id: '1' }); }
  if (u.pathname === '/api/service-variations') return out({ content: { variations: [{ variation_code: 'x-1gb', name: '1GB 1 day', variation_amount: '350.00', fixedPrice: 'Yes' }] } });
  if (u.pathname === '/api/merchant-verify') return out(b.billersCode === '1111111111111' ? { code: '000', content: { Customer_Name: 'TESTMETER1' } } : { code: '000', content: { error: 'Meter not found' } });
  if (u.pathname === '/api/pay') { vt.push(b);
    if (b.serviceID === 'ikeja-electric') return out({ code: '000', response_description: 'TRANSACTION SUCCESSFUL', content: { transactions: { status: 'delivered' } }, purchased_code: 'Token : 26362054405982757802', token: 'Token : 26362054405982757802', units: '79.9 kWh' });
    return out(b.phone === '08011111111' ? { code: '000', response_description: 'TRANSACTION SUCCESSFUL', content: { transactions: { status: 'delivered' } } } : { code: '016', response_description: 'TRANSACTION FAILED' }); }
  if (u.pathname === '/transaction/initialize') { paid.set(b.reference, Number(b.amount)); return out({ status: true, data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'x', reference: b.reference } }); }
  if (u.pathname.startsWith('/transaction/verify/')) { const r = u.pathname.split('/').pop(); return out({ status: true, data: { id: 1, status: 'success', amount: paid.get(r), currency: 'NGN', channel: 'card' } }); }
  s.statusCode = 404; out({ message: 'no route ' + u.pathname });
});
function boot(env) {
  const p = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env: { PATH: process.env.PATH, ...env } });
  p.log = ''; p.stdout.on('data', d => p.log += d); p.stderr.on('data', d => p.log += d); return p;
}
async function up(base) { for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/v1/health')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); } throw new Error('server did not start'); }
(async () => {
  await new Promise(r => fake.listen(0, r)); const F = 'http://127.0.0.1:' + fake.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-'));
  const common = { TERMII_BASE_URL: F, PAYSTACK_BASE_URL: F, VTPASS_BASE_URL: F + '/api', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k', PAYMENTS_PROVIDER: 'paystack', BILLS_PROVIDER: 'vtpass', VTPASS_API_KEY: 'a', VTPASS_PUBLIC_KEY: 'b', VTPASS_SECRET_KEY: 'c', IDENTITY_HASH_PEPPER: 'p', OPS_TOKEN: 'ops-ops-ops', REQUIRE_DEVICE: '1' };
  const browser = await chromium.launch(); let n = 0, fail = 0;
  const ok = (name, c, extra = '') => { console.log(c ? 'PASS' : 'FAIL', name, extra); if (!c) fail++; };
  const beta = { ...common, STAGE: 'beta', PAYSTACK_SECRET_KEY: 'sk_test_x', PAYSTACK_PUBLIC_KEY: 'pk_test_x', HOWFAR_DB: tmp + '/demo.db', PORT: '18081', PUBLIC_URL: 'http://127.0.0.1:18081' };
  const srv = boot(beta), base = beta.PUBLIC_URL; await up(base);
  for (const [name, opts, slow] of [['android-3g', { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, true], ['iphone', devices['iPhone 15'], false]]) {
    const bc = await browser.newContext(opts); const page = await bc.newPage(); const errs = [];
    page.on('console', m => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', e => { if (!/^The biller declined it/.test(e.message)) errs.push(e.message); });      // that one is the message shown to the customer
    if (slow) { const cdp = await bc.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 51200, uploadThroughput: 51200 }); }
    page.setDefaultTimeout(60000);
    const pin = async () => { const inputs = page.locator('.scrim button, .sheet button'); await page.waitForTimeout(500); for (const d of '2468') { const k = inputs.filter({ hasText: new RegExp('^' + d + '$') }); if (await k.count()) await k.last().click(); else await page.keyboard.type(d); } await page.waitForTimeout(600); };
    await page.goto(base + '/app/');
    await page.getByLabel('Phone number').last().fill('0803111000' + n++);
    await page.locator('button.btn').first().click(); await page.getByText('Enter the code').waitFor();
    ok(name + ': no code shown on screen for a real number', !/123456/.test(await page.locator('body').innerText()));
    await page.screenshot({ path: `${OUT}/${name}-1-code-by-sms.png` });
    const code = sms.at(-1).sms.match(/\b\d{6}\b/)[0];
    await page.getByLabel('Digit 1').fill(code[0]); for (let i = 1; i < 6; i++) await page.getByLabel('Digit ' + (i + 1)).fill(code[i]);
    await page.getByText('Set up your wallet').waitFor(); ok(name + ': signed in with the SMS code', true);
    await page.locator('input[autocomplete=name]').fill('Ada Tester'); await page.getByRole('button', { name: 'Create PIN' }).click(); await pin(); await pin();
    await page.getByText('Wallet ready').waitFor();
    const call = (m, p, body) => page.evaluate(async ([m, p, body]) => { const r = await fetch(p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.hf_token, 'x-howfar-device': localStorage.hf_device }, body: body && JSON.stringify(body) }); return r.json(); }, [m, p, body]);
    const bal = async () => (await call('GET', '/v1/wallets')).wallets[0].balance;
    const c = await call('POST', '/v1/wallets/fund', { currency: 'NGN', amount: 20_000_00, method: 'card' });
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: c.id } }), hook = (sig) => fetch(base + '/v1/callbacks/paystack', { method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': sig }, body: raw }).then(r => r.status);
    ok(name + ': forged Paystack webhook refused', await hook('00') === 401);
    const sig = crypto.createHmac('sha512', 'sk_test_x').update(raw).digest('hex'); await hook(sig); await hook(sig); await page.waitForTimeout(1500); await hook(sig); await page.waitForTimeout(700);
    const b0 = await bal(); ok(name + ': top-up credited once after 3 webhooks', b0 === c.net, b0 / 100);
    const buy = async (who, amount) => { await page.evaluate(() => { location.hash = '#/home'; }); await page.waitForTimeout(300); await page.evaluate(() => { location.hash = '#/bills'; }); await page.getByLabel('Phone number').fill(who); await page.getByPlaceholder('Amount in ₦').fill(String(amount)); await page.getByRole('button', { name: 'Pay', exact: true }).click(); await pin(); };
    await buy('08011111111', 500); await page.getByText('Payment successful').waitFor(); await page.screenshot({ path: `${OUT}/${name}-2-airtime.png` });
    ok(name + ': airtime sent to the number typed', vt.at(-1).phone === '08011111111'); ok(name + ': charged ₦500', await bal() === b0 - 500_00);
    await page.getByRole('button', { name: 'Done' }).click();
    await buy('08039999999', 700); await page.getByText('refunded in full').waitFor(); await page.screenshot({ path: `${OUT}/${name}-3-refused-refunded.png` });
    ok(name + ': refused airtime refunded', await bal() === b0 - 500_00);
    await page.getByRole('button', { name: 'Electricity' }).click(); await page.getByLabel('Meter number').fill('1111111111111'); await page.getByPlaceholder('Amount in ₦').fill('1000'); await page.getByText('TESTMETER1').waitFor({ timeout: 8000 }).catch(() => {});
    await page.getByRole('button', { name: 'Pay', exact: true }).click(); await pin(); await page.getByText('Meter token').waitFor(); await page.screenshot({ path: `${OUT}/${name}-4-meter-token.png` });
    const t = await page.locator('body').innerText(); ok(name + ': token and units shown', /26362054405982757802/.test(t) && /79\.9 kWh(?! kWh)/.test(t));
    ok(name + ': no console errors', errs.length === 0, errs.join(' | ')); await bc.close();
  }
  srv.kill();
  // production
  const prod = { ...common, STAGE: 'production', PAYSTACK_SECRET_KEY: 'sk_live_x', VTPASS_ENV: 'live', SPONSOR_BANK_REF: 'TEST ONLY', HOWFAR_DB: tmp + '/demo.db', PORT: '18082', PUBLIC_URL: 'http://127.0.0.1:18082' };
  const bad = boot(prod); await new Promise(r => bad.on('exit', r)); ok('production refuses the demo database', /demo data/.test(bad.log));
  const { SPONSOR_BANK_REF, ...noBank } = prod; const nb = boot({ ...noBank, HOWFAR_DB: tmp + '/live.db' }); await new Promise(r => nb.on('exit', r)); ok('production still refuses to start without a licence or bank reference', /SPONSOR_BANK_REF/.test(nb.log));
  const live = boot({ ...prod, HOWFAR_DB: tmp + '/live.db' }); await up(prod.PUBLIC_URL);
  const meta = await (await fetch(prod.PUBLIC_URL + '/v1/meta')).json(); ok('production: identity off, not simulated', meta.providers.identity === 'off' && meta.sandbox === false);
  const bc = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 }), page = await bc.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto(prod.PUBLIC_URL + '/app/'); await page.getByLabel('Phone number').last().fill('08031119999'); await page.locator('button.btn').first().click(); await page.getByText('Enter the code').waitFor();
  const code = sms.at(-1).sms.match(/\b\d{6}\b/)[0]; for (let i = 0; i < 6; i++) await page.getByLabel('Digit ' + (i + 1)).fill(code[i]); await page.getByText('Set up your wallet').waitFor();
  await page.evaluate(() => fetch('/v1/me/pin', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.hf_token, 'x-howfar-device': localStorage.hf_device }, body: '{"pin":"2468"}' })); await page.goto(prod.PUBLIC_URL + '/app/#/receive'); await page.reload(); await page.getByText('Not set up').waitFor(); await page.screenshot({ path: `${OUT}/production-receive.png` });
  const txt = await page.locator('body').innerText(); ok('production: no invented account number, no simulator button', !/Simulate|Howfar MFB|\bnull\b|\bfalse\b/.test(txt)); ok('production: no page errors', !errs.length, errs.join('|'));
  live.kill(); await browser.close(); fake.close(); console.log(fail ? fail + ' FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

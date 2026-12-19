// Proof for complaints.md #5. Run: NODE_PATH=$(npm root -g) node proof/complaint-5/run.js proof/complaint-5
const R = require('path').resolve(__dirname, '../../server') + '/';
const { createContext, createServer, loadConfig } = require(R + 'app');
const { seed } = require(R + 'seed');
const { SandboxProvider } = require(R + 'rails');
const { chromium, devices } = require('playwright');
const OUT = process.argv[2];
async function scenario(name, opts, slow) {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), publicUrl: 'http://127.0.0.1' };
  const ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), log: () => {} });
  seed(ctx);
  const server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const dev = 'web_' + 'p'.repeat(28);
  await ctx.core.requestOtp('08000000001'); const token = ctx.core.verifyOtp('08000000001', '123456', {}, dev).token;
  const call = (m, p, body) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'x-howfar-device': dev }, body: body ? JSON.stringify(body) : undefined }).then(r => r.json());
  const amina = ctx.db.one("SELECT * FROM users WHERE phone = '+2348000000001'");
  ctx.products.createCircle(amina, { name: 'Balogun market', contribution: 5_000_00, size: 3, auto_debit: true }, '2580');
  const card = await call('POST', '/v1/cards', { currency: 'NGN' });
  await call('POST', `/v1/sandbox/cards/${card.id}/spend`, { amount: 1_500_00, merchant: 'Jumia' });
  await call('POST', '/v1/transfers', { rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 10_000_00, pin: '2580', beneficiary: { name: 'Ada Obi', country: 'NG', bank_code: '058', account_number: '0123456789' } });
  const browser = await chromium.launch();
  const bc = await browser.newContext(opts);
  await bc.addInitScript(([t, d]) => { localStorage.setItem('hf_token', t); localStorage.setItem('hf_device', d); }, [token, dev]);
  const page = await bc.newPage();
  const errs = []; page.on('console', m => m.type() === 'error' && errs.push(m.text()));
  if (slow) { const cdp = await bc.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 51200, uploadThroughput: 51200 }); }
  const t0 = Date.now();
  await page.goto(base + '/app/#/activity');
  await page.getByText('To Ada Obi').first().click();
  await page.getByText('How you agreed').waitFor({ timeout: 60000 });
  console.log(name, 'history to explained debit in', Date.now() - t0, 'ms');
  await page.screenshot({ path: `${OUT}/${name}-1-transfer-explained.png` });
  await page.evaluate(() => document.querySelector('.scrim')?.click()); await page.waitForTimeout(300);
  await page.getByText('Jumia').first().click();
  await page.getByText('How you agreed').waitFor();
  await page.screenshot({ path: `${OUT}/${name}-2-card-explained.png` });
  await page.getByRole('button', { name: 'Question this' }).click();
  await page.locator('textarea').waitFor({ timeout: 30000 }); console.log(name, 'topic preselected:', await page.locator('select').inputValue());
  await page.locator('textarea').fill('I do not remember paying Jumia');
  await page.getByText('Send to Howfar Support').click();
  await page.getByText(/HF-\d{6}/).first().waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/${name}-3-questioned.png` });
  await page.goto(base + '/app/#/consents'); await page.reload();
  await page.getByText('Ajo: Balogun market').waitFor({ timeout: 60000 }); await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${name}-4-automatic-payments.png` });
  const kase = ctx.db.one("SELECT ref_kind, topic FROM support_cases ORDER BY created_at DESC LIMIT 1");
  console.log(name, 'case', JSON.stringify(kase), 'console errors', errs.length, errs.join(' | '));
  await browser.close(); server.close();
}
(async () => {
  await scenario('android-360x800-3g', { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true);
  await scenario('iphone', { ...devices['iPhone 15'] }, false);
})().catch(e => { console.error(e); process.exit(1); });

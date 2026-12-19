const R = require('path').resolve(__dirname, '../../server') + '/';
const { createContext, createServer, loadConfig } = require(R + 'app');
const { seed } = require(R + 'seed');
const { SandboxProvider } = require(R + 'rails');
const { chromium, devices } = require('playwright');
const OUT = process.argv[2], SELFIE = process.argv[3] || require('path').join(__dirname, 'selfie.png');
async function scenario(name, opts, slow) {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), publicUrl: 'http://127.0.0.1' };
  const ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), log: () => {} });
  const sms = []; ctx.notifier = { name: 'spy', async sendOtp() {}, async sendText(to, text) { sms.push(text); } };
  seed(ctx);
  const server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const amina = ctx.db.one("SELECT * FROM users WHERE phone = '+2348000000001'");
  // Old phone: signed in, NIN + selfie linked. Then it is "lost".
  await ctx.core.requestOtp('08000000001'); const old = ctx.core.verifyOtp('08000000001', '123456', {}, 'and_oldphone_' + 'o'.repeat(12));
  await ctx.core.verifyIdentity(amina, { type: 'nin', value: '12345678901', first_name: 'Amina', last_name: 'Olawale' });
  const browser = await chromium.launch();
  const bc = await browser.newContext(opts); const page = await bc.newPage();
  const errs = []; page.on('console', m => m.type() === 'error' && errs.push(m.text()));
  if (slow) { const cdp = await bc.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 51200, uploadThroughput: 51200 }); }
  const t0 = Date.now();
  await page.goto(base + '/app/');
  await page.getByLabel('Phone number').fill('08000000001');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Digit 1').waitFor({ timeout: 60000 });
  await page.getByLabel('Digit 1').pressSequentially('123456');
  await page.locator('.sheet').waitFor({ timeout: 60000 });
  console.log(name, 'signed in on new phone, confirm sheet open after', Date.now() - t0, 'ms');
  await page.screenshot({ path: `${OUT}/${name}-1-confirm-sheet.png` });
  await page.evaluate(() => document.querySelector('.scrim')?.click()); await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/${name}-2-home-new-phone.png` });
  await page.getByText(/New phone: up to/).click();
  await page.getByLabel('BVN or NIN').fill('12345678901');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Take a live selfie' }).click()]);
  await fc.setFiles(SELFIE);
  await page.getByText('Selfie added').waitFor();
  await page.getByText('Check and confirm').click();
  for (const k of '2580') await page.getByRole('button', { name: k, exact: true }).click();
  await page.getByText(/Full limits are back/).waitFor({ timeout: 60000 });
  console.log(name, 'full limits back after', Date.now() - t0, 'ms total (automated typing)');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/${name}-3-confirmed.png` });
  const oldOk = ctx.core.authenticate(old.token, 'and_oldphone_' + 'o'.repeat(12));
  console.log(name, 'old phone signed out:', !oldOk, '| sms:', sms[0], '| console errors', errs.length, errs.join(' | '));
  await browser.close(); server.close();
}
(async () => {
  await scenario('android-360x800-3g', { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true);
  await scenario('iphone', { ...devices['iPhone 15'] }, false);
})().catch(e => { console.error(e); process.exit(1); });

const R = require('path').resolve(__dirname, '../../server') + '/';
const { createContext, createServer, loadConfig } = require(R + 'app');
const { seed } = require(R + 'seed');
const { SandboxProvider } = require(R + 'rails');
const { chromium, devices } = require('playwright');
const OUT = process.argv[2];
async function scenario(name, browserCtxOpts, slow) {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), publicUrl: 'http://127.0.0.1' };
  const ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), log: () => {} });
  seed(ctx);
  const server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const amina = ctx.db.one("SELECT * FROM users WHERE phone = '+2348000000001'");
  ctx.ledger.post({ type: 'SEED', userId: amina.id, entries: [
    { account: ctx.ledger.sys('settlement:SANDBOX', 'NGN'), dir: 'D', amount: 1_500_000_00, currency: 'NGN' },
    { account: ctx.ledger.wallet(amina.id, 'NGN'), dir: 'C', amount: 1_500_000_00, currency: 'NGN' }] });
  await ctx.core.requestOtp('08000000001'); ctx.core.verifyOtp('08000000001', '123456', {}, 'and_oldphone_' + 'o'.repeat(12));
  await ctx.core.verifyIdentity(amina, { type: 'nin', value: '12345678901', first_name: 'Amina', last_name: 'Olawale' });
  const dev = 'web_' + 'n'.repeat(28);
  await ctx.core.requestOtp('08000000001'); const token = ctx.core.verifyOtp('08000000001', '123456', {}, dev).token;
  const tr = await (await fetch(base + '/v1/transfers', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'x-howfar-device': dev },
    body: JSON.stringify({ rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 900_000_00, pin: '2580', beneficiary: { name: 'Kola Ade', country: 'NG', bank_code: '058', account_number: '0123451111' } }) })).json();
  console.log(name, 'transfer', tr.status, tr.hold && tr.hold.reason);
  const browser = await chromium.launch();
  const bc = await browser.newContext(browserCtxOpts);
  const page = await bc.newPage();
  const errs = []; page.on('console', m => m.type() === 'error' && errs.push(m.text()));
  if (slow) { const cdp = await bc.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 51200, uploadThroughput: 51200 }); }
  await bc.addInitScript(([t, d]) => { localStorage.setItem('hf_token', t); localStorage.setItem('hf_device', d); }, [token, dev]);
  let t0 = Date.now();
  await page.goto(base + '/app/#/home');
  try { await page.getByText('held for a check').first().waitFor({ timeout: 60000 }); } catch (e) { await page.screenshot({ path: require('path').join(__dirname, 'fail.png') }); console.log(errs, await page.evaluate(() => document.body.innerText.slice(0, 500))); throw e; }
  console.log(name, 'home with hold banner in', Date.now() - t0, 'ms');
  await page.screenshot({ path: `${OUT}/${name}-1-home-hold.png` });
  await page.getByText('held for a check').first().click();
  await page.getByText("Confirm it's me").waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/${name}-2-transfer-hold.png`, fullPage: true });
  await page.getByText("Confirm it's me").click();
  await page.getByLabel('BVN or NIN').fill('12345678901');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Take a live selfie' }).click()]);
  await fc.setFiles(require('path').join(__dirname, 'selfie.png'));
  await page.getByText('Selfie added').waitFor();
  await page.screenshot({ path: `${OUT}/${name}-3-confirm-sheet.png` });
  await page.getByText('Check and release').click();
  for (const k of '2580') await page.getByRole('button', { name: k, exact: true }).click();
  t0 = Date.now();
  await page.getByText('it is you').waitFor({ timeout: 30000 });
  console.log(name, 'released in', Date.now() - t0, 'ms');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/${name}-4-released.png`, fullPage: true });
  const after = ctx.db.one('SELECT status FROM transfers WHERE id = ?', tr.id).status, hold = ctx.db.one('SELECT status, decided_by FROM holds WHERE ref_id = ?', tr.id);
  console.log(name, 'transfer now', after, 'hold', hold.status, hold.decided_by.replace(/self:.*/, 'self:<user>'), 'console errors', errs.length, errs.join(' | '));
  await browser.close(); server.close();
}
(async () => {
  await scenario('android-360x800-3g', { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true);
  await scenario('iphone', { ...devices['iPhone 15'] }, false);
})().catch(e => { console.error(e); process.exit(1); });

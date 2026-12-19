const R = require('path').resolve(__dirname, '../../server') + '/';
const { createContext, createServer, loadConfig } = require(R + 'app');
const { seed } = require(R + 'seed');
const { SandboxProvider } = require(R + 'rails');
const { chromium } = require('playwright');
const OUT = process.argv[2];
(async () => {
  const config = { ...loadConfig({ STAGE: 'sandbox' }), publicUrl: 'http://127.0.0.1', opsToken: 'proof-ops-token-0123456789' };
  const ctx = createContext({ config, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), log: () => {} });
  seed(ctx);
  const server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const amina = ctx.db.one("SELECT * FROM users WHERE phone = '+2348000000001'");
  ctx.ledger.post({ type: 'SEED', userId: amina.id, entries: [
    { account: ctx.ledger.sys('settlement:SANDBOX', 'NGN'), dir: 'D', amount: 1_500_000_00, currency: 'NGN' },
    { account: ctx.ledger.wallet(amina.id, 'NGN'), dir: 'C', amount: 1_500_000_00, currency: 'NGN' }] });
  await ctx.core.requestOtp('08000000001'); ctx.core.verifyOtp('08000000001', '123456', {}, 'and_oldphone_' + 'o'.repeat(12));
  const dev = 'web_' + 'n'.repeat(28);
  await ctx.core.requestOtp('08000000001'); const token = ctx.core.verifyOtp('08000000001', '123456', {}, dev).token;
  const tr = await (await fetch(base + '/v1/transfers', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'x-howfar-device': dev },
    body: JSON.stringify({ rail: 'NIP', source_currency: 'NGN', dest_currency: 'NGN', amount: 900_000_00, pin: '2580', beneficiary: { name: 'Kola Ade', country: 'NG', bank_code: '058', account_number: '0123451111' } }) })).json();
  console.log('transfer', tr.status);
  const browser = await chromium.launch();
  for (const [name, vp] of [['phone-360x800', { width: 360, height: 800 }], ['laptop', { width: 1280, height: 860 }]]) {
    const page = await (await browser.newContext({ viewport: vp, deviceScaleFactor: 2 })).newPage();
    const errs = []; page.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await page.goto(base + '/staff/');
    await page.getByPlaceholder('Your first name').fill('Bisi');
    await page.getByPlaceholder('Ops token').fill(config.opsToken);
    await page.getByText('Open the queue').click();
    await page.getByText(/Held money \(1\)/).click();
    await page.getByText(/Amina Olawale/).first().click();
    await page.getByText(/risk score/).waitFor();
    await page.screenshot({ path: `${OUT}/${name}-1-hold.png`, fullPage: true });
    if (name === 'laptop') {
      await page.getByRole('button', { name: 'Decline', exact: true }).click();
      console.log('decline without note blocked:', await page.getByText('Write why you are declining first').isVisible());
      await page.getByRole('button', { name: 'Release', exact: true }).click();
      await page.screenshot({ path: `${OUT}/${name}-2-confirm.png`, fullPage: true });
      await page.getByRole('button', { name: /Yes, send/ }).click();
      await page.getByText(/Decided by Bisi/).waitFor();
      await page.screenshot({ path: `${OUT}/${name}-3-released.png`, fullPage: true });
      console.log('transfer now', ctx.db.one('SELECT status FROM transfers WHERE id = ?', tr.id).status, 'hold', ctx.db.one('SELECT status, decided_by FROM holds WHERE ref_id = ?', tr.id));
    }
    console.log(name, 'console errors', errs.length, errs.join(' | '));
  }
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });

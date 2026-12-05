'use strict';
// Sandbox demo data. Runs only on an empty database and never in production.
function seed(ctx) {
  const { db, core, ledger, gateway } = ctx;
  if (!ctx.config.sandbox || db.one('SELECT COUNT(*) c FROM users').c > 0) return null;
  const credit = (u, ccy, amount) => ledger.post({ type: 'SEED', userId: u.id, entries: [
    { account: ledger.sys('settlement:SANDBOX', ccy), dir: 'D', amount, currency: ccy },
    { account: ledger.wallet(u.id, ccy), dir: 'C', amount, currency: ccy }] });

  const amina = core.createUser({ phone: '+2348000000001', email: 'amina@example.com', name: 'Amina Olawale', handle: 'amina', tier: 3 });
  db.run("UPDATE users SET kyc_status = 'verified' WHERE id = ?", amina.id);
  core.setPin(amina, '2580');
  credit(amina, 'NGN', 148_250_75); credit(amina, 'USD', 420_00); credit(amina, 'GBP', 150_00);

  const blessing = core.createUser({ phone: '+2348000000002', name: 'Blessing Okafor', handle: 'blessing', tier: 2 });
  db.run("UPDATE users SET kyc_status = 'verified' WHERE id = ?", blessing.id);
  core.setPin(blessing, '2580');
  credit(blessing, 'NGN', 52_000_00);

  const kola = core.createUser({ phone: '+2348000000003', name: 'Kola Adeyemi', handle: 'kolakicks', tier: 3 });
  core.setPin(kola, '2580');
  const biz = gateway.createMerchant(db.one('SELECT * FROM users WHERE id = ?', kola.id), { name: "Kola's Kicks", settlement_currency: 'NGN', auto_convert: true });
  gateway.createLink(db.one('SELECT * FROM merchants WHERE id = ?', biz.merchant.id), { title: 'Air Kola sneakers', amount: 45_000_00, currency: 'NGN' });
  gateway.createLink(db.one('SELECT * FROM merchants WHERE id = ?', biz.merchant.id), { title: 'Limited drop (international)', amount: 89_00, currency: 'USD' });
  const nkechi = core.createUser({ phone: '+2348000000004', name: 'Nkechi Eze', handle: 'nkechipos', tier: 3 });
  core.setPin(nkechi, '2580');
  credit(nkechi, 'NGN', 500_000_00);
  ctx.products.createAgent(db.one('SELECT * FROM users WHERE id = ?', nkechi.id), { business_name: 'Mama Nkechi POS', address: '12 Allen Avenue, Ikeja, Lagos', lat: 6.6018, lng: 3.3515 });
  db.run("UPDATE agents SET level = 'STANDARD' WHERE user_id = ?", nkechi.id);
  return { secret_key: biz.secret_key, publishable_key: biz.publishable_key, webhook_secret: biz.webhook_secret };
}
module.exports = { seed };

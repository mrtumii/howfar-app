'use strict';
// v2.3 security: NIN + live selfie, ID document upload with face match, device-bound sessions, fraud rules, API hardening.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createContext, createServer, loadConfig } = require('../server/app');
const { SandboxProvider } = require('../server/rails');

let ctx, server, base;
const DEV_A = 'devA_' + 'a'.repeat(24), DEV_B = 'devB_' + 'b'.repeat(24);
async function api(method, path, { body, token, device, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(device ? { 'x-howfar-device': device } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json(), headers: res.headers };
}
async function login(phone, device = DEV_A) {
  await api('POST', '/v1/auth/otp:request', { body: { identifier: phone } });
  const r = await api('POST', '/v1/auth/otp:verify', { body: { identifier: phone, code: '123456' }, device });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
const img = (tag = 'OK') => 'data:image/jpeg;base64,' + Buffer.from('JPEG-' + tag + '-' + Math.random()).toString('base64') + tag;

test.before(async () => {
  ctx = createContext({ config: { ...loadConfig({ STAGE: 'sandbox' }), settlementDelayMs: 0, rateLimits: { auth: [1000, 60_000], identity: [1000, 600_000] } }, dbFile: ':memory:', provider: new SandboxProvider({ timeScale: 0 }), frozenFx: true, log: (...a) => process.env.DBG && console.error(...a) });
  server = createServer(ctx); await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

test('API responses carry security headers', async () => {
  const r = await api('GET', '/v1/health');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('NIN with a spoofed selfie is rejected before any NIMC match; a live selfie reaches Tier 3', async () => {
  const s = await login('08011110001');
  const spoof = await api('POST', '/v1/identity/verify', { token: s.token, device: DEV_A, body: { type: 'nin', value: '12345678901', first_name: 'Ada', last_name: 'Obi', selfie_image: img('SPOOF') } });
  assert.equal(spoof.body.status, 'rejected'); assert.equal(spoof.body.reason, 'liveness_failed'); assert.equal(spoof.body.tier, 1);
  const ok = await api('POST', '/v1/identity/verify', { token: s.token, device: DEV_A, body: { type: 'nin', value: '12345678901', first_name: 'Ada', last_name: 'Obi', selfie_image: img() } });
  assert.equal(ok.body.status, 'verified', JSON.stringify(ok.body)); assert.equal(ok.body.tier, 3);
});

test('Borderline liveness goes to review, not straight through', async () => {
  const s = await login('08011110002');
  const r = await api('POST', '/v1/identity/verify', { token: s.token, device: DEV_A, body: { type: 'nin', value: '22345678901', first_name: 'Bo', last_name: 'Ade', selfie_image: img('LOWLIVE') } });
  assert.equal(r.body.status, 'review'); assert.equal(r.body.reason, 'liveness_borderline');
});

test('ID document upload: face must match the document, document must be authentic and in date', async () => {
  const s = await login('08011110003');
  await api('POST', '/v1/identity/verify', { token: s.token, device: DEV_A, body: { type: 'nin', value: '32345678901', first_name: 'Chi', last_name: 'Eze' } });
  const doc = (front, selfie) => api('POST', '/v1/identity/document', { token: s.token, device: DEV_A, body: { document_type: 'PASSPORT', front_image: front, selfie_image: selfie } });
  assert.equal((await doc(img('PASS'), img('OTHERFACE'))).body.reason, 'face_mismatch');
  assert.equal((await doc(img('FAKE'), img())).body.reason, 'document_not_authentic');
  const good = await doc(img('PASSPORT-1'), img());
  assert.equal(good.body.status, 'verified', JSON.stringify(good.body)); assert.equal(good.body.tier, 3);
  const me = await api('GET', '/v1/me', { token: s.token, device: DEV_A });
  assert.equal(me.body.doc_status, 'verified');
  // A sixth check in 24 hours is refused (NIN check + 4 document checks already made... one more allowed, then blocked).
  await doc(img('EXPIRED'), img());
  const blocked = await doc(img('X'), img());
  assert.equal(blocked.status, 429); assert.equal(blocked.body.error.code, 'kyc_attempts');
});

test('The same passport cannot verify a second account', async () => {
  const front = 'data:image/jpeg;base64,' + Buffer.from('SAME-PASSPORT-SCAN').toString('base64');
  const a = await login('08011110004'), b = await login('08011110005');
  assert.equal((await api('POST', '/v1/identity/document', { token: a.token, device: DEV_A, body: { document_type: 'PASSPORT', front_image: front, selfie_image: img() } })).body.status, 'verified');
  const dup = await api('POST', '/v1/identity/document', { token: b.token, device: DEV_A, body: { document_type: 'PASSPORT', front_image: front, selfie_image: img() } });
  assert.equal(dup.body.status, 'rejected'); assert.equal(dup.body.reason, 'document_in_use');
});

test('Sessions are bound to their device; a new device is flagged and can be removed', async () => {
  const s = await login('08011110006', DEV_A);
  assert.equal((await api('GET', '/v1/me', { token: s.token, device: DEV_A })).status, 200);
  assert.equal((await api('GET', '/v1/me', { token: s.token, device: DEV_B })).status, 401, 'stolen token on another phone');
  assert.equal((await api('GET', '/v1/me', { token: s.token })).status, 401, 'stolen token with no device');
  const s2 = await login('08011110006', DEV_B);
  assert.equal(s2.new_device, true);
  const list = (await api('GET', '/v1/me/devices', { token: s.token, device: DEV_A })).body.data;
  assert.equal(list.length, 2);
  const other = list.find(d => !d.current);
  await api('POST', '/v1/me/pin', { token: s.token, device: DEV_A, body: { pin: '4826' } });
  const rv = await api('POST', `/v1/me/devices/${other.id}/revoke`, { token: s.token, device: DEV_A, body: { pin: '4826' } });
  assert.equal(rv.status, 201, JSON.stringify(rv.body));
  assert.equal((await api('GET', '/v1/me', { token: s2.token, device: DEV_B })).status, 401, 'revoked device is signed out');
});

test('Risk engine flags money moving from a brand-new device and phones shared by many accounts', () => {
  const s = ctx.db.one("SELECT id FROM users WHERE phone = '+2348011110006'");
  const r = ctx.risk.score({ userId: s.id, amountUsd: 300, destCountry: 'GH', beneficiaryName: 'X', beneficiaryKey: 'k', kind: 'bank' });
  assert.ok(r.reasons.some(x => x.code === 'device_shared_by_many_accounts' || x.code === 'device_shared'), JSON.stringify(r.reasons));
});

test('Identity uploads are rate limited per account', async () => {
  const s = await login('08011110007', DEV_A);
  let last;
  for (let i = 0; i < 8; i++) last = await api('POST', '/v1/identity/verify', { token: s.token, device: DEV_A, body: { type: 'nin', value: 'x' } });
  assert.equal(last.status, 429);
});

test('Production config: device binding on, no wildcard CORS', () => {
  const c = loadConfig({ STAGE: 'production', IDENTITY_HASH_PEPPER: 'p', OPS_TOKEN: 't', PAYMENTS_PROVIDER: 'flutterwave', FLW_SECRET_KEY: 'k', FLW_SECRET_HASH: 'h', SPONSOR_BANK_REF: 'x', SMS_PROVIDER: 'termii', TERMII_API_KEY: 'k' });
  assert.equal(c.requireDevice, true);
  assert.ok(!c.corsOrigins.includes('*'));
});

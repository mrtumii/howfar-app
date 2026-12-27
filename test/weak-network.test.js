'use strict';
// The app on a bad line: a lost reply never moves money twice, never blocks the next try, and is never called "nothing sent".
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), http = require('node:http'), zlib = require('node:zlib');
const { shellHash, stamped } = require('../scripts/stamp-shell');
const { createContext, createServer, loadConfig } = require('../server/app');
const WEB = path.join(__dirname, '..', 'web');

function app(fetch) {
  const events = [], mem = new Map(), ls = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
  const box = { localStorage: ls, crypto, fetch, AbortController, setTimeout, clearTimeout, Event, CustomEvent, navigator: { onLine: true }, dispatchEvent: e => events.push(e) }; box.window = box;
  vm.runInNewContext(fs.readFileSync(path.join(WEB, 'lib.js'), 'utf8'), box);
  return { ...box.HF, events, box };
}
const reply = (status, o) => new Response(JSON.stringify(o), { status });
const drop = () => { throw new TypeError('Failed to fetch'); };

test('lost reply: the same details keep one key, changed details get a new one, an answer retires it', async () => {
  const keys = []; let next = drop; const HF = app(async (u, i) => { keys.push(i.headers['idempotency-key']); return next(); });
  const form = {}, send = (amount, pin) => HF.api('POST', '/v1/p2p', { amount, pin }, { idem: form });
  const e = await send(500, '1111').catch(x => x); assert.equal(e.code, 'offline'); assert.doesNotMatch(e.message, /nothing was sent/i); assert.match(e.message, /not be done twice/);
  await send(500, '2222').catch(() => {}); assert.equal(keys[1], keys[0], 'the PIN is not part of what is being bought');
  await send(700).catch(() => {}); assert.notEqual(keys[2], keys[0]);
  next = () => reply(502, {}); await send(700).catch(() => {}); assert.equal(keys[3], keys[2], 'a gateway error leaves the outcome open');
  next = () => reply(201, { ok: 1 }); await send(700); assert.equal(keys[4], keys[2]);
  await send(700); assert.notEqual(keys[5], keys[4], 'buying the same thing again on purpose is a new purchase');
  next = () => reply(503, { error: { code: 'provider_unavailable', message: 'x' } }); await send(900).catch(() => {}); await send(900).catch(() => {}); assert.notEqual(keys[7], keys[6], 'a clear no is not repeated');
});

test('one-tap actions are protected the same way, and a double tap shares one key', async () => {
  const keys = []; let next = drop; const HF = app(async (u, i) => { keys.push(i.headers['idempotency-key']); return next(); });
  const tap = () => HF.api('POST', '/v1/business/withdraw', { amount: 1 }, { idem: true });
  await tap().catch(() => {}); next = () => reply(201, {}); await Promise.all([tap(), tap()]); assert.equal(new Set(keys).size, 1); await tap(); assert.equal(new Set(keys).size, 2);
});

test('silent line: the app gives up, reads are tried twice, offline is only "nothing sent" when nothing left the phone', async () => {
  let n = 0; let HF = app((u, i) => new Promise((ok, no) => { n++; i.signal.addEventListener('abort', () => no(new Error('aborted'))); }));
  await assert.rejects(HF.api('GET', '/v1/me', null, { wait: 30 }), /No connection/); assert.equal(n, 1); assert.equal(HF.events.at(-1).detail, false);
  n = 0; HF = app(async () => (++n === 1 ? drop() : reply(200, { a: 1 }))); assert.equal((await HF.api('GET', '/v1/me')).a, 1); assert.equal(n, 2);
  n = 0; HF.box.navigator.onLine = false; await assert.rejects(HF.api('POST', '/v1/p2p', {}), /Nothing was sent/); assert.equal(n, 0);
});

test('an expired sign-in is announced once; a wrong PIN is not mistaken for it', async () => {
  let code = 'unauthorized'; const HF = app(async () => reply(401, { error: { code, message: 'x' } })), out = () => HF.events.filter(e => e.type === 'hf:signedout').length;
  HF.token.set('t'); await HF.api('GET', '/v1/me').catch(() => {}); assert.equal(out(), 1); code = 'wrong_pin'; await HF.api('POST', '/v1/p2p', {}).catch(() => {}); assert.equal(out(), 1);
});

test('the offline copy of the app carries the hash of its files, so phones always fetch a new version', () => {
  assert.equal(stamped(WEB), shellHash(WEB), 'web/ changed: run node scripts/stamp-shell.js');
});

test('files and lists travel compressed, unchanged files are not sent again, sign-in replies are not compressed', async () => {
  const ctx = createContext({ config: loadConfig({}), dbFile: ':memory:', log: () => {} }), server = createServer(ctx); await new Promise(r => server.listen(0, r));
  const get = (p, headers = {}, method = 'GET', body) => new Promise((ok, no) => http.request({ port: server.address().port, path: p, method, headers }, r => { const b = []; r.on('data', c => b.push(c)); r.on('end', () => ok({ status: r.statusCode, h: r.headers, b: Buffer.concat(b) })); }).on('error', no).end(body));
  try {
    const raw = fs.readFileSync(path.join(WEB, 'app.js')), br = await get('/app/app.js', { 'accept-encoding': 'gzip, br' }), gz = await get('/app/app.js', { 'accept-encoding': 'gzip' }), plain = await get('/app/app.js');
    assert.equal(br.h['content-encoding'], 'br'); assert.deepEqual(zlib.brotliDecompressSync(br.b), raw); assert.deepEqual(zlib.gunzipSync(gz.b), raw); assert.deepEqual(plain.b, raw); assert.equal(plain.h['content-encoding'], undefined); assert.ok(br.b.length < raw.length / 3);
    const again = await get('/app/app.js', { 'if-none-match': br.h.etag }); assert.equal(again.status, 304); assert.equal(again.b.length, 0);
    const font = await get('/app/fonts/inter-a.woff2', { 'accept-encoding': 'gzip, br' }); assert.equal(font.h['content-type'], 'font/woff2'); assert.equal(font.h['content-encoding'], undefined);
    const meta = await get('/v1/meta', { 'accept-encoding': 'gzip' }); assert.equal(meta.h['content-encoding'], 'gzip'); assert.equal(meta.h['cache-control'], 'no-store'); assert.ok(JSON.parse(zlib.gunzipSync(meta.b)).currencies.NGN);
    const otp = await get('/v1/auth/otp:request', { 'accept-encoding': 'gzip', 'content-type': 'application/json' }, 'POST', '{"identifier":"08000000001"}'); assert.equal(otp.h['content-encoding'], undefined);
    assert.equal((await get('/app/..%2f..%2fserver/app.js')).status, 403);
  } finally { server.close(); }
});

'use strict';
// The website (site/) must say what the app actually does, and nothing the app or the law can't back up.
// AGENTS.md "Licences and claims" + complaints.md #1-#5, as told on howfar.com.ng.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../server/app');

const SITE = path.join(__dirname, '..', 'site');
const WEB = path.join(__dirname, '..', 'web');
const pages = fs.readdirSync(SITE).filter(f => f.endsWith('.html'));
const read = f => fs.readFileSync(path.join(SITE, f), 'utf8');
const text = html => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const cfg = loadConfig({ STAGE: 'sandbox' });

test('no page claims a licence, a bank, insurance or NIMC approval', () => {
  const banned = [/\b(is|are|fully) (CBN[- ])?licen[cs]ed\b/i, /\blicen[cs]ed by\b/i, /\bregulated by the CBN\b/i, /\bHowfar is a bank\b/i,
    /\bNDIC[- ]insured\b/i, /\binsured by\b/i, /\bNIMC[- ]approved\b/i, /\bapproved by NIMC\b/i];
  for (const f of pages) for (const re of banned) assert.doesNotMatch(text(read(f)), re, `${f} matches ${re}`);
});

test('every page uses the real logo, not the old H square', () => {
  for (const f of pages) {
    const html = read(f);
    assert.doesNotMatch(html, /<i>H<\/i>/, `${f} still has the old H square`);
    assert.match(html, /class="brand"[^>]*>\s*<img src="\/icon\.svg"/, `${f} header has no logo mark`);
  }
  assert.ok(fs.existsSync(path.join(WEB, 'icon.svg')));
});

test('every page has a canonical www URL and a description', () => {
  for (const f of pages.filter(p => p !== '404.html')) {
    const html = read(f);
    const slug = f === 'index.html' ? '' : f.replace('.html', '');
    assert.match(html, new RegExp(`<link rel="canonical" href="https://www\\.howfar\\.com\\.ng/${slug}">`), `${f} canonical`);
    assert.match(html, /<meta name="description" content="[^"]{40,}">/, `${f} description`);
  }
});

test('every internal link points at something that exists', () => {
  const known = new Set(['/', '/app/']);
  for (const f of pages) {
    for (const [, href] of read(f).matchAll(/href="(\/[^"#?]*)/g)) {
      if (known.has(href) || href.startsWith('/app/')) continue;
      const name = href.replace(/^\//, '');
      const ok = fs.existsSync(path.join(SITE, name)) || fs.existsSync(path.join(SITE, name + '.html')) || fs.existsSync(path.join(WEB, name));
      assert.ok(ok, `${f} links to ${href}, which does not exist`);
    }
  }
});

test('help page promises the same reply times the app commits to (complaint 1)', () => {
  const t = text(read('support.html'));
  const hours = ms => ms / 3_600_000;
  assert.match(t, new RegExp(`within ${hours(cfg.supportReplyMoneyMs)} hours`, "i"), 'money problems reply time');
  assert.match(t, new RegExp(`within ${hours(cfg.supportReplyOtherMs)} hours`, "i"), 'other problems reply time');
  assert.match(t, /case number/i);
  assert.doesNotMatch(t, /one business day/i, 'old promise the app no longer makes');
});

test('home page tells the five fixes the app now makes, with the app\'s own numbers', () => {
  const t = text(read('index.html'));
  assert.match(t, /Delivered/); assert.match(t, /session ID/i);                       // 2
  assert.match(t, /case number/i);                                                    // 1
  assert.match(t, new RegExp(`within ${cfg.holdDecideMs / 60_000} minutes`));         // 3
  const limit = '₦' + (cfg.newPhoneLimitNgn / 100).toLocaleString('en-NG');
  assert.ok(t.includes(limit), `new phone limit ${limit}`);                           // 4
  assert.match(t, /without your PIN/i);                                               // 5
});

test('every product on the home page shows its status', () => {
  const html = read('index.html');
  const cards = [...html.matchAll(/<div class="card feature">([\s\S]*?)<\/div>\s*(?=<div class="card feature">|<\/div>)/g)];
  assert.ok(cards.length >= 6, 'feature cards found');
  for (const [, c] of cards) assert.match(c, /class="status (beta|soon)"/, 'card without a status badge: ' + text(c).slice(0, 60));
  assert.match(text(html), /no real money moves/i, 'beta banner');
});

test('live rates never sit on "Loading" forever', () => {
  const js = fs.readFileSync(path.join(SITE, 'site.js'), 'utf8');
  assert.match(js, /AbortController|setTimeout/, 'rates fetch has a timeout');
});

test('site and app link to the same official social accounts, and only confirmed handles', () => {
  const app = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  for (const url of ['https://x.com/howfarpay', 'https://instagram.com/howfarpay']) {
    for (const f of pages) assert.ok(read(f).includes(`href="${url}"`), `${f} footer has no ${url}`);
    assert.ok(app.includes(url), `app profile has no ${url}`);
  }
  for (const src of [...pages.map(read), app]) assert.doesNotMatch(src, /facebook\.com\/|tiktok\.com|linkedin\.com\/company/i, 'unconfirmed social link');
});

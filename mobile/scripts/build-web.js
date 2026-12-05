'use strict';
// Copies the web app into www/ for the native shells and points it at the production API.
// HOWFAR_API_BASE must be an https URL; the native app holds no provider keys, only this address.
const fs = require('node:fs'), path = require('node:path');
const api = process.env.HOWFAR_API_BASE || '';
if (!/^https:\/\/[^/]+/.test(api)) { console.error('Set HOWFAR_API_BASE=https://api.your-domain (the Howfar server the app talks to).'); process.exit(1); }
const src = path.join(__dirname, '..', '..', 'web'), out = path.join(__dirname, '..', 'www');
fs.rmSync(out, { recursive: true, force: true }); fs.cpSync(src, out, { recursive: true });
fs.rmSync(path.join(out, 'sw.js'), { force: true });
fs.writeFileSync(path.join(out, 'config.js'), `window.HOWFAR_CONFIG = ${JSON.stringify({ apiBase: api.replace(/\/$/, ''), native: true })};\n`);
// Native WebViews ignore server CSP headers, so ship an equivalent meta CSP restricted to the API host.
for (const f of ['index.html', 'checkout.html', 'pay.html', 'return.html']) {
  const p = path.join(out, f); let html = fs.readFileSync(p, 'utf8');
  const csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src ${new URL(api).origin}; base-uri 'none'`;
  html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  // Capacitor bridge (injected natively) + plugins used: Browser for hosted payment pages.
  fs.writeFileSync(p, html.replace(/src="\//g, 'src="./').replace(/href="\//g, 'href="./'));
}
console.log('www/ built for', api);

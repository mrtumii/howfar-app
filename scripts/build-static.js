'use strict';
// Builds the website + web app as static files for any CDN host (Netlify, Cloudflare Pages, S3).
// Same source as the native apps: web/ is the app, site/ is the marketing website.
//   HOWFAR_API_BASE=https://api.howfar.com.ng node scripts/build-static.js   -> dist/
// Layout: /            website pages (site/)
//         /app/        web app (web/), identical to what ships inside the iOS/Android apps
//         /checkout.html, /pay.html, /return.html   hosted payment pages for merchants and provider redirects
const fs = require('node:fs'), path = require('node:path');
const api = (process.env.HOWFAR_API_BASE || '').replace(/\/$/, '');
if (!/^https:\/\/[^/]+$/.test(api)) { console.error('Set HOWFAR_API_BASE=https://api.your-domain (no trailing path).'); process.exit(1); }
const root = path.join(__dirname, '..'), out = path.join(root, 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'web'), out, { recursive: true });               // checkout pages + shared assets at the root
fs.rmSync(path.join(out, 'index.html')); fs.rmSync(path.join(out, 'sw.js')); fs.rmSync(path.join(out, 'manifest.webmanifest'));
fs.cpSync(path.join(root, 'site'), out, { recursive: true });              // website pages win at the root
fs.cpSync(path.join(root, 'web'), path.join(out, 'app'), { recursive: true });
const cfg = (extra) => `window.HOWFAR_CONFIG = ${JSON.stringify({ apiBase: api, ...extra })};\n`;
fs.writeFileSync(path.join(out, 'config.js'), cfg({ appPath: '/app/' }));
fs.writeFileSync(path.join(out, 'app', 'config.js'), cfg({ appPath: '/app/' }));
require('./stamp-shell').stamp(path.join(out, 'app'));                      // config.js differs per host, so the version does too
const csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ${api}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
fs.writeFileSync(path.join(out, '_headers'), `/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(self), geolocation=(self)
  Strict-Transport-Security: max-age=31536000; includeSubDomains
/*.html
  Cache-Control: no-cache
/config.js
  Cache-Control: no-cache
/app/config.js
  Cache-Control: no-cache
/app/sw.js
  Cache-Control: no-cache
`);
// Pretty URLs (/business -> business.html) and the app as a single page.
fs.writeFileSync(path.join(out, '_redirects'), ['business', 'agents', 'security', 'support', 'privacy', 'terms'].map(p => `/${p} /${p}.html 200`).join('\n') + '\n/app /app/ 301\n');
const pages = ['', 'business', 'agents', 'security', 'support', 'privacy', 'terms'];
const site = process.env.HOWFAR_SITE_URL || 'https://www.howfar.com.ng';
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(p => `  <url><loc>${site}/${p}</loc></url>`).join('\n')}\n</urlset>\n`);
console.log('dist/ built for', api, '(' + fs.readdirSync(out).length + ' entries). Add', site, 'to CORS_ORIGINS on the API.');

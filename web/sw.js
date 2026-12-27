// App-shell cache for the web app (served under /app/). The app opens from the phone at once, even with no signal, and a new
// version is fetched behind it. API calls always go to the network: balances and orders must never be served stale.
// The version below is a hash of the shell files. After changing any of them run: node scripts/stamp-shell.js  (npm test checks it)
const SHELL = 'howfar-shell-d98045e49bb1';
const FILES = ['./', 'styles.css', 'lib.js', 'app.js', 'products.js', 'support.js', 'hosted-checkout.js', 'config.js', 'icon.svg', 'manifest.webmanifest', 'fonts/inter-a.woff2', 'fonts/inter-b.woff2', 'fonts/inter-c.woff2'];
const SCOPE = new URL('./', location.href).pathname;
// All files or none, so a dropped connection can never leave half of one version and half of another. no-cache: ask the server whether
// the browser's copy is still current instead of trusting its age.
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(SCOPE) || u.pathname.startsWith('/v1/')) return;
  e.respondWith(caches.open(SHELL).then(async c => {
    const hit = await c.match(e.request.mode === 'navigate' && [SCOPE, SCOPE + 'index.html'].includes(u.pathname) ? './' : e.request, { ignoreSearch: true });
    if (hit) return hit;
    const r = await fetch(e.request);
    if (r.ok) e.waitUntil(c.put(e.request, r.clone()));      // files only some screens use, such as qr.js
    return r;
  }));
});

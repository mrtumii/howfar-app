# Proof: website matches the app (PR 16)

Tester run 2026-12-19 on the local server (`npm run dev`) and on the static build (`scripts/build-static.js`), Playwright Chromium.

| Check | Before | After |
| --- | --- | --- |
| Page width on a 360x800 Android | 395px (page zoomed out, tilted phone overflowed) | 360px on every page |
| Home load, 360x800, throttled 3G (1.6 Mbps, 300 ms) + 4x CPU | 3.24 s | 2.03 s |
| Site screenshots weight | 907 KB PNG | 179 KB WebP |
| Rates when the API is down (requests hang) | "…" / "Loading live rates" forever | fallback line after 8 s |
| Primary button, dark mode | white on #9184d9, 3.2:1 | ink #120f26 on #9184d9, about 5.8:1 |
| Console errors, all pages, 3 viewports | none | none |
| Help page reply promise | "one business day" (app says 2h / 8h) | 2 hours money / 8 hours other, read from server config by test |

Files
- `before-android-360-home.png`: before, note the 395px width.
- `after-android-360-*.png`: home, support, security, agents, business at 360x800 on 3G.
- `after-iphone-390-*.png`, `after-desktop-1280-home.png`.
- `after-android-360-dark-api-down.png`: dark mode, API unreachable, beta strip still shown, rates replaced by the fallback.
- `after-android-360-dark-fixes.png`: the five fixes section on a cheap phone.
- `after-report.json`: load time, horizontal overflow and console errors for every page and viewport.

Tests: `test/site.test.js`, 8 tests; 6 failed on main before this change. `npm test`: 100 pass, 0 fail.

Not tested here: a real device, real Safari, and the live howfar.com.ng (a separate Netlify Agent Runner build).

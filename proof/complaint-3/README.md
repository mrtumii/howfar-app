# Proof: complaint 3, "Account locked, my money trapped, no reason given"

Tester run 2026-12-19, sandbox. Re-run: `NODE_PATH=$(npm root -g) node proof/complaint-3/run.js proof/complaint-3`.

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (79/79) | full suite |
| New tests fail before the fix | Pass (8 of 8 failed with `server/` stashed) | `test/holds.test.js` |
| Held transfer shows amount held, plain reason, what to do, and the time a person decides (default 60 min, `HOLD_DECIDE_MIN`) | Pass | test + screenshots 1-2 |
| Customer told straight away by notification | Pass | test |
| Only the held amount stops: the rest of the wallet still pays out | Pass | test |
| Home screen shows the hold on cold load | Pass, 6.3 s on throttled 3G (360x800), 0.2 s on iPhone 15 | Playwright, screenshot 1 |
| "Confirm it's me": NIN/BVN on the account + live selfie + PIN releases it and the transfer goes | Pass (UI and test) | screenshots 3-4 |
| Wrong PIN, wrong NIN, spoofed selfie, someone else's face: refused, hold stays | Pass | test |
| Face checks rate limited per account (7th in 10 min refused); a hold cannot be released twice | Pass | test |
| Another customer cannot see or release my hold (404) | Pass | test |
| Sanctions / mule signals show a neutral "routine check" reason and need a person (no tipping-off) | Pass | test |
| Late decision: escalated once, customer told "we are late", money never auto-released | Pass | test |
| Staff approve releases; decline returns the money and says so | Pass | test |
| Blocked transfer: no money moves, rule names not shown, points to Get help | Pass | test |
| Console errors during the UI run | 0 on both viewports | Playwright |

Not covered: the staff screen at `/staff/` does not list holds yet (staff use `GET /v1/ops/holds` and `POST /v1/ops/reviews/{id}` with the ops token); real Dojah selfie match against BVN/NIN photos (sandbox fakes it); customers with no BVN/NIN linked cannot self-release and wait for a person.

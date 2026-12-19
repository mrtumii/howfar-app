# Proof: complaint 1, "Support never answers"

Tester run 2026-12-19, sandbox.

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (70/70) | full suite |
| New tests fail before the fix | Pass (5 of 6 failed on main; the bad-input test passed because the route did not exist) | `test/support.test.js` with `server/` stashed |
| From a transfer: "Get help" to a case number + reply-by time | Pass, 3.7 s on throttled 3G (360x800), 0.7 s on iPhone | Playwright, screenshots 1-2 |
| Acknowledgement is labelled "Howfar (automatic)", never a fake person; warns never to share PIN/OTP | Pass | test + screenshot 2 |
| Transaction attached automatically; second tap on the same transfer adds to the same case | Pass | test |
| Another user cannot open help on, or read, someone else's transaction or case (404) | Pass | test |
| Ops queue ordered by deadline; unsigned agent reply refused; named reply notifies the user | Pass | test + screenshot 3 |
| Customer reply reopens the case with a new deadline; resolve closes it; on-time stats count it | Pass | test |
| Nobody answers in time: flagged once, user told "we are late", counted as overdue | Pass | test |
| Input limits (5-2000 chars, known topic, signed in) | Pass | test |

Not covered: there is no ops web screen yet (ops uses `GET /v1/ops/support` and `POST /v1/ops/support/{id}/reply` with the ops token); push delivery to a real phone; the promise only holds if a person is actually staffing the queue.

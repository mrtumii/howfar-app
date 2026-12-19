# Proof: complaint 2, "Debited, but it never arrived and no refund" (transfers)

Tester run 2026-12-19, sandbox, Paystack/Flutterwave not called (sandbox provider).

## Results

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (61/61) | full suite |
| New tests fail before the fix | Pass (4 of 5 failed on main; the double-tap one already passed) | `test/transfer-status.test.js` run with the code change stashed |
| Delivered NIP transfer shows a 30-digit session ID on screen and in the shared receipt | Pass | test + screenshots `*-delivered.png` |
| Failed transfer says "Not delivered, N5,010.00 is back in your wallet", and the balance is back | Pass | test + `*-reversed.png` |
| Bank never answers: user told once, with a deadline in WAT; money NOT reversed blindly | Pass | test (4 polls, 1 notice) + `*-delayed.png` |
| Past the deadline: escalated, user told who is chasing it, listed on `/v1/ops/stuck-transfers` | Pass | test |
| Double tap with same idempotency key debits once | Pass | test |
| Reopening the app shows the true status (fresh page load of the transfer) | Pass | screenshots are cold loads after the transfers were created by API |
| Cheap Android 360x800, throttled to ~400 kbps / 400 ms latency | Pass, first screen in 7.3 s cold, 1.6 s warm | Playwright |
| iPhone 15 viewport | Pass, under 1 s | Playwright |
| Paystack webhook twice / late / out of order, bad signature | Not re-run here: this change does not touch webhook code; covered by existing `test/paystack.test.js` | |
| Wrong PIN 5 times | Not in scope of this change | |

## Not covered by this PR

- Bills (airtime, data, electricity tokens) still need the same treatment: next PR for complaint 2.
- Flutterwave payouts do not return a session ID in this adapter yet, so Flutterwave receipts show none.
- The delay deadline (24 h) and first notice (15 min) are defaults; set `TRANSFER_DELAY_AFTER_MS` / `TRANSFER_RESOLVE_WITHIN_MS` to change.

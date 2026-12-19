# Proof: complaint 2, part 2 (bills: airtime, data, electricity tokens)

Tester run 2026-12-19, sandbox provider.

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (64/64) | full suite |
| New tests fail before the fix | Pass (3 of 3 failed on main) | `test/bill-status.test.js` with the change stashed |
| Normal prepaid purchase says "Done. Your token is ..." | Pass | test + screenshot |
| Biller never answers: one notice, refund deadline in WAT, money not refunded blind, listed on `/v1/ops/stuck-bills` | Pass | test (3 polls, 1 notification) + screenshot |
| Paid but token missing: not shown as done; token fetched on requery; user notified; drops off ops list | Pass | test + screenshot |
| Cheap Android 360x800, ~400 kbps / 400 ms | Pass, bills screen 7.4 s cold | Playwright |
| iPhone 15 | Pass, 1.0 s | Playwright |
| Existing rules kept: failed / not found after 15 min refunds; still pending after 24 h stays for ops, never refunded blind | Unchanged code path, existing tests pass | |

Not covered: the in-app screen after the purchase on a real VTpass/Flutterwave account (needs test keys); push notification delivery to a real phone.

# Proof: staff screen for replying to help requests

Tester run 2026-12-19, sandbox, desktop 1280x860.

| Check | Result |
| --- | --- |
| `npm test` (71/71), incl. new test: `/staff/` served with `no-store` + `noindex`, path traversal refused, case detail includes the transaction, ops token required | Pass |
| Wrong ops token shows "Token rejected" and stays on sign-in | Pass |
| Queue ordered by deadline, shows time left / minutes late, open + overdue + on-time stats | Pass (screenshot 1) |
| Case shows customer (phone masked), transaction facts (amount, status, session/ref ids) and the conversation | Pass (screenshot 2) |
| Reply is signed with the staff member's name; customer sees "Chioma, Howfar Support"; case moves to waiting on customer | Pass (screenshot 3 + API check) |
| No JavaScript errors (only the expected 401 from the wrong-token attempt) | Pass |

Not covered: per-person staff logins (everyone shares the ops token today); phone-size layout tested only by CSS rule, not screenshot.

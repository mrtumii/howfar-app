# Proof: held money on the staff screen

Tester run 2026-12-19, sandbox. Re-run: `NODE_PATH=$(npm root -g) node proof/staff-holds/run.js proof/staff-holds`.

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (81/81) | full suite |
| "Held money" tab lists holds, nearest deadline first, late ones marked | Pass | test + screenshots |
| Each hold shows customer (masked phone, tier, join date), transfer, internal risk reasons with points, what the customer sees, any open help request | Pass | test + screenshot 1 |
| Release and decline are two-step, signed with the staff member's name, and recorded in the audit log | Pass | test + screenshots 2-3 |
| Decline needs an internal reason; a hold cannot be decided twice; customers get 401 | Pass | test |
| A staff release notifies the customer ("Check passed"); a decline returns the money and says so | Pass | test |
| Works at 360x800 and 1280 wide, no console errors | Pass | Playwright |

Not covered: one shared ops token, so the name on a decision is typed, not a login (per-staff logins are a later step).

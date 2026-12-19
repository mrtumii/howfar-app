# Proof: complaint 5, "Money deducted that I didn't approve or understand"

Tester run 2026-12-19, sandbox. Re-run: `NODE_PATH=$(npm root -g) node proof/complaint-5/run.js proof/complaint-5`.

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (92/92) | full suite |
| New tests fail before the fix | Pass (4 of 4 failed with `server/` stashed) | `test/deductions.test.js` |
| The ledger refuses any wallet debit without a consent record (PIN, card, standing permission, own-pocket move, approved hold); unknown kinds refused too | Pass | test |
| Every debit path in the app passes a consent (the guard runs on all 92 tests, nothing tripped it) | Pass | full suite |
| History: every debit has a plain reason, "how you agreed", and the fee; the fee equals the fee quoted before confirming | Pass | test + screenshots 1-2 |
| Ajo auto-debit is opt-in with the PIN; members without it get a reminder and are not debited | Pass (found: before this, joining a circle silently allowed auto-debit) | test |
| Every automatic debit sends a notice naming the day the customer agreed | Pass | test |
| "Automatic payments" in Profile lists every standing permission with its start date, and turns them off | Pass | test + screenshot 4 |
| "Question this" opens a help request on that exact debit (topic: a charge I don't understand); staff see the reason and how it was agreed; another customer gets 404 | Pass | test + screenshot 3 |
| History to an explained debit | 6.4 s cold on throttled 3G (360x800), 0.6 s on iPhone 15 | Playwright |
| Console errors | 0 on both viewports | Playwright |

Stamp duty: Howfar charges none today. If it is added, it must go through the ledger with its own consent kind, shown next to the deposit that caused it.
Not covered: debits recorded before this change show "Recorded before we started showing how each payment was agreed" with Question this.

# Proof: complaint 4, "Can't get back into my account (new phone, face check, forgotten PIN)"

Tester run 2026-12-19, sandbox. Re-run: `NODE_PATH=$(npm root -g) node proof/complaint-4/run.js proof/complaint-4`.

| Check | Result | How |
| --- | --- | --- |
| `npm test` | Pass (88/88) | full suite |
| New tests fail before the fix | Pass (7 of 7 failed with `server/` stashed) | `test/recovery.test.js` |
| New phone + old number: OTP signs in, balance visible, up to ₦20,000 can be sent straight away (`NEW_PHONE_LIMIT_NGN`, `NEW_PHONE_HOURS`) | Pass | test + screenshot 2 |
| Above the new-phone limit: plain message and the "Confirm it's you" sheet opens | Pass | test |
| The account owner is told a new phone signed in | Pass | test |
| PIN + NIN/BVN on the account + live selfie that matches the ID photo: full limits at once, old phone signed out, SMS to the number on file (no codes in it) | Pass | test + screenshots 1-3 |
| Sign-in to full limits on 3G (360x800) | 12.7 s automated; under 3 minutes with human typing | Playwright |
| Same on iPhone 15 | 3.8 s automated | Playwright |
| SIM-swapper with the OTP: wrong PIN, wrong NIN, spoofed selfie, someone else's face all fail; limit stays; real owner not signed out | Pass | test |
| Forgot PIN (even while locked): the same selfie check sets a new PIN; weak PINs rejected before spending a face check | Pass | test |
| No BVN/NIN linked: told plainly to ask a person; full limits return when the 24 h cooling period ends | Pass | test |
| A signed-out phone gets a way back in the message, not "contact support" | Pass | test |
| A phone confirmed by selfie is no longer flagged `new_device` by risk | Pass | test |
| Console errors | 0 on both viewports | Playwright |

Not covered: a real Termii SMS (spy notifier in tests; needs `SMS_PROVIDER=termii` keys); a real Dojah selfie match against BVN/NIN photos (sandbox fakes it); a customer who changed phone number as well as phone, who still needs a person.

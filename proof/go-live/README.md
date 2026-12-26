# Proof: Paystack + VTpass + Termii go-live fixes

Tester run 2026-12-26. Re-run: `NODE_PATH=$(npm root -g) node proof/go-live/run.js proof/go-live`.
The real server runs against stand-ins that answer in the shapes of each provider's documentation. **No real provider was called: there are no test keys here.**

| Check | Result |
| --- | --- |
| `npm test` | 113/113 |
| New tests before the fix | 10 of the first 11 failed; the 11th (beta without Termii is unchanged) passes both ways |
| Real number gets its code by SMS, never on screen; demo account keeps 123456 | Pass |
| Paystack top-up credited once after 3 webhooks; forged webhook refused | Pass |
| Airtime goes to the number typed (before: to the payer's own number) | Pass |
| Refused airtime refunded in full | Pass |
| Meter token and units shown | Pass |
| Production refuses the demo database, and still refuses to start without a licence or bank reference | Pass |
| Production has no simulator, invented account number, card or identity approval | Pass |
| Screens at 360x800 on throttled 3G and iPhone 15, no console errors | Pass |

Not covered: real VTpass, Termii and Paystack sandboxes.

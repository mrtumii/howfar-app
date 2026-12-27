# Proof: fast and honest on a weak network

Complaint 2 ("debited, but it never arrived"): "Fixed means" starts with a purchase on a bad network. Run on 2026-12-27.
Re-run: `NODE_PATH=$(npm root -g) node proof/weak-network/run.js`. The same script measured the app before (`before-report.json`) and after (`after-report.json`).

Real server in bills-only mode, 360x800 screen, CPU slowed 4x, behind a slow line (400 ms delay, 50 KB/s). One run each.

| | Before | After |
| --- | --- | --- |
| First open: something on screen | 6.3 s | 2.4 s |
| First open: can type a phone number | 6.4 s | 2.7 s |
| First open: data used | 307 KB | 90 KB |
| Open again, signed in: ready to buy | 6.4 s | 0.2 s |
| Switch back to a tab already seen | 0.8 s | 0.1 to 0.4 s |

| On a bad line | Before | After |
| --- | --- | --- |
| Opened with no signal | Blank screen | Buy screen, "No connection. Trying again…" |
| Order reached the server, reply lost | "Nothing was sent" (untrue) | "The connection dropped before we got an answer. Tap again to finish. It will not be done twice." |
| Trying again after that | One order | One order |
| Changing the amount after that | Stuck on a technical error | Gets the new amount |
| Payment page was down, then back | Trying again did not work | Trying again works |
| Line goes silent | Still spinning when the check stopped at 27 s | Says so after 7 s, gives up at 25 s, can try again |
| List fails to load | Dead end | "Try again" button |

Also run: `npm test` 129/129 (6 new in `test/weak-network.test.js`); `proof/bills-only`, `complaint-4`, `complaint-5` and `go-live` scripts on this version, all pass.

Not covered
- Real phones, a real Nigerian network, and real Paystack, VTpass or Termii. Stand-ins shaped like their documentation were used.
- The iPhone and Android store apps were not built here. Their files are already on the phone, so they gain the instant second open and the safe retries, not the smaller download.
- Google's font server was simulated as one 400 ms delay, which flatters the "before" numbers.
- `proof/complaint-3/run.js` fails, on `main` as well: its test transfer is refused before the page opens. The hold tests in `npm test` pass.

# Proof: bills-only mode (`LAUNCH_MODE=bills`)

Tester run 2026-12-26. Re-run: `NODE_PATH=$(npm root -g) node proof/bills-only/run.js proof/bills-only`.
The real server runs against stand-ins shaped like the providers' documentation. **No real provider was called.**

| Check | Result |
| --- | --- |
| `npm test` | 123/123, 10 of them new in `test/orders.test.js` |
| Nothing is bought until Paystack confirms the payment; bought once however often it is confirmed | Pass |
| Double tap makes one order | Pass |
| Refused purchase is refunded once to the card or bank; the debt stays on the ledger until Paystack says it is processed | Pass |
| Unclear answer from the biller: neither refunded nor bought again | Pass |
| Paid late or on a second card; server stopped between payment and purchase | Delivered once |
| Every wallet, transfer, card, loan, Ajo and merchant endpoint | 403 |
| Customer wallet balance stays zero in every scenario | Pass |
| Production still needs a licence or partner bank reference | Pass |
| Screens at 360x800 on throttled 3G and iPhone 15, no overflow, no console errors | Pass |

Not covered: real provider sandboxes. A refund Paystack marks "failed" is listed at `GET /v1/ops/refunds` but has to be settled by hand.

Known: in earlier runs this script timed out twice. One was tapping "Back to Howfar" early, which lost the order (fixed). The other was a
missing bills screen after a run under load. It was not reproduced; two weak-network faults that could cause it are fixed (app settings
are retried, and a dropped request no longer signs the customer out). The script has passed 11 runs in a row since then, 1 of them with those last two fixes in.

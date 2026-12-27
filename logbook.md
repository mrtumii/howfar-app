# logbook.md

One line per agent run: date, agent, what shipped or broke, one lesson.

- 2026-12-19 scout: first run. Big apps all 3.9-4.5 on Play; openings are in recent reviews (locks after device change, stuck transfers, KYC waits). Only page samples read; bulk reviews blocked by network. Lesson: use App Store NG ratings and last-90-day reviews, not Play headline rating.
- 2026-12-19 scout: pulled 180-day Play reviews for 5 apps (NODE_USE_ENV_PROXY=1 needed for google-play-scraper). Kuda lowest recent rating 4.12, 15% 1-2 star.
- 2026-12-19 researcher: complaints.md from 2,691 low-star reviews (Kuda, GTWorld, PalmPay). Top: support silence, debited-not-delivered, locks. Lesson: Howfar's own risk holds could cause complaint 3.
- 2026-12-19 builder+tester: complaint 2 (transfers): session ID on receipts, delay notice with WAT deadline, ops stuck list, no blind auto-reversal. Bills next. Lesson: never auto-reverse an unconfirmed payout.
- 2026-12-19 builder+tester: complaint 2 (bills): status messages, one delay notice with refund deadline, token requery for paid-but-no-token meters, ops stuck-bills list. Lesson: a paid prepaid bill without a token is not done.
- 2026-12-19 builder+tester: complaint 1: in-app help with case number, named owner, 2h/8h reply promise, ops queue + overdue flag. Lesson: the promise is only as good as the person staffing the queue.
- 2026-12-19 builder+tester: staff screen at /staff/ for replying to help requests. Lesson: check every el() call passes attrs first.
- 2026-12-19 builder+tester: complaint 3: visible holds (amount, plain reason, next step, decide-by time), self-release with NIN/BVN + live selfie, escalation without auto-release, neutral reason for compliance hits. Lesson: say why, but never which compliance rule fired.
- 2026-12-19 builder+tester: held money tab on /staff/: queue by deadline, risk reasons, two-step release/decline signed by name, customer told either way. Lesson: a hold the customer can see is only half; staff need the same view to decide in time.
- 2026-12-19 builder+tester: complaint 4: new phone works at once up to ₦20,000, selfie gives full limits + signs old phone out + SMS, forgot-PIN reset by selfie. Lesson: a small stated limit beats both a lockout and an open door.
- 2026-12-19 builder+tester: complaint 5: ledger refuses wallet debits without a consent record, Ajo auto-debit opt-in with PIN, history shows reason/fee/how agreed, Question this, Automatic payments list. Lesson: put the rule in the ledger, not in each product, or the next product forgets it.
- 2026-12-19 builder: Docker image now includes staff/ (live /staff/ was 404 since PR 10). Lesson: check the deploy artifact, not just the repo.
- 2026-12-19 builder+tester: website (site/) now matches the app: five fixes from complaints.md with the server's own numbers, status badge on every product, beta strip, real logo, 360px overflow and dark-mode contrast fixed, WebP screens (3G home 3.2s to 2.0s). Lesson: tie website numbers to server config in a test, or the site keeps promising what the app stopped saying.
- 2026-12-26 builder+tester: Termii, VTpass and Paystack go-live fixes: airtime went to the payer's number not the one typed, production kept a free-money simulator endpoint, compose file never passed VTpass/Termii settings. Lesson: production must switch a missing provider off, never fall back to the sandbox.
- 2026-12-26 builder+tester: bills-only mode: pay per purchase at Paystack, VTpass delivers, refunds go back to the card or bank, no wallet. Lesson: a payment page can succeed after we stop waiting for it, so re-check a paid charge even after it expired.
- 2026-12-27 builder+tester: weak network: app opens from the phone (6.4s to 0.2s on 3G), requests time out, retry keys belong to the details sent, honest wording after a lost reply. Lesson: a reused idempotency key must follow the details, or changing the amount locks the customer out.
- 2026-12-27 builder+tester: support alerts: staff are texted on new and late requests, customers when answered; "a team lead has been alerted" was not true and is gone. Lesson: never tell a customer that something happened unless the code does it.

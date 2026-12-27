# Lessons

Built by `npm run lessons` from logbook.md and failed run steps in runs/. Do not edit by hand: fix the logbook line instead.
Newest first. Read your own section before you start, and the builder and tester sections before touching money code.

## builder

- 2026-12-27: a rule the harness enforces beats a rule the agent has to remember.
- 2026-12-27: a shared sender ID is approved for one kind of message, so check what else the code sends through it.
- 2026-12-27: never tell a customer that something happened unless the code does it.
- 2026-12-27: a reused idempotency key must follow the details, or changing the amount locks the customer out.
- 2026-12-26: a payment page can succeed after we stop waiting for it, so re-check a paid charge even after it expired.
- 2026-12-26: production must switch a missing provider off, never fall back to the sandbox.
- 2026-12-19: tie website numbers to server config in a test, or the site keeps promising what the app stopped saying.
- 2026-12-19: check the deploy artifact, not just the repo.
- 2026-12-19: put the rule in the ledger, not in each product, or the next product forgets it.
- 2026-12-19: a small stated limit beats both a lockout and an open door.
- 2026-12-19: a hold the customer can see is only half; staff need the same view to decide in time.
- 2026-12-19: say why, but never which compliance rule fired.
- 2026-12-19: check every el() call passes attrs first.
- 2026-12-19: the promise is only as good as the person staffing the queue.
- 2026-12-19: a paid prepaid bill without a token is not done.
- 2026-12-19: never auto-reverse an unconfirmed payout.

## researcher

- 2026-12-19: Howfar's own risk holds could cause complaint 3.

## scout

- 2026-12-19: use App Store NG ratings and last-90-day reviews, not Play headline rating.

## tester

- 2026-12-27: a rule the harness enforces beats a rule the agent has to remember.
- 2026-12-27: a shared sender ID is approved for one kind of message, so check what else the code sends through it.
- 2026-12-27: never tell a customer that something happened unless the code does it.
- 2026-12-27: a reused idempotency key must follow the details, or changing the amount locks the customer out.
- 2026-12-26: a payment page can succeed after we stop waiting for it, so re-check a paid charge even after it expired.
- 2026-12-26: production must switch a missing provider off, never fall back to the sandbox.
- 2026-12-19: tie website numbers to server config in a test, or the site keeps promising what the app stopped saying.
- 2026-12-19: put the rule in the ledger, not in each product, or the next product forgets it.
- 2026-12-19: a small stated limit beats both a lockout and an open door.
- 2026-12-19: a hold the customer can see is only half; staff need the same view to decide in time.
- 2026-12-19: say why, but never which compliance rule fired.
- 2026-12-19: check every el() call passes attrs first.
- 2026-12-19: the promise is only as good as the person staffing the queue.
- 2026-12-19: a paid prepaid bill without a token is not done.
- 2026-12-19: never auto-reverse an unconfirmed payout.

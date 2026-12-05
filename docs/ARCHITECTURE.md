# Howfar v2: review, architecture and path to production

## 1. What the uploaded app contained
The zip was a Claude Design project, not a running system:
- **Howfar App** was a 17-screen clickable prototype (OTP, NIN KYC, eNaira wallet, fund, send, request, agent cash in/out, disputes, loans, Ajo savings, store, activity, receipts, API log). Every "API call" was a `setTimeout` writing to browser state.
- **Integration Spec v0.3** set out sound principles: ledger as the source of truth, money as a state machine, idempotency, webhooks treated as hints, minimum PII. It covered Flutterwave, Dojah and agent float.
- Launch readiness, store listing and review notes, a runbook, and iOS/Android/CI config stubs (kept in `deploy/`).
- Gaps: no backend or ledger, NGN only, no FX, no cross-border rails, no merchant gateway (keys, checkout, webhooks, settlement), and no risk engine.

## 2. Upgrade priorities (as delivered)
1. Server-side double-entry ledger with idempotency and tier limits enforced at posting time
2. Multi-currency wallets and an FX engine with locked quotes and a transparent markup
3. Rail router and payout state machine for international settlement, with automatic reversal
4. Merchant gateway: keys, intents, capture and refund, hosted checkout, links, webhooks, settlement
5. Trust layer: PIN, risk scoring, sanctions screening, review queue, audit log
6. New PWA front end plus a merchant dashboard

## 3. How it fits together
```
web/ (PWA, checkout, pay links)  --HTTPS-->  server/app.js (router, auth, idempotency, rate limit, CSP)
                                               - core.js      users, OTP, sessions, PIN, KYC tiers, limits
                                               - payments.js  wallets, funding, FX convert, P2P, payouts, vaults, cards
                                               - gateway.js   merchants, keys, intents, checkout, refunds, settlement, webhooks
                                               - fx.js        rates, spreads, 60s quote locks
                                               - rails.js     rail registry, router, validators, SandboxProvider adapter
                                               - risk.js      explainable scoring: allow / review / block
                                               - ledger.js    double-entry postings (the only code that changes balances)
                                                   SQLite (node:sqlite), WAL, one write transaction per operation
```

### Account model (per currency)
| Account | Type | Meaning |
|---|---|---|
| `wallet:{user}:{ccy}` | LIABILITY | money we owe the user (can never go negative) |
| `vault:{id}` | LIABILITY | locked savings |
| `merchant_pending / merchant_available:{m}:{ccy}` | LIABILITY | merchant funds before and after settlement |
| `settlement:{RAIL}:{ccy}` | ASSET | nostro / provider balance per rail |
| `in_flight:{ccy}` | SUSPENSE | payouts debited from the user, not yet confirmed by the rail |
| `auth_hold:{ccy}` | SUSPENSE | manual-capture authorisations |
| `fx:{ccy}` | EQUITY | treasury FX position (each conversion is two balanced single-currency legs) |
| `fees:{ccy}` | INCOME | revenue |

Cross-border payout example (NGN to GBP over Faster Payments):
```
initiate   D wallet:NGN (send+fee)   C fees:NGN fee   C fx:NGN send   |  D fx:GBP recv   C in_flight:GBP recv
settle     D in_flight:GBP recv      C settlement:FPS:GBP recv
fail       exact opposite of initiate (the customer gets everything back at the original rate)
```

## 4. Moving to production (not done, needs your accounts and licences)
1. **Licences and partners.** You need an MFB/PSP licence or a sponsor bank, an IMTO licence (or a partner) for international remittance, and card issuing and acquiring partners.
2. **Real adapters (done in 2.1 for Flutterwave, Dojah, Termii).** `server/providers/` holds them; see LAUNCH.md to switch on. Still to add for full corridor coverage: a SEPA/UPI/Interac/PAPSS payout partner (e.g. Wise Platform, Thunes, Onafriq or a PAPSS member bank) and a card issuer for real virtual cards (the card feature stays sandbox until then).
3. **Database.** Move from SQLite to Postgres, keeping the same schema and the `SELECT ... FOR UPDATE` posting rules from the Integration Spec, and run more than one instance behind a queue for the worker and webhooks.
4. **Security.** Pentest (`scripts/check-pentest-attestation.js` already gates CI), device binding and biometric unlock in the native shells, certificate pinning, a WAF, PCI DSS scope for card entry (or a provider's hosted fields), and NDPR data-retention jobs.
5. **Operations.** Nightly provider reconciliation against settlement reports, solvency alerts, dispute and chargeback tooling, and an ops console UI for the review queue.
6. **Rebuilt in 2.1:** agent cash in/out, loans with credit scoring, Ajo circles, bills. **Still open:** USSD channel and a disputes/chargeback desk.

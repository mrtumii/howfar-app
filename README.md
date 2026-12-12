# Howfar v2.2: wallet, payment gateway, agents, loans, Ajo and bills

A working rebuild of the Howfar prototype, with native iOS/Android shells and real provider adapters. A real server with a double-entry ledger now sits behind a mobile web app (PWA), a hosted checkout and a merchant API. Sandbox is the default: providers are simulated and no real money moves. Real Flutterwave, Paystack, Dojah and Termii adapters switch on with environment variables (see `docs/LAUNCH.md`).

## Run it

Requires Node.js 22.13 or newer. There are no npm dependencies.

```bash
npm start          # website http://localhost:8080, web app /app/, API /v1, data in howfar.db
npm run dev        # same, but in-memory (fresh demo data each start)
npm test           # 37 tests: API flows, products, real-provider adapters, licence gates
```

| Demo login | Phone | OTP | PIN |
|---|---|---|---|
| Amina (Tier 3, NGN/USD/GBP wallets) | 0800 000 0001 | 123456 | 2580 |
| Blessing (Tier 2) | 0800 000 0002 | 123456 | 2580 |
| Kola (merchant "Kola's Kicks") | 0800 000 0003 | 123456 | 2580 |
| Nkechi (cash agent "Mama Nkechi POS") | 0800 000 0004 | 123456 | 2580 |

The merchant's sandbox secret key and the ops token are printed in the console on first start.

## What's in it

**Consumer app** (`web/`, installable PWA)
- Phone/email OTP sign-in, 4-digit transaction PIN (scrypt-hashed, locks after 5 tries), English, Hausa, Yorùbá and Igbo onboarding
- CBN tiered KYC (BVN/NIN + liveness) with limits enforced on the server. Raw BVN/NIN is never stored.
- 12 currency wallets (NGN, USD, GBP, EUR, CAD, GHS, KES, ZAR, XOF, AED, INR, CNY), each with local receiving details (NUBAN, ACH routing, UK sort code, valid IBAN, etc.)
- Instant, free P2P by Howtag or phone, plus a QR code
- **Send abroad**: compares every eligible rail (NIP, eNaira, Faster Payments, SEPA Instant, ACH, Interac, M-Pesa, MoMo, PAPSS, UPI, SWIFT), shows fee, locked rate, mid-market rate, markup, total cost % and ETA, then recommends the best route. Live tracking timeline. Automatic full refund (fee included) if the payout fails.
- FX exchange with 60-second rate locks and a visible markup (0.35% to 0.9%)
- Virtual USD card (freeze/unfreeze, cross-currency spend at our rate), savings vaults, notifications, activity feed built from the ledger

**New in 2.2** (see `docs/LAUNCH.md` for every credential and licence needed)
- Real provider connections, all sandbox by default and switched by env: **VTpass** bills (12 discos, prepaid tokens, data, cable),
  **Flutterwave** personal account numbers (static NUBAN, used for wallet top-ups and agent float) and saved cards,
  **Mono** direct debit mandates, **Dojah** credit bureau summary and CAC lookup
- Loans: bureau-backed decisions, key facts statement with explicit acceptance, true APR (IRR) under 36%, 3-day cooling-off,
  loan book cap, consented auto-pay from a saved card or bank mandate
- Agents: CAC check, ops approval in production, float top-up by bank transfer
- Ajo: consented auto-pay fallback for contributions
- Licence gates: in production the server will not start without a fund holder, and agents/loans/Ajo stay off until their licence reference is set
- iOS and Android on Capacitor 8: Android target SDK 36, Xcode 27 (iOS 27 SDK), Swift Package Manager, app privacy manifest
- Website (`site/`: home, business, agents, security, help, privacy, terms) and the web app at `/app/` with a desktop layout,
  from the same code as the native apps. Static build: `scripts/build-static.js`, `netlify.toml`. API container: `Dockerfile`

**New in 2.1**
- Cash agents: find nearby agents, one-time codes for deposit and withdrawal, agent float and 60% fee commission
- Loans: activity-based credit score, 90–180 day terms under 36% APR, interest-first repayment, auto-debit on due dates
- Ajo circles: invite codes, rounds, rotating pot, auto-debit, full transparency on who has paid
- Bills: airtime, data, electricity (with meter token), cable TV, validated with the biller first
- Real provider adapters: Flutterwave (pay-ins via hosted page, payouts, account lookup, bills, FX rates, webhooks), Dojah (BVN/NIN, selfie), Termii (SMS OTP)
- Paystack adapter (`server/providers/paystack.js`): hosted checkout top-ups with an in-app checkout screen, verify, signed webhooks (`Paystack-Signature` + legacy), saved cards, NGN payouts, dedicated accounts. Use alone (`PAYMENTS_PROVIDER=paystack`) or next to Flutterwave (`FUNDING_PROVIDER=paystack`).
- iOS and Android apps (`mobile/`, Capacitor 7) with a CI workflow to TestFlight and Play internal testing
- In-app account deletion

**Payment gateway** (PayPal/Stripe-style)
- Secret/publishable API keys (only hashes stored, rotate any time)
- Payment intents: automatic or manual capture, partial capture, cancel, full or partial refunds
- Hosted checkout: pay with a Howfar wallet in *any* currency (auto-converted) or a card (Luhn, expiry, 3-D Secure challenge)
- Payment links, a merchant dashboard, and same-day settlement with optional auto-conversion to the merchant's settlement currency
- Webhooks signed with HMAC-SHA256 (`Howfar-Signature`), retried with exponential backoff, SSRF-guarded

**Platform**
- Append-only double-entry ledger in integer minor units. Every transaction balances per currency, overdrafts are impossible, and the trial balance is checked in tests after every flow.
- Idempotency-Key on every POST. A replay returns the original response and never moves money twice.
- Real-time risk scoring (sanctions screening, corridor risk, velocity, new beneficiary, amount) with allow, review and block outcomes, plus an ops review queue
- Provider adapter boundary (`fund / payout / verify / reverse`). Credits happen only after a verify call, never on a webhook alone.
- Ops endpoints: trial balance, reconciliation, review decisions

See `docs/API.md` for the API and `docs/ARCHITECTURE.md` for the design, the review of the original prototype and the path to production.

## Sandbox test triggers
- Card `4242 4242 4242 4242` succeeds, `4000 0000 0000 3220` asks for 3-D Secure (code 123456), `4000 0000 0000 0002` declines
- An account number or IBAN ending in `0000` makes the payout fail, which shows the automatic reversal
- Beneficiary name "Test Sanctioned" is blocked by screening
- A BVN/NIN ending in `0` goes to manual review, ending in `9` is rejected

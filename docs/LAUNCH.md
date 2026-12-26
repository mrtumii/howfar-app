# Launch guide (v2.2): real providers, licences, iOS, Android and the website

Everything runs today in sandbox. Going live is configuration plus the approvals and accounts below.
No code change is needed to switch, but several items can only come from you.

## 1. Licences and approvals (I cannot obtain or fake these)

The server enforces this list: in `STAGE=production` it refuses to start without a fund holder, and it switches
agents, loans and Ajo **off** until the matching reference is configured. The app and website then hide them.

| Needed for | Approval | Who issues it | Env var that unlocks it |
|---|---|---|---|
| Holding any customer money at all | Your own CBN licence (MFB, PSB or PSSP) **or** a sponsor/partner bank agreement where the bank holds the funds and you operate the app | CBN, or a licensed bank/MFB | `CBN_LICENCE_REF` or `SPONSOR_BANK_REF` |
| Cash agents | Agent banking approval under the CBN agent banking guidelines (as a principal, or as a sub-agent network of a licensed super-agent/bank). Each agent must be registered, geo-tagged and is checked by you before going live. | CBN / partner | `AGENT_BANKING_REF` |
| Loans | A licensed lender (state money-lending licence, MFB, or finance company) **and** FCCPC digital lending registration (the 2025 Digital, Electronic, Online or Non-Traditional Consumer Lending Regulations). Google Play also asks for the licence on its Personal Loans declaration. | State government / CBN, and FCCPC | `LENDER_NAME` + `FCCPC_REGISTRATION_REF` |
| Ajo circles | Pooled contributions are deposit-like. The pots must sit with a licensed custodian (your partner bank/MFB, or a registered cooperative arrangement). Get legal advice on the structure. | Partner bank / MFB | `AJO_CUSTODIAN_REF` |
| International transfers out of Nigeria | IMTO licence or a licensed remittance partner | CBN | (rails stay off without a live payout partner) |
| Personal data | NDPC registration as a data controller of major importance, a DPO, and the privacy policy reviewed | Nigeria Data Protection Commission | — |
| Credit checks | Consent wording approved; access via Dojah's bureau product (Dojah holds the bureau agreements) | CRC / CreditRegistry / FirstCentral via Dojah | — |

Also set `LICENCE_LINE` (for example "Deposits are held by X Microfinance Bank, licensed by the CBN").
It appears in the app and on every website page. Store reviewers look for it.

## 2. Provider accounts and the exact credentials

All keys go on the **server only** (secret manager or host environment). Never in the apps, the website or git.
Start with each provider's test/sandbox keys while `STAGE=sandbox`.

| Provider | What it does in Howfar | Sign up and ask for | Env vars | Webhook to set in their dashboard |
|---|---|---|---|---|
| **Flutterwave** | Card and bank pay-ins (hosted page), payouts and name lookup, **personal account numbers** (static NUBAN virtual accounts, used for wallet top-ups and agent float), **saved cards** (tokenized charges for auto-pay), FX rates, bills fallback | Business account, test keys, then live keys after their compliance review. Ask your account manager to enable: static virtual accounts, tokenized charges, transfers, bills. | `PAYMENTS_PROVIDER=flutterwave` `FLW_SECRET_KEY` `FLW_SECRET_HASH` | `https://<api>/v1/callbacks/flutterwave`, secret hash = `FLW_SECRET_HASH` |
| **Paystack** (alternative or alongside Flutterwave) | Card, bank, USSD and bank-transfer pay-ins through Paystack's hosted checkout, saved cards (reusable authorizations for auto-pay), NGN payouts and name lookup, dedicated virtual accounts | Business account under SGC LTD, complete business verification (CAC, BVN, settlement account). Test keys in Settings > API Keys & Webhooks. For automated payouts, turn off transfer OTP. Ask for Dedicated Virtual Accounts if you want Paystack account numbers. | Everything: `PAYMENTS_PROVIDER=paystack`. Top-ups only (Flutterwave keeps payouts/FX): `FUNDING_PROVIDER=paystack`. Keys: `PAYSTACK_SECRET_KEY` (required), `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_WEBHOOK_SECRET` | `https://<api>/v1/callbacks/paystack`, and generate a webhook signing secret (`whsec_…`) = `PAYSTACK_WEBHOOK_SECRET` |
| **VTpass** | Airtime, data, electricity (prepaid token and postpaid, 12 discos), DStv/GOtv/StarTimes/Showmax | Merchant account, sandbox keys from sandbox.vtpass.com, then live keys; tick the products you sell under Profile > Product Settings (all are off by default), ask VTpass support to enable live API access, fund your VTpass wallet (bills are paid from it) | `BILLS_PROVIDER=vtpass` `VTPASS_ENV` `VTPASS_API_KEY` `VTPASS_PUBLIC_KEY` `VTPASS_SECRET_KEY` | none needed (we requery) |
| **Dojah** | BVN/NIN and selfie checks, CAC lookup for agent onboarding, **credit bureau summary** for loans | Sandbox app, then production; enable the Credit Bureau and CAC products; fund the Dojah wallet (checks are paid per call) | `IDENTITY_PROVIDER=dojah` `CREDIT_BUREAU_PROVIDER=dojah` `DOJAH_APP_ID` `DOJAH_SECRET_KEY` `DOJAH_ENV` | — |
| **Mono** | Direct debit mandates from customers' bank accounts for consented loan and Ajo auto-pay | Business account with Direct Debit enabled | `DIRECT_DEBIT_PROVIDER=mono` `MONO_SECRET_KEY` `MONO_WEBHOOK_SECRET` | `https://<api>/v1/callbacks/mono`, secret = `MONO_WEBHOOK_SECRET` |
| **Termii** | SMS one-time codes | Account and an **approved sender ID** (takes a few days) | `SMS_PROVIDER=termii` `TERMII_API_KEY` `TERMII_BASE_URL` (each account has its own) `TERMII_SENDER_ID` `TERMII_CHANNEL` | — |
| Apple Developer Program (organisation, needs a D-U-N-S number) | TestFlight and App Store | | CI secrets, see section 5 | |
| Google Play Console (organisation account) | Internal testing and production | | CI secrets, see section 5 | |
| Domain + HTTPS hosting | `howfar.com.ng` (website and web app) and `api.howfar.com.ng` (API) | | `PUBLIC_URL`, `CORS_ORIGINS` | |

In production a capability with no live provider is **off**, never simulated, and the server refuses test keys and any
database that has held demo balances (use a new `HOWFAR_DB` file).

The server refuses to start if a selected provider is missing a key (`missingConfig` in `server/providers/index.js`).

**What has and has not been verified.** Each adapter is unit-tested against the request and response shapes in the
provider's published docs (see `test/connections.test.js` and `test/providers.test.js`). None has been run against a
live sandbox, because no keys were available. Before live keys, run every flow on test keys and confirm in particular:
Flutterwave's billers payment endpoint (`POST /billers/{biller}/items/{item}/payment`), `GET /transactions/{id}/verify`
for virtual-account transfers, and Mono's mandate status and debit-verify paths (`GET /v3/payments/mandates/{id}`,
`GET /v3/payments/verify/{reference}`). Mismatches are one-line fixes in the adapter files.

## 3. How each product uses the real connections

- **Agent cash.** Agents apply in the app with their CAC number (checked with Dojah) and shop location, then wait for
  your approval (`GET/POST /v1/ops/agents`). Agents fund float by bank transfer into their own Flutterwave account
  number; every transfer is re-verified with Flutterwave by id before it is credited, and webhook retries cannot credit
  twice. Customer cash-in/cash-out moves e-money between wallets on the ledger, which is how agent networks work.
- **Loans.** Eligibility combines Howfar activity with a credit bureau summary (Dojah: CRC, CreditRegistry,
  FirstCentral). Delinquent or non-performing files are declined; existing instalments reduce the limit; thin files
  start at ₦20,000. Customers see a key facts statement (amount, interest, fees, total, true APR, dates) and must tick
  to accept. Repaying in full within 3 days waives interest. Total lending is capped by `LOAN_BOOK_LIMIT_KOBO`.
  Instalments come from the wallet first; if the customer switched on auto-pay, a shortfall is collected once a day
  from their saved card or bank mandate.
- **Ajo.** Contributions come from the wallet, with the same consented auto-pay fallback. Pots stay in a
  segregated ledger account; in production that must mirror a real account held by your custodian.
- **Bills.** VTpass (recommended primary) or Flutterwave. The customer is validated with the biller first (meter or
  smartcard name shown). Timeouts are requeried, never refunded blind; failures and unknown transactions after
  15 minutes are refunded in full.

**Rates fix in this version.** v2.1 showed "APR" as flat rate × 365 / term, which understated an instalment loan's
cost by roughly half (true APR was about 64 to 70%, above the 36% the app claimed). v2.2 computes the true APR from the
instalment cash flows and cuts the flat rates to 4.75% / 6% / 8.5% for 90 / 120 / 180 days (true APR about 33%).

## 4. Production switch

`STAGE=production` + live keys + the licence references above. Production disables the fixed OTP, sandbox simulators
and test cards, and requires `IDENTITY_HASH_PEPPER` and `OPS_TOKEN`. Check `GET /v1/ops/readiness` (ops token):
it lists which features are on and which licence references are missing.
Also: move to Postgres (see ARCHITECTURE.md), run 2+ instances behind HTTPS, back up nightly, and set
`CORS_ORIGINS=https://howfar.com.ng,https://localhost,capacitor://localhost`.

## 5. Build and ship the apps

v2.2 moves the native apps to **Capacitor 8**: Android compile/target SDK **36** (Google Play has required API 36 for
new apps and updates since 31 August 2026; the v2.1 build targeting 35 would be rejected) and iOS built with
**Xcode 26** (required by App Store Connect since April 2026), Swift Package Manager instead of CocoaPods, and an
app privacy manifest (`ios/App/App/PrivacyInfo.xcprivacy`). Version 2.2.0 (220).

Since v2.4.0 (iOS build 255 and up) the iOS job runs on GitHub's `xcode-27` runner with **Xcode 27.2 / iOS 27 SDK**:
Apple warned (ITMS-90725) on build 254, made with the iOS 26.2 SDK, that uploads from April 2027 must use the iOS 27 SDK.
The workflow fails before archiving if the active iOS SDK is older than 27.

Push a `mobile-v2.2.0` tag or run the **mobile-release** workflow with these GitHub secrets:
`ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`,
`PLAY_SERVICE_ACCOUNT_JSON`, `APPLE_TEAM_ID`, `APPLE_CERT_P12_B64`, `APPLE_CERT_PASSWORD`, `ASC_KEY_ID`, `ASC_ISSUER_ID`,
`ASC_PRIVATE_KEY`, and the repository variable `HOWFAR_API_BASE`. It builds a signed AAB to Play internal testing and an
IPA to TestFlight. These builds have not been compiled in this environment (it cannot reach Google's Maven servers or
run Xcode), so the first CI run is the first real build.

## 6. Website and web app

One codebase: `web/` is the app (the same files the iOS and Android apps ship), `site/` is the website.
- **Simplest:** the API server serves both: website at `/`, web app at `/app/`, hosted checkout at `/checkout.html`.
- **CDN:** `HOWFAR_API_BASE=https://api.howfar.com.ng node scripts/build-static.js` writes `dist/` (with `_headers` and
  `_redirects`). `netlify.toml` is ready; set `HOWFAR_API_BASE` in the Netlify environment.
- The API container is in `Dockerfile` (mount a volume at `/data`).

## 7. Store review checklist
- [ ] Licence line set and visible (app Me screen and website footer)
- [ ] Privacy policy and terms (`/privacy`, `/terms`) reviewed by a Nigerian lawyer; company details filled in
- [ ] Support URL `/support`, privacy URL `/privacy` entered in both stores
- [ ] Play: Financial features declaration, Personal Loans declaration with lender licence and FCCPC certificate,
      Data safety (`deploy/store/play-data-safety.md`, now including credit info and bank account data)
- [ ] App Store: App Privacy answers matching `PrivacyInfo.xcprivacy`; review notes and demo account (`deploy/store/app-review-notes.md`)
- [ ] Screenshots: 6.9" and 6.5" iPhone, Android phone (current screens in `docs/screens/v22-*`)
- [ ] Certificate pins for the API host (`mobile/android/app/src/main/res/xml/network_security_config.xml`)
- [ ] Penetration test before production (CI gate `scripts/check-pentest-attestation.js`)

Expect a few days to a few weeks of review for a new finance app, and expect questions about licensing.

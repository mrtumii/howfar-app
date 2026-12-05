# TestFlight — Howfar

## Internal testing group

| Group | Who | Review needed |
|---|---|---|
| Core | 8 engineers + 2 design | No |
| Compliance | Compliance officer, MFB liaison | No |
| Field | 5 Balogun Market agents (via TestFlight invite) | No |

Internal groups skip Beta App Review, which is what makes daily builds
viable. Moving to an **external** group needs Beta App Review — use the
same notes as the store submission.

## What to enter in App Store Connect

**Test Information → Beta App Description**

> Howfar is a Nigerian eNaira wallet. This build runs against the
> sandbox: no real money moves, and the identity check auto-approves any
> 11-digit NIN. Sign in with 0800 000 0001 and any 6-digit code.

**Test Information → Feedback Email** `beta@howfar.com.ng`

**What to Test** (per build, keep it to what changed)

> 1. Onboarding via phone, then via email — both should reach the same wallet.
> 2. Verify later → Tier 1 limits, then upgrade with the demo NIN → Tier 3.
> 3. Add money, send ₦20,000 (PIN sheet), check the receipt.
> 4. Airplane mode mid-send — confirm the queued state, not a false success.
> 5. Profile → Close my account — confirm the balance sweep prompt.

**App Review Information** — same block as
`deploy/store/app-review-notes.md`, even for internal builds. It saves a
round trip when you promote to external.

## Export compliance

Uses standard HTTPS/TLS only, no proprietary cryptography.

- `ITSAppUsesNonExemptEncryption` = **NO**
- France declaration: not required at this scope

Setting this in Info.plist avoids the per-build encryption questionnaire.

## Build cadence for the test run

    rc1   internal Core only          — smoke test 1–5
    rc2   + Compliance group          — AML/dispute review
    rc3   + Field group, on real handsets in market
    rc4   external group + Beta App Review, then submit

Each rc needs a clean `gate` job in `deploy/ci/release.yml`.

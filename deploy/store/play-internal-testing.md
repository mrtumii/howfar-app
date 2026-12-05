# Play internal testing — Howfar

## Track setup

    Play Console → Testing → Internal testing
      Testers:        howfar-internal (email list, max 100)
      Release name:   1.0.0 (118) rc1
      Countries:      Nigeria only for the test run

Internal testing has no review wait and installs in minutes, which is
why the field agents go here rather than closed testing.

## Release notes template

    <en-NG>
    Sandbox build. No real money moves.
    Sign in: 0800 000 0001, any 6-digit code, PIN 1234.
    Test: add money, send, buy data, agent code, close account.
    Report anything odd to beta@howfar.com.ng.
    </en-NG>

## App content declarations (must be complete before upload)

| Section | Answer |
|---|---|
| Privacy policy | `https://howfar.com.ng/legal/privacy` |
| App access | Demo credentials — see `app-review-notes.md` |
| Ads | No ads |
| Content rating | IARC questionnaire → Everyone (no gambling; betting SKU flagged off) |
| Target audience | 18+ |
| News app | No |
| Data safety | Per `play-data-safety.md` |
| Government apps | No |
| Financial features | **Yes** — E-money / digital wallet. Attach MFB licence + CBN eNaira approval. Declare the licensed entity name. |
| Health | No |

The **Financial features** section is the one that blocks finance apps.
Filing it without the licence attachment gets the release rejected at
upload, not at review.

## Device matrix for the test run

Weighted to what the market actually carries, not flagships:

    Tecno Spark 10      Android 13, 4 GB   ← primary target
    Infinix Hot 30      Android 13, 4 GB
    itel A70            Android 14 (Go), 3 GB  ← low-memory floor
    Samsung A15         Android 14, 4 GB
    Pixel 6a            Android 15         ← reference

Firebase Test Lab runs this matrix on every release build, throttled to
3G. Gate: cold start under 3s, no ANR, crash-free above 99.5%.

## Pre-launch report

Enable it — Play crawls the app automatically and flags accessibility
and crash issues before testers see them. Expect two known warnings:

- The OTP screen dead-ends the crawler (no SMS). Not a defect.
- Location permission is declined by the crawler; the agent list falls
  back to area search, which is the intended path.

## Promotion path

    internal → closed (200 users, Balogun Market) → production 10%
    → 25% → 50% → 100%

48 hours and a clean alert board between production steps. Any
`halts_rollout` alert in `deploy/observability/alerts.yml` pauses the
staged rollout automatically.

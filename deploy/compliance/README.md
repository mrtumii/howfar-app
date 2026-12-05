# Penetration test — how to get the attestation on file

The release gate in `deploy/ci/release.yml` will not produce an external
or production build until
`deploy/compliance/pentest-attestation.json` reads `"status": "clean"`.
Internal rc builds pass regardless, so engineering is never blocked —
but nothing reaches a tester outside the company unattested.

## Right now

    status: PENDING     → internal rc builds pass (gate bypassed, warning logged)
                        → beta and production builds FAIL

That is the intended state until the report lands. You can build, ship
to TestFlight internal and Play internal testing, and run the market
field test today.

## Commissioning it

**When** — as soon as the money paths are feature-complete and pointed
at sandbox. Testing a moving target wastes the engagement; waiting for
production readiness wastes calendar.

**Who** — a CREST-accredited firm with fintech and mobile experience.
Nigerian options exist (Digital Encode, Infoprive, Layer3); regional
firms in Kenya and South Africa also serve this market. Ask for
references from a licensed payments client.

**Scope to hand them** — the `scope` and `test_cases_required` arrays in
the attestation file are written to be pasted straight into the
statement of work. The ten test cases are the ones that matter for a
wallet; a generic OWASP sweep that misses idempotency replay and the
concurrent-transfer race has not tested this app.

**Budget and time** — 8–12 working days for the engagement, 5 days for
remediation, 2–3 days for retest. Commission six weeks before you
intend to submit.

**Deliverables required**

1. Full technical report, with a SHA-256 you record in the attestation.
2. An attestation letter naming the app, version and retest date —
   this is what the partner MFB and CBN ask to see, not the full report.
3. Retest confirmation that every critical and high finding is closed.

## Filling in the attestation

When the retest confirmation arrives, replace every `PENDING`:

    status               → "clean"
    assessor.*           → firm, lead tester, contact
    engagement.*         → dates, retest_date, report_sha256
    findings.*           → real counts (critical and high MUST be 0)
    controls_verified.*  → "verified" for each of the five
    sign_off.*           → both names and the date

Then confirm the gate agrees:

    node scripts/check-pentest-attestation.js --max-age-days 180
    # pentest gate: clean · retest 3d ago · <firm> · version 1.0.0 (118)

Commit the file. The next `beta` or `production` build will pass.

## Keeping it valid

The gate expires the attestation after 180 days, so a retest is due
roughly twice a year, and again after any change to authentication, the
ledger posting path, or a payment provider. Set a calendar reminder for
day 150 — the gate failing the week you planned to ship a release is
avoidable.

## Bypassing, honestly

`ALLOW_UNATTESTED=1` exists and CI sets it automatically for the
internal track. It is scoped in the script itself, not just in the
workflow, so setting it by hand on a production build does nothing.
Do not widen it. The gate is the only thing standing between an
unassessed build and real customer money.

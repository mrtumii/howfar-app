# Howfar — test-run deployment runbook

Everything needed to get a build onto **TestFlight** and the **Play
internal testing** track. Follow in order; each step is a gate.

## 0 · Accounts and identifiers

| Thing | Value |
|---|---|
| Bundle ID (iOS) | `ng.howfar.app` |
| Package name (Android) | `ng.howfar.app` |
| Version / build | `1.0.0 (118)` |
| Apple Team ID | `$APPLE_TEAM_ID` |
| Play signing | Play App Signing; upload key held in KMS |
| Category | Finance → Digital wallet |
| Age rating | iOS 4+ · Play Everyone |

Both stores need the **Financial features** / licence declaration filed
before a build can leave internal testing. Attach the partner MFB
licence and the CBN eNaira participation letter.

## 1 · Secrets to load into CI

    APPLE_TEAM_ID                APPLE_CERT_P12         APPLE_CERT_PASSWORD
    APPLE_PROVISIONING_PROFILE   ASC_KEY_ID             ASC_ISSUER_ID
    ASC_PRIVATE_KEY              ANDROID_UPLOAD_KEYSTORE
    ANDROID_UPLOAD_KEY_PASSWORD  PLAY_SERVICE_ACCOUNT

Provider keys (`FLW_*`, `DOJAH_*`) are **server-side only** — never in a
CI mobile job. The client bundle grep in `deploy/ci/release.yml` fails
the build if one leaks in.

## 2 · Point the build at sandbox

    cp deploy/env/config.example.env .env.sandbox
    # STAGE=sandbox
    # API_BASE=https://api.sandbox.howfar.com.ng
    # FEATURE_BETTING_SKU=false   ← keeps the listing gambling-free

## 3 · Build

    # iOS
    xcodebuild -workspace Howfar.xcworkspace -scheme Howfar \
      -configuration Release -archivePath build/Howfar.xcarchive archive
    xcodebuild -exportArchive -archivePath build/Howfar.xcarchive \
      -exportOptionsPlist deploy/ios/ExportOptions.plist \
      -exportPath build/ipa

    # Android
    ./gradlew bundleRelease
    # → app/build/outputs/bundle/release/app-release.aab

Or tag it and let CI do both: `git tag v1.0.0-rc1 && git push --tags`.

## 4 · Upload

    # TestFlight
    xcrun altool --upload-app -f build/ipa/Howfar.ipa -t ios \
      --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"

    # Play internal testing
    # CI: workflow_dispatch → track: internal
    # Manual: Play Console → Testing → Internal testing → Create release

## 5 · Paste the reviewer material

- **App Store Connect → App Review Information → Notes** ← all of
  `deploy/store/app-review-notes.md`
- **Play Console → App content → App access** ← the demo account block
- **Play Console → Data safety** ← `deploy/store/play-data-safety.md`
- **Listing fields** ← `deploy/store/listing.md`

## 6 · Tester smoke test (15 minutes, every build)

1. Sign in `0800 000 0001` / OTP `123456`
2. **Verify later** → Tier 1 wallet loads, limits show ₦50,000
3. Add money ₦50,000 → instant sandbox settlement → receipt
4. Send ₦20,000 → PIN sheet appears → receipt → appears in Activity
5. Store → buy a data bundle → wallet debits
6. Agent → collect code renders, cash-in toast fires
7. Ajo → add ₦5,000 → progress bar moves
8. Airplane mode → offline banner + USSD code, no crash
9. Receipt → Dispute → case reference and SLA countdown
10. Profile → Close my account → balance/loan checks → PIN → signed out

Any failure on 1–5 blocks the build. 6–10 are logged, not blocking, on
internal builds.

## 7 · Before leaving internal testing

- [ ] Replace both `REPLACE_WITH_*_SPKI_SHA256` pins in
      `deploy/android/network_security_config.xml`
- [ ] Pen-test attestation on file (CI gate: max 180 days old)
- [ ] MFB licence + CBN letter attached in both consoles
- [ ] NFIU compliance-officer registration filed
- [ ] 14 alerts in `deploy/observability/alerts.yml` wired and green
- [ ] Five Balogun Market agents signed and float prefunded

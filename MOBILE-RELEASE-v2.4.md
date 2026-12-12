# Howfar v2.4 mobile release (iOS + Android)

What changed from v2.3: new brand app icons (iOS 1024 universal icon, Android adaptive + legacy mipmaps on ink #120f26),
branded splash screens (Android 12+ system splash too), web-app logo/theme colour, platform-tagged device id
(ios_/and_/web_) for the X-Howfar-Device header, camera/photo permission text that covers ID documents, privacy
manifest + Play Data safety now declare the device id and ID documents, iPhone-only portrait build, fixed a stray
"null" on the Bills screen, version 2.4.0 (build 240). 46/46 tests pass.

## Build in CI (no Mac needed)
1. Put this `app/` folder in a private GitHub repo (the workflow is already in `.github/workflows/mobile-release.yml`).
2. Repo variable `HOWFAR_API_BASE=https://api.howfar.com.ng`.
3. Actions → mobile-release → Run workflow.
   - With no secrets: you get `howfar-test-apk` (install on an Android phone to try it).
   - Android secrets `ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`,
     `ANDROID_UPLOAD_KEY_PASSWORD` → signed AAB; plus `PLAY_SERVICE_ACCOUNT_JSON` → uploaded to Play internal testing.
   - iOS: secrets `APPLE_TEAM_ID`, `APPLE_CERT_P12_B64`, `APPLE_CERT_PASSWORD`, `ASC_ISSUER_ID`, `ASC_KEY_ID`,
     `ASC_PRIVATE_KEY`, then repo variable `IOS_SIGNING_READY=true` → IPA uploaded to TestFlight.

## Build on a Mac instead
    cd mobile && npm ci
    HOWFAR_API_BASE=https://api.howfar.com.ng npm run ios      # Xcode 27 (iOS 27 SDK): set Team, Product → Archive → Distribute
    HOWFAR_API_BASE=https://api.howfar.com.ng npm run android  # Android Studio: Build → Generate Signed Bundle

## Store assets
`../store/`: icons, Play feature graphic, 8 iPhone 6.9" and 8 Android phone screenshots.
Listing copy, review notes, Data safety answers: `deploy/store/`.

## Before you press Submit
- The API at api.howfar.com.ng must be live over HTTPS with sandbox or test keys for review (the app shows a
  "getting ready to launch" banner otherwise, and Apple rejects apps that cannot sign in).
- Fill the [CONFIRM] / [ATTACH] lines in deploy/store/*.md (licence / sponsor bank, FCCPC lending registration).
- Both stores require an organisation developer account for finance apps (D-U-N-S number needed).

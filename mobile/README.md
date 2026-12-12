# Howfar mobile (iOS + Android)

Native shells built with Capacitor 8 around the same web app in `../web`. Bundle id / package: `ng.howfar.app`, version 2.4.0 (240).
Android compileSdk/targetSdk 36 (Google Play requirement since 31 Aug 2026), minSdk 24. iOS 15+, built with Xcode 27 (iOS 27 SDK, required by App Store Connect from April 2027), Swift Package Manager (no CocoaPods).
The app holds no provider keys; it only talks to your Howfar API over HTTPS.

## Build locally
Needs Node 22, Android Studio (Android SDK 36, JDK 21) and, for iOS, a Mac with Xcode 27 or later.
```bash
cd mobile
npm ci
HOWFAR_API_BASE=https://api.howfar.com.ng npm run android   # builds www/, syncs, opens Android Studio
HOWFAR_API_BASE=https://api.howfar.com.ng npm run ios       # same for Xcode (Mac only)
```
Run on a device from Android Studio / Xcode. For a store build use the `mobile-release` GitHub workflow (see ../docs/LAUNCH.md)
or `npm run android:bundle` with the `ANDROID_UPLOAD_*` env vars set.

## What is configured
- Icons and splash: new Howfar brand ("h?" speech bubble on ink #120f26), from howfar-brand/app-icons. iPhone only, portrait.
- Android: no cleartext traffic, backups excluded, screenshots blocked (FLAG_SECURE), camera + coarse location
  permissions with on-demand prompts, release minify/shrink, signing from env vars, adaptive icon and splash.
- iOS: privacy manifest (`App/App/PrivacyInfo.xcprivacy`), camera / photo / location usage strings, `ITSAppUsesNonExemptEncryption = NO` (standard HTTPS only), icons and splash.
- Hosted payment pages open in the system browser (@capacitor/browser), so card data never touches the app.

## Before production
- Add certificate pins for your API host in `android/app/src/main/res/xml/network_security_config.xml` (iOS: add pinning via an
  `NSPinnedDomains` entry in Info.plist).
- Consider moving the session token from localStorage to the Keychain/Keystore (e.g. a secure-storage plugin) and adding biometric unlock.

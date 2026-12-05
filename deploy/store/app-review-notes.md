# Howfar: App Review notes (v2.4)

Paste into **App Store Connect → App Review Information → Notes** and **Play Console → App content → App access**.
Point the review build at a server running with sandbox providers (or provider test keys), never live keys.

## Demo account
    Phone   0800 000 0001   (Phone tab on the first screen)
    OTP     123456
    PIN     2580            (asked for every payment)

The account is Tier 3 verified and holds sandbox balances in NGN, USD and GBP. No real money moves.

## Reviewer script (4 minutes)
1. Sign in with the demo phone and code.
2. Home → **Send abroad** → United Kingdom → ₦100,000 → Compare routes → Faster Payments → enter
   sort code 040004, account 12345678, any name → Review → Send → PIN 2580. Watch it settle.
3. Home → **Bills & airtime** → Electricity → meter 45012345678 → ₦5,000 → Pay. A meter token is shown.
4. Home → **Loans**: the offer shows APR and total cost before acceptance. Terms are 90 to 180 days.
5. Home → **Cash agents**: deposit or withdraw cash through a nearby agent using a one-time code.
6. Me → **Close my account**: in-app account deletion (requires zero balances; explains record retention).

## Notes for reviewers
- **Payments are not in-app purchases.** Money transfers, bill payments (airtime, electricity, TV) and loans
  are real-world financial services delivered outside the app (App Store guideline 3.1.3 / 3.1.5; Play Payments policy exemption for financial services).
- **Identity.** BVN/NIN checks, selfie liveness and ID document checks go through Dojah, a licensed identity provider.
  In the review build the sandbox accepts any 11-digit number (endings 0 and 9 simulate review and rejection).
  The demo account is already fully verified; reviewers can still open Me → Verify identity to see the flow.
- **Device-bound sign-in.** Each install gets a random id that the account's session is tied to, for fraud prevention.
  It is not the advertising id and is not used for tracking. Signing in on a second device sends the user an alert.
- **Permissions.** Camera: only when the user taps "Take a live selfie" or photographs an ID document.
  Photo library: only to pick a photo of an ID document. Location (approximate): only on the Cash agents screen.
- **Loans (Google Play personal loan policy).** Minimum term 90 days, maximum APR under 36%, APR and total
  cost disclosed on the offer screen. [ATTACH: FCCPC digital lending registration for Nigeria.]
- **Licensing.** [ATTACH: CBN licence or sponsor-bank agreement, and IMTO/partner letter for international transfers.]

# Openings: Nigerian money apps with many users and unhappy reviewers

Scout run 2026-12-19 (scout agent, first run). Sources: public Google Play (NG) and App Store (NG) listing pages, plus
[Nairametrics, July 2026 bank app ranking](https://nairametrics.com/2026/07/21/top-10-bank-apps-in-nigeria-by-downloads-in-july-2026/)
and the [App Store NG finance chart](https://apps.apple.com/ng/iphone/charts/6015).

Bulk Google Play reviews for 5 apps were pulled after the app stores were allowed; see "Measured" below.
The table's complaint excerpts come from listing pages and are examples, not counts.

## Finding 1: the "rating under 3.5" rule finds almost nothing on Google Play

Every large Nigerian money app sits at 3.9 to 4.5 stars on Play, because millions of old 5-star ratings bury recent anger.
The App Store (NG) is harsher: FirstMobile is 2.9 there against 4.5 on Play. So the opening has to be found in
**recent** reviews (last 90 days), not in the headline rating.

## Shortlist (sorted by installs)

| App | Type | Play installs | Play rating | iOS NG rating | Most repeated recent complaint (excerpt) | What Howfar could do better |
| --- | --- | --- | --- | --- | --- | --- |
| OPay | Wallet | 50M+ | 4.5 (1.2M) | 4.4 (342K) | "For more than 14 days now, using the opay app for transactions has become extremely difficult" (Dec 12, 2026); tier upgrade documents submitted "on 8th Dec" with no result | Show upgrade status and an honest time estimate; show transfer status with session ID |
| PalmPay | Wallet | 50M+ | 4.5 (1.35M) | 4.3 (104K) | "the transaction keeps reversing"; "my account has been suspended for almost a week now" | Explain every hold in plain words with a next step and a date |
| Access More | Bank | 10M+ | 4.5 (746K) | 4.7 (119K) | Saved beneficiaries vanish: "I literally have to copy and paste account numbers each time" | Reliable saved recipients and recent contacts |
| UBA Mobile | Bank | 10M+ | 4.5 (277K) | not checked | not checked | |
| FirstMobile | Bank | 10M+ | 4.5 (90K) | **2.9 (6.3K)** | "app is very slow, takes time to load"; OTP blocks resetting security answers | Fast, light app on cheap phones and slow networks |
| Zenith Mobile | Bank | 10M+ | 4.2 (50K) | not checked | not checked | |
| Kuda | Digital bank | 10M+ | 4.5 (409K) | 4.6 (217K) | Account locks: "My account was locked without a clear explanation" (Dec 17, 2026), "temporarily locked for security reasons" (Dec 12, 2026) | Clear lock reason, self-serve unlock with selfie, human reply within hours |
| Moniepoint Personal | Digital bank | 10M+ | 4.5 (364K) | 4.7 (39) | "This is the worst bank app I have used ever" (Dec 2, 2026); investment option removed | Not a clear opening yet |
| FairMoney | Lender + bank | 10M+ | 4.5 (947K) | not checked | Loan repayment disputes | Out of scope (loans) |
| GTWorld | Bank | 10M+ (5M+ per Nairametrics) | 4.5 (165K) | not checked | "Why should changing devices mean restricted access to my own money?" (Dec 16, 2026) | Smooth device change with selfie check |
| ALAT (Wema) | Digital bank | 1M+ | 3.9 (49K) | 3.9 (14K) | "trying to switch my devices for long now and it's still not working" | Same as above |

Left out: loan-only apps (OKash, LendSafe and others in the App Store chart), crypto wallets, MoMo PSB (page not readable this run).

## Measured: Google Play NG reviews, last 180 days (pulled 2026-12-19)

1 and 2 star reviews are saved as CSV in the project files folder `howfar-research/reviews/` (kept out of git because they contain users' free text).
Theme counts use keyword matching on low-star reviews, so they undercount (many reviews just say "bad app").
OPay and PalmPay hit the 9,000-review pull cap, so their window is shorter (OPay: since Oct 30; PalmPay: since Aug 7).

| App | Reviews pulled | 1-2 star | Share 1-2 star | Avg stars, last 90 days | Top tagged themes in 1-2 star reviews |
| --- | --- | --- | --- | --- | --- |
| Kuda | 7,179 | 1,062 | 15% | **4.12** | support 18%, locked 10%, device/login 10%, KYC/upgrade 8% |
| PalmPay | 9,000 | 1,251 | 14% | 4.28 | loans 18%, transfers failed/reversed 9%, support 9% |
| GTWorld | 2,837 | 378 | 13% | 4.23 | device/login 15%, slow/crash 6% |
| Moniepoint | 9,000 | 893 | 10% | 4.40 | charges/fees 9%, device/login 6% |
| OPay | 9,000 | 572 | 6% | 4.63 | loans 7%, support 6%, device/login 6% |

What this changes: **Kuda** is the clearest opening (lowest recent rating, highest share of angry reviews, and the
lock/device/KYC/support cluster). **GTWorld** confirms device change as a pain. **PalmPay**'s anger is mostly loans
(out of scope) plus failed transfers. **OPay** users are the least unhappy right now, so it drops from the picks.

## Patterns across apps (leads for complaints.md)

1. **Account locked or restricted, no clear reason** (Kuda, PalmPay, GTWorld, ALAT). Often after a device change.
2. **Transfers stuck, failing or reversing** with no clear status (OPay, PalmPay).
3. **KYC tier upgrade waits** with no feedback (OPay).
4. **Support unreachable** (OPay, Kuda, Access).
5. **Slow app and broken basics** such as saved beneficiaries (FirstMobile, Access).

**Warning for Howfar:** pattern 1 is a risk for us too. Howfar v2.3+ has device-bound sessions and new-device risk
rules. Builder and tester should make sure a device change is explained, has a selfie path, and never silently freezes money.

## Recommended picks for the researcher (T decides)

1. **Kuda**: lowest recent rating (4.12) and 15% angry; locks, device changes, KYC waits, unreachable support.
2. **GTWorld**: device change and login is the top theme.
3. **PalmPay**: failed and reversed transfers, support (ignore its loan complaints).
4. **FirstMobile**: the only large app under 3.5 (2.9 on iOS); speed and OTP complaints. Not pulled yet.

## Next step

The researcher reads the CSVs in project files `howfar-research/reviews/` for the apps T picks and writes `complaints.md`.

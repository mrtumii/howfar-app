# complaints.md

Top 5 complaints from competitors' 1 and 2 star Google Play (Nigeria) reviews, in users' own words.
Written by the researcher agent on 2026-12-19; T edits before anything is built from it.

- **Apps (picked by T):** Kuda, GTWorld (GTBank), PalmPay
- **Data:** 2,691 reviews of 1-2 stars, last 180 days (PalmPay since Aug 7 because of the pull cap). CSVs in project files `howfar-research/reviews/`.
- **Method:** keyword groups, then reading the most up-voted reviews. One review can count in several groups.
  Counts are a floor: many reviews just say "worst app". Loan complaints were left out (PalmPay's biggest group).

| # | Complaint | Count | Kuda | GTWorld | PalmPay |
| --- | --- | --- | --- | --- | --- |
| 1 | Support never answers | 319 | 195 | 17 | 107 |
| 2 | Debited, but it never arrived and no refund | 171 | 47 | 9 | 115 |
| 3 | Account locked, my money trapped, no reason given | 131 | 101 | 12 | 18 |
| 4 | Can't get back into my account (new phone, face check, forced update) | 101 | 48 | 35 | 18 |
| 5 | Money deducted that I didn't approve or understand | 84 | 15 | 7 | 62 |

Next in line: tier upgrade documents rejected or waiting for days (75), transaction history and receipts missing (39; the single most up-voted GTWorld review, 138 up-votes).

---

## 1. Support never answers

Count: 319 (Kuda 195, PalmPay 107, GTWorld 17)

Quotes:
- "I emailed the address they provided, but only received automated replies and no follow-up after several days." (Kuda, Dec 17, 2026)
- "they are not acknowledging their email or the dispute registration on the app, talk less of resp[onding]" (PalmPay, Nov 16, 2026)
- "Instead of helping me resolve the issue, they kept directing me from the app to email and from one email address to another" (Kuda, Oct 20, 2026)

Fixed means: a signed-in user taps "Get help" on a transaction, sends a message in under 30 seconds, and immediately sees a case number,
who owns it, and a promised reply time. The case shows on the transaction until it is closed.

Howfar today: no in-app support or dispute flow (web/app.js only says "Contact support" on KYC failure). Missing entirely.

## 2. Debited, but it never arrived and no refund

Count: 171 (PalmPay 115, Kuda 47, GTWorld 9). Covers transfers and bills (airtime, data, electricity tokens).

Quotes:
- "2 different transactions has been on processing for over 2 days now and the issue never got resolved" (PalmPay, Dec 5, 2026)
- "I made a transfer on December 6, but the recipient never received the money, and I haven't been refunded." (Kuda, Dec 12, 2026)
- "whenever i purchase electricity either it's on pending or the token is incomplete or something times the token doesn't show at all" (PalmPay, Nov 5, 2026)

Fixed means: a user sends N5,000 (or buys a N2,000 token) on a bad network and closes the app. On reopening, within 2 minutes they see
either "Delivered" with the session ID / token, or "Reversed: N5,000 returned to your wallet". Anything still processing after 10 minutes
shows why and when it will be auto-reversed. Nothing sits on "Pending" with no next step.

Howfar today: transfers have a timeline with processing / reversed states and a "returned to your wallet" note (server/payments.js).
Missing: the NIP session ID on the receipt, an automatic reversal deadline, and the same treatment for bills (VTpass) tokens.

## 3. Account locked, my money trapped, no reason given

Count: 131 (Kuda 101, PalmPay 18, GTWorld 12)

Quotes:
- "My account was locked without a clear explanation, and I could not get help through the in-app support option." (Kuda, Dec 17, 2026)
- "I contacted support BEFORE receiving a large inflow to avoid issues, yet my account was restricted immediately after the funds arrived." (Kuda, Oct 30, 2026)
- "Frozen my #100,000 for more than 6 months now I was asked to filled a form for more than 20 times" (PalmPay, Aug 30, 2026)

Fixed means: when Howfar holds an account or a payment, the user sees on the home screen what is held, the plain reason
(e.g. "large first deposit, we need your ID"), exactly what to upload, and the time by which a person will decide.
They can still see their balance, and money that is not under review can still move.

Howfar today: risk scoring puts payments "in review" and holds the money until an operator decides (server/risk.js);
the app shows "Compliance check in progress" and "Usually under an hour". Missing: a reason the user can act on, an upload step,
a deadline, and an operator queue that meets it. **This is the complaint Howfar is most at risk of copying.**

## 4. Can't get back into my account (new phone, face check, forced update)

Count: 101 (Kuda 48, GTWorld 35, PalmPay 18)

Quotes:
- "Why should changing devices mean restricted access to my own money? What if my previous phone gets damaged or lost?" (GTWorld, Dec 16, 2026)
- "If your phone gets stolen, logging back into your account becomes unnecessarily stressful and time-consuming." (Kuda, Dec 4, 2026)
- "they've blocked my face verification and I can't remember the security password" (GTWorld, Sep 25, 2026)

Fixed means: a user with a new phone and their old number signs in with phone OTP + PIN + a selfie that matches their KYC photo,
in under 3 minutes on 3G, and can send up to a stated limit straight away. The old device is signed out and they get an SMS about it.

Howfar today: device-bound sessions, a device list with revoke, Dojah liveness and selfie-to-document match, and a new_device risk rule
(server/core.js, server/risk.js). Missing: a guided "new phone" recovery path and a clear first-day limit instead of a silent risk hold.

## 5. Money deducted that I didn't approve or understand

Count: 84 (PalmPay 62, Kuda 15, GTWorld 7)

Quotes:
- "I had ₦53,900 in my account, but one morning I discovered that ₦10,000 had mysteriously disappeared" (PalmPay, Nov 25, 2026)
- "why did you guys deduct 1 thousand naira from my account without my knowledge ... saying health [insurance]" (PalmPay, Nov 20, 2026)
- "They just deducted another ₦600, claiming it is for stamp duty" (GTWorld, Sep 20, 2026)

Fixed means: every naira that leaves the wallet appears in history with a plain-words reason, the fee shown before the user
confirmed, and a "Question this" button. Nothing is debited without the user's PIN, except stamp duty, which is listed
with the deposit that caused it.

Howfar today: fees are quoted before transfers (server/payments.js quote). Missing: a check that no product (auto-pay, Ajo, cards)
can debit without a visible consent record, and a "Question this" link (ties to complaint 1).

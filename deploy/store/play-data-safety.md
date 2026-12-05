# Play Data safety declaration — Howfar

Mirror of the answers filed in Play Console. Keep this file in sync with
the privacy policy at howfar.com.ng/privacy.

## Collected and shared

| Data type | Collected | Shared | Purpose | Optional |
|---|---|---|---|---|
| Name | Yes | Yes — identity provider | Account management, fraud prevention | No |
| Email address | Yes | No | Account management, receipts | No |
| Phone number | Yes | Yes — payment provider | Account management, transfers | No |
| Government ID (NIN/BVN, ID document number) | Yes | Yes — identity provider | Compliance (KYC), fraud prevention | No |
| Payment info | Yes | Yes — payment provider | App functionality | No |
| Credit info (bureau summary) | Yes | Yes — identity/credit provider | Loan eligibility (only when the user applies) | **Yes** |
| Other financial info (bank account for direct debit) | Yes | Yes — direct debit provider | Loan and Ajo auto-pay, only if the user sets it up | **Yes** |
| Purchase history | Yes | No | App functionality, receipts | No |
| Approximate location | Yes | No | Finding nearby agents | **Yes** |
| Contacts | No | No | Not accessed | n/a |
| Photos (live selfie, ID document front/back) | Yes | Yes — identity provider | Identity verification (liveness, document check, face match), dispute evidence | **Yes** |
| Device or other IDs (random install id, not the advertising ID) | Yes | No | Fraud prevention, security (sessions are bound to the device) | No |
| Crash logs & diagnostics | Yes | Yes — analytics processor | Stability | **Yes** |

## Not collected

Precise location, contact list contents, SMS or call logs, browsing
history, health data, installed apps, advertising ID.

## Security practices

- All data encrypted in transit (TLS; add certificate pins in network_security_config.xml before launch).
- Data encrypted at rest; secrets in a managed KMS.
- Users can request deletion in-app: **Profile → Close my account**.
- Transaction and KYC records retained at least 5 years after the relationship ends (CBN and AML rules); this
  exception is stated in the deletion flow and the privacy policy.
- Independent security review (penetration test) before each major release.

## Financial features declaration

Category: **Digital wallet / e-money**, plus **Personal loans** and **Money transfer**.
[CONFIRM: licence or sponsor bank, FCCPC lending registration, remittance partner.] Upload each
under App content → Financial features. Loans: 90–180 day terms, true APR about 33% (under 36%), full key facts disclosed and accepted before disbursement, no contact-list access.

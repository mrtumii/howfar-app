# Howfar v2.3 security: identity, anti-fraud and firewall

Status, 4 Dec 2026: the identity and anti-fraud code below is built and tested against the sandbox (46 of 46 tests pass). Nothing checks real people until Dojah live keys are set. The firewall layers in section 3 are a plan: there is no API server (VPS) yet, and Cloudflare is not set up.

Howfar does not hold a NIMC licence or approval. NIN checks run through Dojah, a verification provider that reaches NIMC records under its own arrangements. Howfar's website and app must say "verified through our identity partner", never "NIMC approved".

## 1. Identity and KYC (in the app now)

| Check | What happens | Endpoint |
|---|---|---|
| NIN or BVN lookup | Record found, not watch-listed, name and date of birth match the record | `POST /v1/identity/verify` |
| Live-person check | Before a selfie is matched, Dojah liveness checks it is a live person, not a printed photo, screen or mask. Below 50% probability = rejected and logged as suspected spoof. 50% to 90% = manual review. One face only | same, and `/v1/identity/document` |
| Selfie vs NIMC/BVN photo | Face match against the photo on the government record. Below 70 = rejected, 70 to 90 = review | `POST /v1/identity/verify` |
| ID document upload | Passport, NIN slip, driver's licence or voter's card. Dojah document analysis checks the document is genuine and readable. Expired documents are refused | `POST /v1/identity/document` |
| Selfie vs document photo | Live selfie matched to the document photo (Dojah photo ID verify). Below 60 = rejected, 60 to 90 or blurry = review | same |
| One identity, one account | The NIN/BVN and the document number are stored only as peppered hashes. A second account using the same NIN, BVN or passport is refused and logged | both |
| Attempt limits | At most 5 identity or document checks per account per 24 hours, and 6 per 10 minutes per account (30 per IP) | both |
| Data kept | Only the decision, reason, scores and hashes. NIN, BVN, selfies and document images are never stored | — |

Tiers: Tier 2 = NIN or BVN matched. Tier 3 = NIN or BVN plus a live selfie that matches the record, or Tier 2 plus a verified ID document.

## 2. Anti-fraud and API hardening (in the app now)

- **Device-bound sessions.** Each app install sends a random device id (`X-Howfar-Device`). A session only works from the device that signed in, so a stolen token is useless on another phone. On by default in production (`REQUIRE_DEVICE`).
- **New device alerts.** Signing in on a second device sends the user a notification. Users can see and remove devices (`GET /v1/me/devices`, `POST /v1/me/devices/{id}/revoke`, PIN required), which signs that device out at once.
- **Risk engine rules added.** Money sent within 24 hours of a new device appearing (+15, or +30 above $200). A phone shared by 2 to 3 accounts (+15) or 4 or more accounts, the mule pattern (+40). These add to the existing velocity, new-account, new-beneficiary, sanctions and country rules. A score of 60 or more holds the payment for review; 85 or more blocks it.
- **Rate limits.** Sign-in 10 per minute per IP. Money-moving calls 30 per minute per IP. Identity calls as above. Everything else 300 per minute. A 429 response carries `Retry-After`.
- **Request limits.** JSON only (415 otherwise). 100 KB body limit, 9 MB on identity uploads. Photos are shrunk to 1280 px on the phone first.
- **Headers on every API response.** `Content-Security-Policy: default-src 'none'`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, HSTS, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`.
- **CORS.** Production only answers howfar.com.ng and the mobile apps unless `CORS_ORIGINS` says otherwise. Never `*` in production.
- **Real client IP.** Set `TRUST_PROXY=cloudflare` behind Cloudflare so rate limits use the visitor's IP, not Cloudflare's. Leave it empty if the server is exposed directly, so the header cannot be spoofed.
- Already in place from v2.2: OTP lockout after 5 wrong codes, PIN lockout after 5 wrong tries, scrypt-hashed PINs, hashed session tokens, signed webhooks that never credit from the payload, idempotency keys, double-entry ledger.

## 3. Firewall plan (to do when the API server exists)

Layers from the outside in. Each layer assumes the one before it can fail.

### 3a. Cloudflare in front of api.howfar.com.ng (free plan is enough to start)

1. Add howfar.com.ng to Cloudflare and move the nameservers from Hostinger to Cloudflare. Recreate every record first: A `@` 75.2.60.5, CNAME `www` to Netlify, the MX, SPF and DMARC records. Set the Netlify records to **DNS only** (grey cloud), because Netlify runs its own CDN and firewall.
2. Add A `api` pointing to the VPS IP, **proxied** (orange cloud).
3. SSL/TLS mode **Full (strict)**, with a Cloudflare Origin Certificate on the VPS. Minimum TLS 1.2. Always use HTTPS.
4. Turn on **Authenticated Origin Pulls**, so the VPS only accepts connections that carry Cloudflare's client certificate.
5. WAF: Cloudflare managed ruleset on. Custom rules: block requests to `api.` whose path does not start with `/v1/`; challenge countries Howfar does not serve if abuse appears (do not block diaspora countries).
6. Rate limiting rule (free plan allows one): `/v1/auth/` at 20 requests per 10 seconds per IP, then block for 10 minutes.
7. Bot Fight Mode on. Keep "Under Attack" mode ready for incidents.
8. Set `TRUST_PROXY=cloudflare` on the API.

### 3b. Hostinger VPS

1. Hostinger VPS firewall (hPanel or the Hostinger connector): allow TCP 443 only from Cloudflare's published IP ranges; allow TCP 22 only from the admin's IP; drop everything else.
2. Same rules again in `ufw` on the server, so a mistake in one firewall is caught by the other.
3. SSH: keys only, no passwords, no root login, `fail2ban` on SSH.
4. `unattended-upgrades` for security patches. Reboot monthly.
5. nginx in front of Node on 443, Node listening on 127.0.0.1:8080 only. Run Node as a non-root user under systemd with `NoNewPrivileges`, `ProtectSystem=strict` and `PrivateTmp`.
6. Secrets (Dojah, Flutterwave, `IDENTITY_HASH_PEPPER`, `OPS_TOKEN`) in a root-only environment file, never in the repository.
7. Nightly encrypted backup of the database to another location; test a restore monthly.
8. The ops endpoints (`/v1/ops/*`) should only be reachable over a VPN or from the admin IP, in addition to the ops token.

### 3c. Netlify (website and web app)

- The site already sends a strict Content-Security-Policy, HSTS, `X-Frame-Options: DENY` and `nosniff` from `_headers`.
- Netlify Pro allows 5 code-based rate-limit rules per project. Add one on the sign-in and sign-up routes of the live site (`/signin`) in the live project's functions config.
- Netlify's WAF and UI-based traffic rules are higher-tier features; not needed while the money API sits behind Cloudflare.

## 4. Before going live

- Dojah live account and keys: `IDENTITY_PROVIDER=dojah`, `DOJAH_ENV=production`, `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`. Confirm on test keys that the liveness, document analysis and photo ID responses match the adapter (paths taken from Dojah's docs on 4 Dec 2026).
- NDPA 2023: get explicit consent before the selfie and document capture, publish the purpose and retention in the privacy policy, and complete a data protection impact assessment for biometric processing. Lawyer review needed.
- Independent penetration test of the API and apps before real money moves (see deploy/compliance/).
- Staff process for the manual review queue (liveness and face-match "review" outcomes), with a target time.

Sources: [Dojah liveness check](https://docs.dojah.io/api-reference/biometrics-liveness/liveness-check), [Dojah selfie vs photo ID](https://docs.dojah.io/api-reference/face-auth/face-doc-compare), [Dojah document analysis](https://docs.dojah.io/api-reference/document-analysis/document-analysis), [Netlify rate limiting](https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/).

# Make api.howfar.com.ng live (Hostinger VPS)

Result: https://api.howfar.com.ng serving the Howfar API with a free, auto-renewing HTTPS certificate.
Start in STAGE=beta (sandbox providers, demo account works) so Apple and Google can review the apps.
Switch to STAGE=production only once you have provider live keys and the licences in docs/LAUNCH.md.

## 1. Buy the VPS (you, ~5 min)
hPanel → VPS → Buy: **KVM 2** (2 vCPU, 8 GB) is enough to start. OS template: **Ubuntu 24.04 with Docker**.
Data centre: **United Kingdom** or **France** (closest Hostinger sites to Lagos). Set a strong root password.

## 2. Point the name at it (Claude can do this with the Hostinger connector)
DNS zone for howfar.com.ng: add **A record `api` → the VPS IP**, TTL 300. Leave the @ and www records alone (they serve the website).

## 3. Let the VPS pull the app image (you, ~3 min)
The `api-image` GitHub workflow builds the image into GitHub's private registry on every push to main.
GitHub → Settings → Developer settings → Personal access tokens (classic) → new token with only **read:packages**.
hPanel → VPS → Browser terminal, then: `docker login ghcr.io -u <your-github-username>` and paste the token as the password.

## 4. Deploy (Claude can do this with the Hostinger connector)
hPanel → VPS → Docker Manager → Compose → paste `deploy/vps/docker-compose.yaml`, with environment:
    OWNER=<your-github-username, lowercase>
    STAGE=beta
    OPS_TOKEN=<random 32+ chars>
    IDENTITY_HASH_PEPPER=<random 32+ chars, never change it later>
Caddy fetches the certificate on first start (DNS from step 2 must already resolve).

## 5. Check
    curl https://api.howfar.com.ng/v1/health
Then open www.howfar.com.ng/app/ : the "getting ready to launch" banner disappears and the demo sign-in works.

## 6. Lock it down (from docs/SECURITY-HARDENING.md)
hPanel → VPS → Firewall: allow 22 (your IP only), 80, 443; drop everything else. Turn on weekly VPS backups.
Later: put Cloudflare in front and set TRUST_PROXY=cloudflare.

## 7. Turn on Paystack (test mode)
hPanel → VPS → Docker Manager → project **howfar-api** → edit. Replace the compose YAML with the current `deploy/vps/docker-compose.yaml`, then add to Environment:
    PAYMENTS_PROVIDER=paystack
    PAYSTACK_SECRET_KEY=sk_test_…        (Paystack Dashboard → Settings → API Keys & Webhooks)
    PAYSTACK_PUBLIC_KEY=pk_test_…
    PAYSTACK_WEBHOOK_SECRET=whsec_…      (Dashboard → API Configuration → Generate signing secret; optional at first)
In the same Paystack page set Test Webhook URL = `https://api.howfar.com.ng/v1/callbacks/paystack`. Deploy, then check
`curl -s https://api.howfar.com.ng/v1/meta | grep -o '"payments":"[a-z]*"'` shows `paystack`.
With STAGE=beta the server refuses live keys (sk_live_); those need STAGE=production and the licences in docs/LAUNCH.md.

## 8. Turn on VTpass and Termii (still test mode)
Same screen as step 7. First replace the compose YAML with the current `deploy/vps/docker-compose.yaml`: older copies do not pass these settings to the app. Then add:
    BILLS_PROVIDER=vtpass
    VTPASS_ENV=sandbox
    VTPASS_API_KEY=…                     (sandbox.vtpass.com → Profile → API Keys; the other two are shown only once)
    VTPASS_PUBLIC_KEY=PK_…
    VTPASS_SECRET_KEY=SK_…
    SMS_PROVIDER=termii
    TERMII_API_KEY=…                     (Termii dashboard)
    TERMII_BASE_URL=https://…            (Termii dashboard; each account has its own)
    TERMII_SENDER_ID=Howfar              (must be approved; ask Termii to activate the DND route for one-time codes)
In VTpass sandbox: Profile → Product Settings, tick every product you sell, submit. All products are off by default.
To sign in with a phone outside Nigeria while testing, add its country code: `SMS_ALLOWED_PREFIXES=234,1`.

Test numbers: airtime and data succeed only for 08011111111; prepaid meter 1111111111111; postpaid meter 1010101010101.
Any other number fails in the VTpass sandbox, and the customer is refunded.
Termii has no sandbox here: each code sent to a real number is a real, paid SMS. The demo account keeps code 123456.

### Texts when a customer needs help
Set `SUPPORT_ALERT_PHONES` to the numbers of the people on duty (country code first, commas between). They get a text when a request
comes in (at most one every 5 minutes) and again when a promised reply time is missed. Empty = nobody is texted. Needs Termii on.
Customers get a text when a person replies, unless they have the app open. Each text is a paid SMS.
While `TERMII_SENDER_ID` is `OE Alert` or `N-Alert` (Termii's shared IDs, for codes only) none of these texts are sent, nor is the "new phone"
notice. They start by themselves once the sender is your own approved ID, such as `Howfar`.

## 9. If the site answers 502
Caddy is up but the API container is not. Docker Manager → howfar-api → Logs → `api`. The last lines name the setting that is
wrong, for example a live key in test mode, or a missing key.

## 10. Real money
Needs a real `SPONSOR_BANK_REF` or `CBN_LICENCE_REF`; the server will not start in production without one. Then change together:
`STAGE=production`, `HOWFAR_DB=/data/howfar-live.db` (the demo database is refused), Paystack `sk_live_`/`pk_live_` keys and the live
webhook URL, `VTPASS_ENV=live` with live VTpass keys and a funded VTpass wallet, `IDENTITY_PROVIDER=dojah` with `DOJAH_ENV=production`.
Without Dojah nobody can pass Tier 1. Bills are paid from your VTpass wallet, so top it up before it runs out: when it is empty,
customers are refunded and the log says LOW WALLET BALANCE.

## 11. Airtime and bills only (no wallet)
Set `LAUNCH_MODE=bills`. Customers pay for each purchase on Paystack's page, VTpass delivers, and a failed purchase is refunded to the
card or bank it was paid from. Every wallet endpoint is refused by the server. In the Paystack dashboard keep enough balance for refunds.
Refunds in progress: `GET /v1/ops/refunds` (ops token). It works with STAGE=beta and test keys today.

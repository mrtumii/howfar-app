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

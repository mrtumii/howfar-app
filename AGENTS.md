# AGENTS.md

Rules every agent reads before doing anything in this repo. If a task conflicts with these rules, stop and ask T.

## Who decides

- T approves, corrects and decides. Agents draft, build, test and report.
- Agents never merge to `main`, never deploy, and never touch the VPS (api.howfar.com.ng) or the live Netlify site.
- Nothing is posted publicly (store listings, social posts, review replies, emails) without T's approval.

## Money

- Every balance change goes through the ledger (`server/ledger.js`). Never update a balance directly.
- Every endpoint that moves money takes an idempotency key. A double tap must create one debit, not two.
- Webhooks (`/v1/callbacks/paystack`, Flutterwave) must verify their signature and be safe to receive twice, late or out of order.
- Show users a true status: "Delivered" with a session ID, or "Reversed" with the money back. Never a silent "Pending".

## Keys and secrets

- Agents use only Paystack `sk_test_` keys and Flutterwave test keys. The Paystack MCP rejects live keys; keep it that way.
- Never commit, print, log or paste a key, token, password or keystore. Live keys live only in the VPS environment, set by T.
- If you find a secret in the repo, a log or a chat, stop and tell T so it can be rotated.

## Licences and claims

- Never say or write that Howfar is CBN licensed, a bank, or insured until the licence reference is real.
  Production refuses to boot without `CBN_LICENCE_REF` / `SPONSOR_BANK_REF`; do not weaken that check.
- Agents, loans and Ajo stay behind their licence gates (`AGENT_BANKING_REF`, `LENDER_NAME` + `FCCPC_REGISTRATION_REF`, `AJO_CUSTODIAN_REF`).
- NIN and BVN checks go through Dojah. Never claim direct NIMC approval.
- Company: SGC LTD. International partner: Tumi Square LLC (Stripe, dollar payments for Nigerian bills/airtime only).

## How work flows

1. `complaints.md` decides what gets built, tested, written on the store page and said in videos. Start there.
2. One complaint per branch and per PR. Small PRs.
3. Builder writes; Tester tries to break it and writes proof to `proof/<PR number>/`. A PR without proof is not ready.
4. `npm test` must pass. Add a test for every complaint you fix, written to fail before the fix.
5. Test on a cheap-Android viewport (360x800) with throttled 3G as well as iPhone size. That is the Nigerian phone and network.
6. End each run by adding one line to `logbook.md` (date, agent, what shipped or broke, one lesson).

## Shared files

| File | Owner | What it holds |
| --- | --- | --- |
| `AGENTS.md` | T | These rules |
| `complaints.md` | Researcher | Top 5 complaints in users' own words |
| `formats.md` | Growth | Video formats that have worked 3 times |
| `pricing.md` | Pricing | Fees and plans, with the reason for each |
| `taste/` | T | Screenshots of apps T likes |
| `research/` | Scout, Researcher | Competitor lists and raw review exports |
| `proof/` | Tester | Screenshots, logs and test references per PR |
| `logbook.md` | Everyone | One line per run |

## The fleet

| Agent | File | Model |
| --- | --- | --- |
| Scout | `.claude/agents/scout.md` | haiku |
| Researcher | `.claude/agents/researcher.md` | sonnet |
| Builder | `.claude/agents/builder.md` | opus |
| Tester | `.claude/agents/tester.md` | opus |
| Pricing | `.claude/agents/pricing.md` | sonnet |
| Growth | `.claude/agents/growth.md` | sonnet |

Playbook: https://claude.ai/artifact/JTAfB9gxTuqoRyThQvwPV2

# Howfar API (v1, sandbox)

Base URL: `http://localhost:8080`. JSON in, JSON out. **Amounts are integers in minor units** (kobo, cents, pence). Errors look like `{"error": {"code": "insufficient_funds", "message": "..."}}`.

Send `Idempotency-Key: <uuid>` on every POST that moves money. Retrying with the same key returns the original response (header `Idempotent-Replayed: true`). Reusing a key with a different body returns `422 idempotency_mismatch`.

## Auth
| Caller | Header |
|---|---|
| App user | `Authorization: Bearer hf_sess_…` (from OTP verify) |
| Merchant server | `Authorization: Bearer sk_test_…` |
| Operations | `X-Ops-Token: …` |

Money-moving user calls also need the PIN, as `"pin"` in the body or an `X-Howfar-Pin` header.

## Merchant API (secret key)

```bash
# Create a payment
curl -X POST localhost:8080/v1/payment_intents \
  -H "Authorization: Bearer $SK" -H "Idempotency-Key: order-1001" -H "content-type: application/json" \
  -d '{"amount": 8900, "currency": "USD", "description": "Limited drop", "metadata": {"order": "1001"}}'
# → { "id": "pi_…", "status": "requires_payment_method", "client_secret": "…", "checkout_url": "…/checkout.html#pi_…:…" }
```
Send the customer to `checkout_url`. They can pay with any Howfar wallet (auto FX) or a card.

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/payment_intents` | `amount`, `currency`, `description?`, `capture_method: automatic\|manual`, `metadata?` |
| GET | `/v1/payment_intents` / `/{id}` | list / retrieve |
| POST | `/v1/payment_intents/{id}/capture` | `amount_to_capture?` (partial capture releases the rest) |
| POST | `/v1/payment_intents/{id}/cancel` | releases any hold |
| POST | `/v1/payment_intents/{id}/refunds` | `amount?` (default: the rest), `reason?` |
| POST | `/v1/payment_links` | `title`, `amount`, `currency` → shareable `url` |
| GET | `/v1/balance`, `/v1/settlements`, `/v1/events` | balances (pending/available per currency), settlement batches, webhook log |

Intent statuses: `requires_payment_method → requires_action (3DS) → requires_capture (manual) → succeeded`, or `canceled`.

Pricing: Howfar wallet 1.0%. NGN cards 1.4% + ₦100 (₦100 waived under ₦2,500), capped at ₦2,000. International cards 2.9% + $0.30. Refunds do not return the fee.

### Webhooks
Events: `payment_intent.created|succeeded|payment_failed|amount_capturable_updated|canceled`, `refund.succeeded`, `settlement.paid`.

```
POST https://your-server/webhooks
Howfar-Signature: t=1764288000,v1=<hex hmac>
Howfar-Event-Id: evt_…
```
Verify by computing `HMAC_SHA256(webhook_secret, t + "." + raw_body)`, compare in constant time, and reject if `t` is more than 5 minutes old (see `Gateway.verifySignature` in `server/gateway.js`). Return any 2xx. Failed deliveries retry after 10s, 30s, 2m, 10m, 30m, 1h, 6h and 24h. Endpoints must be https and must not resolve to private addresses.

## Consumer API (session)
| Method | Path | Body |
|---|---|---|
| POST | `/v1/auth/otp:request` | `identifier` (phone or email) |
| POST | `/v1/auth/otp:verify` | `identifier`, `code`, `name?` → `token` |
| GET/PATCH | `/v1/me` | `name`, `handle` |
| POST | `/v1/me/pin` | `pin`, `current_pin?` |
| POST | `/v1/identity/verify` | `type: bvn\|nin`, `value`, `first_name`, `last_name`, `dob`, `selfie?` |
| GET/POST | `/v1/wallets` | open a currency: `currency` |
| POST | `/v1/wallets/fund` | `currency`, `amount`, `method: bank_transfer\|card\|enaira\|ussd` |
| POST | `/v1/fx/quotes` | `sell_currency`, `buy_currency`, `sell_amount` or `buy_amount` (locked 60s) |
| POST | `/v1/fx/convert` | `quote_id`, `pin` |
| GET | `/v1/fx/rates?base=USD` | public |
| POST | `/v1/p2p` | `to` (@howtag/phone), `amount`, `currency`, `note?`, `pin` |
| POST | `/v1/transfers/quote` | `source_currency`, `dest_currency`, `dest_country`, `amount` or `receive_amount` → ranked rail `options` |
| POST | `/v1/transfers/name-enquiry` | `rail`, `details` → account name |
| POST | `/v1/transfers` | `rail`, `source_currency`, `dest_currency`, `amount` (same currency) or `fx_quote_id`, `beneficiary{name,country,…rail fields}`, `pin` |
| GET | `/v1/transfers/{id}` | status + timeline: `processing → settled` or `reversed`; `in_review` if risk holds it |
| GET | `/v1/activity`, `/v1/notifications`, `/v1/beneficiaries` | |
| GET/POST | `/v1/vaults`, `/v1/vaults/{id}/deposit\|withdraw` | |
| GET/POST | `/v1/cards`, `/v1/cards/{id}/freeze\|unfreeze` | |
| POST | `/v1/sandbox/inbound`, `/v1/sandbox/cards/{id}/spend` | sandbox-only simulators |

Beneficiary fields by rail: NIP `bank_code, account_number`; FPS `sort_code, account_number`; SEPA_INST `iban`; ACH `routing_number, account_number`; INTERAC `email`; MPESA/MOMO `msisdn`; PAPSS `bank_code, account_number`; UPI `vpa`; SWIFT `bic, account_number`; ENAIRA `wallet_id`. IBAN mod-97 and ABA checksums are validated.

## Operations (X-Ops-Token)
`GET /v1/ops/trial-balance`, `GET /v1/ops/reconcile`, `GET /v1/ops/reviews`, `POST /v1/ops/reviews/{id}` with `{"decision": "approve"|"reject"}`.

## Agents, loans, Ajo, bills (session)
| Method | Path | Body / notes |
|---|---|---|
| GET | `/v1/agents/nearby?lat&lng&radius_km&kind&amount` | agents sorted by availability then distance |
| POST | `/v1/agents/cash-in:initiate` | `agent_id`, `amount` → one-time code (5 min) |
| POST | `/v1/agents/cash-out:initiate` | `agent_id`, `amount`, `pin` → wallet debited now, code issued |
| POST | `/v1/agents/confirm` | agent side: `code`, `pin` |
| POST | `/v1/agents/codes/{id}/cancel` | refunds a cash-out hold |
| POST/GET | `/v1/agents`, `/v1/agents/me` | register a shop, agent dashboard |
| GET | `/v1/credit/profile` | score, factors, limit, products with APR |
| POST | `/v1/credit/check` | `bvn` (the verified one; optional in sandbox), `pin` → runs the bureau check, returns the profile |
| POST | `/v1/credit/quote` | `amount`, `term_days` → key facts: interest, fees, total, true APR, schedule |
| POST | `/v1/credit/loans` | `amount`, `term_days: 90\|120\|180`, `accept_terms: true`, `pin`. Full repayment within 3 days waives interest |
| POST | `/v1/credit/loans/{id}/repay` | `amount?` (default: all), `pin`. Due instalments are also auto-debited |
| GET/POST | `/v1/ajo` | list / create `name`, `contribution`, `frequency: daily\|weekly\|monthly`, `size` |
| POST | `/v1/ajo/join` | `code` |
| POST | `/v1/ajo/{id}/contribute` | `pin`. Unpaid members are auto-debited at the due time |
| GET | `/v1/bills/{airtime\|data\|electricity\|tv}/items` | catalog |
| POST | `/v1/bills/{category}/validate` | `item_code`, `customer` → name |
| POST | `/v1/bills` | `category`, `item_code`, `customer`, `amount` (if open amount), `pin` → status, meter `token` |
| POST | `/v1/me/close` | `pin`. In-app account deletion |

## Account numbers, saved cards, direct debit (session, v2.2)
| Method | Path | Body / notes |
|---|---|---|
| GET/POST | `/v1/virtual-accounts` | create needs Tier 2+; `bvn` when the live provider requires it. One permanent NUBAN per customer |
| POST | `/v1/sandbox/virtual-accounts/inbound` | sandbox: `amount` → simulates a bank transfer into it |
| GET | `/v1/payment-methods` | saved cards and mandates with `autocollect` consent state |
| POST | `/v1/payment-methods/mandates` | `max_amount`, `bvn`, `pin` → `next_action.url` (bank authorisation page) |
| GET | `/v1/payment-methods/{id}` | refreshes a pending mandate |
| POST | `/v1/payment-methods/{id}/autocollect` | `enabled`, `pin`. Consent for loan/Ajo shortfall collection |
| POST | `/v1/payment-methods/{id}/remove` | cancels a mandate / forgets a card |
| POST | `/v1/wallets/fund` | now also takes `save_card: true` for `method: card` |

`GET /v1/meta` now returns `features` (which products are enabled), `providers`, `licence_line` and `lender`.

## Operations, v2.2 additions
`GET /v1/ops/agents`, `POST /v1/ops/agents/{id}` `{"decision": "approve"|"reject"}` (production agents start as pending review),
`GET /v1/ops/readiness` (features, providers and missing licence references).

## Provider callbacks
- `POST /v1/callbacks/flutterwave` with the `verif-hash` header: payments, transfers, bills, and bank transfers into virtual accounts.
- `POST /v1/callbacks/paystack` with `Paystack-Signature: t=…,v1=…` (HMAC-SHA512 of `t.rawBody` with `PAYSTACK_WEBHOOK_SECRET`, 5-minute window) or, until a signing secret is set, the legacy `X-Paystack-Signature` (HMAC-SHA512 of the raw body with the secret key): `charge.success` for top-ups and dedicated-account transfers, `transfer.success|failed|reversed` for payouts. Always answered with 200 once the signature checks out.
- `POST /v1/callbacks/mono` with the `mono-webhook-secret` header: mandate approval and debit events.
The body is only a hint: the server re-verifies with the provider before changing any balance.

## Hosted checkout (Paystack / Flutterwave)
`POST /v1/wallets/fund` with a live funding provider returns `next_action: { type: "redirect", provider, url, access_code?, reference?, public_key? }`.
The app opens `url` in the system in-app browser (or, with Paystack's mobile SDK, uses `access_code` + `public_key`). The secret key never leaves the server.
`POST /v1/charges/{id}/verify` asks the provider now (Paystack `GET /transaction/verify/:reference`) and returns the charge; the wallet is credited only when the provider confirms the full amount.

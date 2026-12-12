# Channel configuration layer: payments, WhatsApp messages, WhatsApp assistant, e-mail, SMS (CHANNEL-CFG, 30 Nov 2026)

**Status, honestly.** Every channel can now be switched from simulated to a real provider by editing ONE per-environment document and putting secret VALUES in the secret store; no code change and no redeploy of different code. Every adapter is contract-tested against a local mock of the provider's API (real HTTP on loopback, a real SMTP server on loopback). **Nothing has run against a live vendor, no credential exists, nothing was deployed, no `tofu apply` was run.** The first live run belongs to the pre-launch pass ([INTEGRATION_GO_LIVE_RUNBOOK.md](INTEGRATION_GO_LIVE_RUNBOOK.md)). Where a vendor's real wire format could differ from the documented one it is flagged "verify on the first sandbox run" in the adapter header and in section 12.

## 1. The layers

```mermaid
flowchart TB
  subgraph founder["Founder / ops (humans only)"]
    V["secret VALUES<br/>typed into AWS Secrets Manager (test, staging)<br/>or Huawei CSMS (Egypt production)"]
    D["per-environment document<br/>env/channels/&lt;env&gt;.json<br/>modes, provider choice, plain settings,<br/>secret REFERENCES only"]
  end
  D --> B["bootChannelConfig() in main.ts<br/>1 validate (fail closed)<br/>2 resolve references<br/>3 set the provider variables"]
  V -. "resolved at boot, never logged" .-> B
  B --> E["process env the adapters already read<br/>PAYMENT_*, STRIPE_*, WHATSAPP_*, EMAIL_*, SMTP_*, SMS_*"]
  E --> S["verifyProviderStartup()<br/>same validators as before<br/>mode must be approved (INTEGRATION_MODES)"]
  S --> A["adapters<br/>Paymob, Fawry, Stripe (test), Kiorex Pay<br/>Meta WhatsApp Cloud, SES, SMTP, aggregator, Twilio-style"]
  A --> O["ops screen /channels-config<br/>mode, provider, test mode, SET / MISSING, checklist,<br/>safe test, dead letters"]
```

Rules that are enforced in code (each has a test):

* The document holds **references, never values** (`aws-sm:/kiorex/<env>/<purpose>`, `huawei-csms:/kiorex/<env>/<purpose>`, `env:NAME`). A value that looks like a credential in any field is refused, naming the path, never the value.
* Fail closed: an invalid document, a document for another environment, an unresolved reference or a provider startup problem aborts the boot. No document at all = the raw variables apply exactly as before (production logs a warning).
* **Environment policy** (the test-mode switch): `simulated` everywhere; `sandbox` (real vendor, TEST credentials, messaging only to an allow-list) in dev, test and staging; `live` only in `prod`; `sandbox` is refused in `prod`; Stripe offers no `live` at all.

```mermaid
flowchart LR
  subgraph dev["dev / test"]
    s1["simulated"] --> s2["sandbox"]
  end
  subgraph stg["staging"]
    t1["simulated"] --> t2["sandbox<br/>(allow-list only)"]
  end
  subgraph prd["prod"]
    p1["simulated<br/>(before launch, warning)"] --> p2["live<br/>(approved by a 2nd super admin)"]
  end
  s2 -. "live REFUSED" .-> X(("x"))
  t2 -. "live REFUSED" .-> X
  p1 -. "sandbox REFUSED" .-> X
```

## 2. Provider matrix

| Channel | Providers (adapter) | Webhook verification | Idempotency | Retries |
|---|---|---|---|---|
| payments | Paymob (`PaymobPspAdapter`), Fawry (`FawryPspAdapter`), **Stripe test mode** (`StripePspAdapter`, new), **Kiorex Pay** (`KiorexPayPspAdapter`, neutral gateway contract, new); also InstaPay, card gateway, bank IPN (existing) | Paymob HMAC-SHA512 in `hmac` query; Fawry SHA-256 `messageSignature`; Stripe `Stripe-Signature t=,v1=` HMAC-SHA256 with rotation and 300 s window; Kiorex Pay `X-Webhook-Timestamp` + `X-Webhook-Signature` | `Idempotency-Key` `checkout:<paymentId>`, `refund:<refundId>`, `capture:`, `void:`; a refund already applied at the PSP is detected, not repeated; webhook `eventId` dedupe in `WebhookReceipt` | transport retries 429 / 5xx / network with exponential backoff and the SAME key; refunds, captures and voids are never auto-retried at the transport |
| whatsapp_messages | WhatsApp Business Cloud API (`MetaWhatsappAdapter`) | `X-Hub-Signature-256` with the app secret; GET `hub.challenge` with the verify token | message id as `Idempotency-Key`; webhook statuses only move forward | transport retries; Meta throttle codes back off through a persisted gate |
| whatsapp_bot | the same number, token and webhook (inbound `messages`); optional LLM block | same webhook | inbound replay-safe by wamid | n/a |
| email | Amazon SES v2 (`email.ses.mapping`, SigV4), **SMTP relay** (`SmtpEmailAdapter`, new) | SNS basic-auth password (SES); SMTP has no webhook | message id | SES: transport retries; SMTP: 4xx = retryable, 5xx permanent, 550 = recipient rejected |
| sms | Regional aggregator (wire format as data, `sms-aggregator.ts`), Twilio-style (`twilio-sms.ts`) | `X-Twilio-Signature` over URL + sorted params; aggregator DLR token / HMAC / basic | message id | transport retries |

Everything above the adapter is shared: consent and opt-out, quiet hours, template approval, rate budgets, failover order, the real-mode approval gate and the circuit breaker (payments).

## 3. Send path, retries and dead letter

```mermaid
flowchart TB
  N["notify(kind, channels)"] --> C{"consent for the purpose?<br/>opt-out / suppression?"}
  C -- "no" --> K1["SKIPPED_CONSENT / SKIPPED_OPTOUT"]
  C -- "yes" --> Q{"quiet hours?<br/>(per market, per channel)"}
  Q -- "inside" --> K2["DEFERRED to the end of the window<br/>(templates flagged bypass: OTP, safety)"]
  Q -- "outside" --> T{"channel TEST MODE?"}
  T -- "recipient not on allow-list" --> K3["TEST_MODE_RECIPIENT_BLOCKED<br/>no vendor call"]
  T -- "ok" --> G{"real mode approved?<br/>(INTEGRATION_MODES)"}
  G -- "no" --> K4["NEEDS_HUMAN_REAL_MODE_NOT_APPROVED"]
  G -- "yes" --> P["provider adapter<br/>(failover chain if configured)"]
  P -- "accepted" --> OK["SENT, then DELIVERED / READ by webhook"]
  P -- "failed" --> F{"retryable?"}
  F -- "yes, attempts left" --> R["ChannelDeadLetter RETRY_SCHEDULED<br/>backoff 1m, 2m, 4m, 8m ... (max 5)"]
  R -- "due: Message back to SCHEDULED" --> N
  F -- "no, or budget spent" --> DL["ChannelDeadLetter DEAD<br/>ops: requeue or discard"]
```

* The ledger (`ChannelDeadLetter`) holds **no recipient and no body**: only the engagement message id, channel, short error code, attempts and the decision. Re-delivery goes back through consent, quiet hours, template approval and dedupe; the ledger never sends.
* Budget: `DELIVERY_MAX_ATTEMPTS` (5), `DELIVERY_RETRY_BASE_MS` (60 000), `DELIVERY_RETRY_MAX_MS` (6 h). Un-queued sends (OTP) are never retried automatically.
* A retried message that is finally sent closes its ledger row (`RESOLVED`).

## 4. Payments: webhook and money path

```mermaid
sequenceDiagram
  participant PSP as PSP (Paymob / Fawry / Stripe / Kiorex Pay)
  participant API as POST /pay/webhooks/:psp
  participant AD as adapter.verifyWebhook
  participant PAY as PayService
  PSP->>API: signed event (raw body)
  API->>AD: verify signature + replay window
  AD-->>API: neutral PspEvent or null
  alt invalid
    API-->>PSP: rejected (nothing recorded)
  else valid
    API->>PAY: ingest(eventId, type, amountMinor, currency)
    PAY->>PAY: WebhookReceipt unique(eventId)?
    alt already seen
      PAY-->>API: ignored (idempotent)
    else new
      PAY->>PAY: amount + currency check, state only moves forward, ledger entry
    end
    API-->>PSP: 200
  end
```

Kiorly never holds funds; funds flow, fees and refund windows stay NEEDS_HUMAN (counsel and finance), see [PRODUCT_AREAS.md](PRODUCT_AREAS.md).

## 5. Secret references and the two clouds

| Store | Reference | What the backend does |
|---|---|---|
| AWS Secrets Manager (test, staging, any AWS prod) | `aws-sm:/kiorex/<env>/<purpose>[#jsonKey]` | `GetSecretValue` over HTTPS with SigV4 (task role credentials; no SDK) |
| Huawei Cloud CSMS (Egypt production) | `huawei-csms:/kiorex/<env>/<purpose>[#jsonKey]` | `GET /v1/{project}/secrets/{name}/versions/latest` with an IAM token; name = path with `/` replaced by `-` (`kiorex-prod-stripe-secret-key`) |
| Injected variable (local, ECS / CCE secret injection) | `env:NAME` | reads the variable |

Selection at boot: `AWS_REGION` enables Secrets Manager; `HUAWEI_CSMS_ENDPOINT` + `HUAWEI_PROJECT_ID` (or `HUAWEI_CSMS_PROJECT_ID`) (+ `HUAWEI_IAM_TOKEN` or `HUAWEI_IAM_TOKEN_FILE`) enables CSMS. No CSMS host is guessed: take the endpoint from Huawei's official Regions and Endpoints page. Since 3 Dec 2026 the backends and the resolver are the shared `@kiorly/engines` `secretStore` (one implementation with pay; version ids, store-reported expiry, the IaC `__UNSET__` sentinel = missing). Both are exercised against local mocks that verify the SigV4 signature / the token header; **neither has met the real service.** The CSMS response shape (`version.secret_string`) is from the vendor documentation: verify on the first read.

## 6. Switching one channel to a real provider (the whole procedure)

1. Founder obtains the values in section 13 from the vendor.
2. A human creates each secret in the secret store at `/{product}/{env}/{purpose}` (the purpose names are in the tables below). Nobody pastes a value into chat, a ticket or a file.
3. Copy `env/channels/staging.sandbox.example.json` to the environment's document, fill the plain settings, keep the references. Set `CHANNEL_CONFIG_FILE` (the image ships the examples in `/repo/apps/api/env/channels`).
4. Ops screen: Configuration green, every secret SET, runtime ready. Run the safe test. Work the checklist.
5. Propose real mode for the integration in the Integrations Control Center; a second super admin approves ([INTEGRATION_GO_LIVE_RUNBOOK.md](INTEGRATION_GO_LIVE_RUNBOOK.md)).
6. Production document: `mode: live` ( `prod.live.example.json`). Deploy by CI as usual.
7. Rollback: set `mode` back to `simulated`.

## 7. Test mode (sandbox) for messaging

`sandbox` sets `<KIND>_TEST_MODE=true`: the real adapter sends only to `<KIND>_TEST_ALLOWLIST` (phones compare by digits, e-mail case-insensitively), everyone else gets `TEST_MODE_RECIPIENT_BLOCKED` without a vendor call, re-read on every send. For payments `sandbox` means the vendor's test environment and test keys: `PAYMENT_ENVIRONMENT=sandbox`, and a live key in sandbox (or a test key in live) is refused at boot.

## 8. Templates (EN / AR) and approval tracking (WhatsApp)

Every notification kind has an English and an Arabic text; each becomes one Meta template per language (`kx_<kind>_v1`, UTILITY / AUTHENTICATION / MARKETING). The registry tracks `DRAFT, SUBMITTED, PENDING, APPROVED, REJECTED, PAUSED, DISABLED, FLAGGED` per name and language: ops screen "WhatsApp template registry" (CSV export for the approval checklist, "submit for approval" with dry run, "sync from Meta"). A template that is REJECTED, PAUSED or DISABLED is never sent (`WA_TEMPLATE_NOT_APPROVED`, no vendor call); business-initiated messages outside the 24 h window are templates only. Details: [INTEGRATION_RUNBOOK_MESSAGING.md](INTEGRATION_RUNBOOK_MESSAGING.md#whatsapp).

## 9. Opt-in, opt-out and quiet hours

* **Opt-in** is consent per purpose (`MARKETPLACE_PROCESSING` for transactional, `REMINDERS`, `MARKETING_<channel>` for marketing); marketing also needs the flag, no suppression, outside quiet hours and the frequency cap.
* **Opt-out**: preference centre per channel, a one-click signed unsubscribe link in marketing e-mail (RFC 8058 headers; marketing mail without one is refused), STOP keywords on inbound WhatsApp and SMS add the number to the suppression list, SES bounces and complaints suppress the address.
* **Quiet hours**: per market and channel from the `MESSAGING_CHANNELS` configuration (whole hours, market time zone, correct on the Cairo DST nights) or the `QUIET_HOURS_*` default; a send inside the window is deferred to its end; templates flagged as bypass (OTP, safety alerts) are not deferred.

## 10. Ops screen and API

Page `/channels-config` (ops console, EN / AR, RTL). API under `/api/v1/admin/channels` (ops roles read; super admin acts; nothing accepts or returns a secret value):

| Call | Role | Purpose |
|---|---|---|
| `GET /` | ops | five channels: mode, provider, runtime mode, test mode, problems (paths), secret presence (SET / MISSING), live-evaluated checklist, dead-letter counts |
| `GET /catalogue` | ops | providers per channel with the founder values (names, purposes, what to bring) |
| `GET /:channel/:provider/checklist` | ops | the go-live checklist of one provider |
| `POST /validate` | super admin | validate a proposed document (nothing stored or applied) |
| `POST /:channel/test` | super admin | safe test: messaging = allow-listed test send (mock: dev inbox); payments = local signature self-test, **no vendor call and no payment** |
| `GET /dead-letters/list`, `POST /dead-letters/:id` | ops / super admin | inspect, requeue or discard |

The existing Integrations Control Center (mode proposal, drift, connection checks) and the messaging channels console (webhook values, template sync) stay the places for those actions; Stripe, Kiorex Pay and SMTP are new rows there.

## 11. Contract tests (all local, no network)

`npm run test:unit` in `apps/api` includes:

* `provider-contract.payments.unit.spec.ts`: Stripe, Paymob, Fawry and Kiorex Pay through their real HTTP transport against mocks that check auth shape, idempotency key and encoding; signature accept / reject / tamper / replay; refund-once; capture, void, status.
* `provider-contract.messaging.unit.spec.ts`: Meta (template send, 503 retry, 131030 recipient, 429 throttle, bad token, signature, handshake), SES (the mock re-computes the SigV4 signature), Twilio-style (form body, Basic auth, `X-Twilio-Signature`), aggregator (wire format from configuration, DLR HMAC), SMTP against a real SMTP server (AUTH PLAIN / LOGIN, STARTTLS, implicit TLS, 550, 451, unreachable, dot-stuffing, header injection, unsubscribe headers), test mode.
* `channel-config.unit.spec.ts`: secret references and both secret backends against mocks of AWS Secrets Manager and Huawei CSMS, schema and environment policy, inline-secret refusal, hydration, boot fail-closed, checklists, retry policy, the shipped example documents.
* `test/channel-config.int.spec.ts` (`npm run test:integration`): the ops API on the real app, retry and dead letter through the engagement layer against a failing fake vendor, test mode.

The mocks live in `apps/api/test/provider-mocks/`. They model the documented wire format; they do not prove the vendor's production behaviour.

## 11a. Products send through the hub (ADR-101, brief A)

Every Kiorly product (and Kiorex in-process, `CommsService.requestInProcess`) asks the hub instead of holding provider accounts. Code: `apps/api/src/comms/`. Contract: `@kiorly/contracts` 1.28.0+ (`openapi/kiorex-communications.v1.openapi.json`), client `@kiorly/engines` 0.9.0 `commsClient`.

| Piece | What it does |
|---|---|
| `POST /api/v1/comms/v1/requests` | product-key HMAC (`X-Kiorex-Product-Key`, same scheme as the control plane), nonce single-use in the shared `CommsNonce` table, optional source IP allow-list, 32 KiB limit; `Idempotency-Key` must equal the body key; organisation must be bound to the product (`CommsProductConfig.orgIds`); `kiorex.comms_ingress` (launch-locked, OFF) answers 403 `COMMS_DISABLED` |
| Validation | contract schema and catalogue rules, template known for the product (`clinic.*`, `pharmacy.*`, `lab.*`, `radiology.*`, `dental.*`, `kiorex.*`), declared typed variables, PHI guard on the rendered text and variables (`PHI_NOT_ALLOWED`) |
| Idempotency and dedupe | `(product, orgId, idempotencyKey)` unique with a body hash: same body 200 `DUPLICATE`, other body 409; `dedupe.key` inside its window = `SUPPRESSED DEDUPED` |
| Routing (`comms-routing.ts`, pure) | purpose chain, request restriction, recipient preference; hard bounce or complaint removes e-mail for every class; STOP removes the channel except SECURITY and SAFETY; MARKETING one channel; quiet hours schedule RESPECT purposes |
| Send | `MessagingHub.send` per attempt (MessageLog, adapters with their own provider order, real-mode gate, test-mode allow-list, suppression); next channel on failure; attempts recorded; audit rows `comms.*` |
| Status | MessageLog DELIVERED/READ/FAILED -> `Communication` state -> `CommunicationDelivered`/`Read`/`Failed` signed with the product callback secret (`signWebhook`), delivered and retried by the platform outbox (`comms.status_callback`) |
| Other operations | by id, by key (reconciliation), cancel before hand-off, opt-outs (into `CommunicationSuppression`), purposes, usage (messages and units; provider cost absent until reported) |
| Retention | contact points and variables AES-GCM encrypted, purged 7 days after final; nonces purged after 10 minutes (`tick`) |

Built after the core (2 Dec 2026): Radiology and Dental product keys; `CommunicationOptOutRecorded` fan-out to every product that messaged an address (STOP, unsubscribe, bounce, complaint, product, ops); step-timeout fallback (OTP 30 s, SAFETY_ALERT 60 s, others 10 min); ingress budgets (`COMMS_INGRESS_RATE_PER_MIN` 600 per product key, `COMMS_ORG_RATE_PER_MIN` 300 per organisation; 429 with Retry-After); the async `CommunicationRequested` path with the signed `recipientLookup` (`CommsProductConfig.lookupBaseUrl`, `hubKeyId`, `hubKeySecretEnc`); inbound reply routing to the sending product (`callbackUrl` + `/replies`, encrypted in the outbox); template versions and sender profiles with maker-checker (`/api/v1/admin/comms/templates|senders`, an ACTIVE version wins over the built-in registry, so products register their own keys and variables there); ops page `/comms` (messages, templates, senders) and `GET /api/v1/admin/comms/shadow-parity`.

Sender profiles are applied by the adapters (e-mail: approved display name on the platform's verified address and Reply-To, SMTP header or SES ReplyToAddresses; SMS: approved sender id; WhatsApp: shared number). Templates follow contracts 1.33.0: one key per purpose per product (`templateKeyFor`); the table only carries new wording of a catalogue key (same variables) or MARKETING and CONVERSATIONAL_REPLY templates. Cost per message, the scheduled comms audit seal and provider order per purpose are built (see Hub extras below).

**Browser Web Push (`WEB_PUSH`, contracts 1.40.0).** Products send `recipient.webPush` (`subscriptionRef`, `endpoint`, `keys`) in the signed request; the hub routes WEB_PUSH right after PUSH for RESULT_READY, ORDER_UPDATE, PRESCRIPTION_UPDATE, SAFETY_ALERT and STAFF_ALERT, only when the launch-locked flag `kiorex.comms_web_push` is on (off = the channel is unavailable and the chain moves on). The sender (`comms/web-push.sender.ts`) is **simulated only**: one mock MessageLog row per subscription with the push-service host and the opaque `subscriptionRef`, never the endpoint path or keys; an endpoint on `gone.invalid` behaves like a 410 and comes back as `deadSubscriptionRefs` in CommunicationFailed. `WEB_PUSH_MODE` set to anything but `simulated` refuses every send with REAL_MODE_NOT_APPROVED. Real Web Push is not built: it needs a VAPID key pair in the secret store, the RFC 8291 payload encryption and the real-mode approval.

**Hub extras (ADR-101).**
- *Provider order per purpose*: on `sms`, `email` and `whatsapp_messages` the document may carry `purposeOrder`, e.g. `"sms": { "mode": "live", "order": ["aggregator"], "purposeOrder": { "OTP": ["twilio", "aggregator"] } }`. The hub passes it with each message; the channel's failover chain tries the listed providers first and keeps every other provider after them (failover is never removed). Purposes are the contracts `COMMS_PURPOSES`; providers must be known to the channel.
- *Cost per message*: the same channels may carry a rate card, `"rates": { "aggregator": { "currency": "EGP", "perUnitMinor": 25 }, "default": { "currency": "EGP", "perMessageMinor": 30 } }` (whole minor units; `default` applies to any provider without a line, simulated sends included). Each accepted attempt stores its billable units (SMS segments: GSM-7 160/153, Arabic and other UCS-2 70/67; one otherwise) and the cost. `GET /comms/v1/usage` (products) and `GET /admin/comms/costs` (ops console, Communications, Costs tab) total it; a line with any unpriced attempt shows no cost, and nothing is estimated.
- *Audit seal*: the communication audit records (`comms.*` rows) form their own hash chain (`@kiorly/engines` auditChain, chain id `comms`), sealed every hour by the hub and on demand (`POST /admin/comms/audit/seal`, super admin); `GET /admin/comms/audit/verify` recomputes every sealed segment and names the first that fails (Communications, Audit chain tab).
- *OTP codes*: the hub purges an OTP communication's variables as soon as it is final or expired.
- *OTP never as an event*: OTP comes only by signed request (Clinic, and Kiorex Passport as product `kiorex-account` with templates `account.*`; set its product row with `PUT /admin/comms/products/kiorex-account`, `orgIds: ["passport"]`). A `CommunicationRequested` with purpose OTP is refused (FAILED, NO_ROUTE) and its code dropped (contracts 1.44.0).
- *Supplier order links* (contracts 1.43.0): `supplier_order` renders the `link` token as a URL on the product's public page host, `COMMS_LINK_BASE_URL_<PREFIX>` (https only, e.g. `COMMS_LINK_BASE_URL_PHARMACY=https://pharmacy.example/o/`); without it the link is left out and the message points to the supplier portal, so a bare token is never sent.

## 12. Honest gaps

* No live vendor was contacted. Items to verify on the first sandbox run: Paymob capture / void paths (already flagged in the adapter), Fawry hosted-fields signature order (flagged), Stripe event-to-payment mapping (it relies on the signed `client_reference_id` / metadata and on `checkout.session.*` events; confirm with a Stripe test-mode payment), CSMS secret name and response shape, the Egyptian aggregator's real request / response / DLR format (a configuration block, see `vendors/sms-aggregator.ts`).
* SMTP reports acceptance only: no DELIVERED / READ, no bounce webhook; bounces come back as mail to the From address and are suppressed by ops. Prefer SES for volume.
* Huawei: the IAM token supply for CSMS (agency / metadata) is deployment wiring that does not exist yet (NEEDS_HUMAN with the Huawei verification item).
* Failover providers beyond the primary are set in the `MESSAGING_CHANNELS` configuration (maker-checker), not in this document.
* The Clinic, Pharmacy, Lab and Passport repositories keep their own provider env contracts (`docs/PROVIDER_GO_LIVE.md`); this layer is the Kiorex platform's. Porting the same document and secret-reference loader to them is a follow-up.
* `ChannelDeadLetter` covers engagement (queued) messages. OTP sends and payment webhook processing have their own handling (no automatic resend of a code; webhook dedupe).
* Stripe live money is refused by design until the founder sets `STRIPE_ALLOW_LIVE=true` and a decision is recorded.

## 13. What the founder supplies, per provider

Generated from the provider catalogue (`src/channel-config/provider-catalog.ts`); a unit test fails if this section drifts. "Secret reference" = the value goes into the secret store at the path shown, and the document holds only the reference.

<!-- founder-values:begin (generated by scripts/gen-channel-docs.ts, do not edit) -->

### payments

**Paymob Accept (cards, wallets, Egypt)** (`payments.paymob`; modes: simulated, sandbox, live; blocking items: NH-PSP)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `secretKey` | secret reference | required in sandbox and live | `/{product}/{env}/paymob-secret-key` | Paymob dashboard > Settings > Account Info > Secret key (egy_sk_test_... for sandbox, egy_sk_live_... for live). |
| `publicKey` | secret reference | required in sandbox and live | `/{product}/{env}/paymob-public-key` | Same page: Public key (egy_pk_test_... / egy_pk_live_...). |
| `hmacSecret` | secret reference | required in sandbox and live | `/{product}/{env}/paymob-hmac-secret` | Paymob dashboard > Settings > Account Info > HMAC secret. |
| `integrationIds` | setting | required in sandbox and live |  | Paymob dashboard > Developers > Payment Integrations: the numeric id of each card integration (and wallet integration) to offer. |
| `apiUrl` | setting | optional |  | Optional: only if Paymob gives a regional host (default https://accept.paymob.com). |
| `publicBaseUrl` | setting | required in sandbox, live |  | The public https origin of this API (callbacks and return URLs are built from it), e.g. the api host name once DNS exists. |
| `fingerprintPepper` | secret reference | optional | `/{product}/{env}/payment-fingerprint-pepper` | Optional: a random 32+ character secret that hashes card fingerprints (generate it yourself, it comes from nobody). |

**Fawry (reference codes, Egypt)** (`payments.fawry`; modes: simulated, sandbox, live; blocking items: NH-PSP)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `merchantCode` | secret reference | required in sandbox and live | `/{product}/{env}/fawry-merchant-code` | Fawry merchant code (staging code for sandbox, production code for live). |
| `secureKey` | secret reference | required in sandbox and live | `/{product}/{env}/fawry-secure-key` | Fawry security key issued with the merchant code (staging and production differ). |
| `apiUrl` | setting | optional |  | Optional override; defaults to the Fawry staging / production hosts. |
| `publicBaseUrl` | setting | required in sandbox, live |  | The public https origin of this API (callbacks and return URLs are built from it), e.g. the api host name once DNS exists. |
| `fingerprintPepper` | secret reference | optional | `/{product}/{env}/payment-fingerprint-pepper` | Optional: a random 32+ character secret that hashes card fingerprints (generate it yourself, it comes from nobody). |

**Stripe (test mode)** (`payments.stripe`; modes: simulated, sandbox; blocking items: NH-PSP). Test mode only: `live` is not offered. The founder decides separately whether Stripe may ever take live money.

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `secretKey` | secret reference | required in sandbox and live | `/{product}/{env}/stripe-secret-key` | Stripe Dashboard (test mode) > Developers > API keys > Secret key (sk_test_...) or a restricted key (rk_test_...). |
| `webhookSecret` | secret reference | required in sandbox and live | `/{product}/{env}/stripe-webhook-secret` | Stripe Dashboard > Developers > Webhooks > the endpoint > Signing secret (whsec_...). |
| `allowLive` | setting | optional |  | Leave unset. Stripe is a test-mode provider; live keys are refused unless the founder deliberately sets this to true. |
| `publicBaseUrl` | setting | required in sandbox, live |  | The public https origin of this API (callbacks and return URLs are built from it), e.g. the api host name once DNS exists. |
| `fingerprintPepper` | secret reference | optional | `/{product}/{env}/payment-fingerprint-pepper` | Optional: a random 32+ character secret that hashes card fingerprints (generate it yourself, it comes from nobody). |

**Kiorly Pay gateway (neutral contract)** (`payments.kiorex_pay`; modes: simulated, sandbox, live; blocking items: NH-PSP)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `apiUrl` | setting | required in sandbox and live |  | Base URL of the Kiorly Pay gateway for this environment (set by whoever deploys it; no vendor involved). |
| `apiKey` | secret reference | required in sandbox and live | `/{product}/{env}/kiorexpay-api-key` | API key the gateway issues to this deployment (you generate it on the gateway side). |
| `webhookSecret` | secret reference | required in sandbox and live | `/{product}/{env}/kiorexpay-webhook-secret` | Shared webhook signing secret, at least 16 characters (you generate it; the gateway is configured with the same value). |
| `publicBaseUrl` | setting | required in sandbox, live |  | The public https origin of this API (callbacks and return URLs are built from it), e.g. the api host name once DNS exists. |
| `fingerprintPepper` | secret reference | optional | `/{product}/{env}/payment-fingerprint-pepper` | Optional: a random 32+ character secret that hashes card fingerprints (generate it yourself, it comes from nobody). |

### whatsapp_messages

**WhatsApp Business Cloud API (Meta)** (`whatsapp_messages.meta`; modes: simulated, sandbox, live; blocking items: NH-WA)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `accessToken` | secret reference | required in sandbox and live | `/{product}/{env}/whatsapp-access-token` | Meta Business > System user > permanent access token with whatsapp_business_messaging and whatsapp_business_management. |
| `phoneNumberId` | setting | required in sandbox and live |  | WhatsApp Manager > API Setup > Phone number ID (not the phone number itself). The Meta test number works for sandbox. |
| `appSecret` | secret reference | required in sandbox and live | `/{product}/{env}/whatsapp-app-secret` | Meta app > Settings > Basic > App secret (signs every webhook with X-Hub-Signature-256). |
| `verifyToken` | secret reference | required in sandbox and live | `/{product}/{env}/whatsapp-verify-token` | A random string you choose (16+ characters); type the same value in the Meta webhook setup page. |
| `wabaId` | setting | required in live |  | WhatsApp Business Account ID (template submission and sync use it). Applied from the environment document; a value saved in the MESSAGING_CHANNELS configuration (maker-checker) takes precedence. |
| `apiUrl` | setting | optional |  | Optional override of https://graph.facebook.com/<version>. |
| `testAllowlist` | setting | required in sandbox |  | Sandbox only: comma list of the internal phone numbers (E.164) that may receive messages while the channel is in sandbox mode (the founder's and testers' own). |

### whatsapp_bot

**WhatsApp assistant on the same Cloud API number** (`whatsapp_bot.meta`; modes: simulated, sandbox, live; blocking items: NH-WA, NH-LLM). No credentials of its own: it rides on whatsapp_messages. The LLM fields are optional; empty = deterministic bot.

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `assistantBaseUrl` | setting | optional |  | Only for the AI-assisted bot: the LLM endpoint. Leave empty to keep the deterministic booking state machine (no LLM, the default and the safe launch state). |
| `assistantModel` | setting | optional |  | Only for the AI-assisted bot: model name. Leave empty for the deterministic bot. |
| `assistantApiKey` | secret reference | optional | `/{product}/{env}/assistant-api-key` | Only for the AI-assisted bot: the LLM API key (after DPA and data-residency sign-off, NH-LLM). |

### email

**Amazon SES** (`email.ses`; modes: simulated, sandbox, live; blocking items: NH-EMAIL)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `apiUrl` | setting | required in sandbox and live |  | The SES region endpoint, e.g. https://email.eu-central-1.amazonaws.com (the region where the domain is verified). |
| `accessKey` | secret reference | required in sandbox and live | `/{product}/{env}/ses-smtp-credentials` | An IAM user limited to ses:SendEmail; store ONE secret whose value is <ACCESS_KEY_ID>:<SECRET_ACCESS_KEY>. |
| `senderId` | setting | required in sandbox and live |  | The From address on the verified domain, e.g. the no-reply or care address. |
| `webhookSecret` | secret reference | required in sandbox and live | `/{product}/{env}/ses-webhook-secret` | A random 16+ character password you choose; it goes in the SNS subscription URL (basic auth) for bounce and complaint notifications. |
| `configurationSet` | setting | optional |  | Optional SES configuration set name that publishes delivery / bounce / complaint events to SNS. |
| `testAllowlist` | setting | required in sandbox |  | Sandbox only: comma list of the internal e-mail addresses that may receive messages while the channel is in sandbox mode (the founder's and testers' own). |

**SMTP relay (authenticated submission)** (`email.smtp`; modes: simulated, sandbox, live; blocking items: NH-EMAIL). SMTP reports acceptance only: no DELIVERED / READ and no bounce webhook. Prefer SES for production volume.

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `host` | setting | required in sandbox and live |  | The relay host name from your mail provider (e.g. the SES SMTP endpoint, the hosting mail server). |
| `port` | setting | optional |  | Port: 587 (STARTTLS, default) or 465 (TLS). |
| `secure` | setting | optional |  | starttls (default) or tls. `none` is refused except on loopback. |
| `user` | setting | required in sandbox and live |  | SMTP user name from the provider. |
| `password` | secret reference | required in sandbox and live | `/{product}/{env}/smtp-password` | SMTP password from the provider. |
| `senderId` | setting | required in sandbox and live |  | The From address the relay allows you to send as. |
| `testAllowlist` | setting | required in sandbox |  | Sandbox only: comma list of the internal e-mail addresses that may receive messages while the channel is in sandbox mode (the founder's and testers' own). |

### sms

**Regional SMS aggregator (Egypt)** (`sms.aggregator`; modes: simulated, sandbox, live; blocking items: NH-SMS)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `apiUrl` | setting | required in sandbox and live |  | The aggregator HTTP API base URL from your contract. |
| `apiKey` | secret reference | required in sandbox and live | `/{product}/{env}/sms-api-key` | The aggregator API key / token. |
| `senderId` | setting | required in sandbox and live |  | The registered sender id (alphanumeric, e.g. the approved brand name). |
| `webhookSecret` | secret reference | required in sandbox and live | `/{product}/{env}/sms-webhook-secret` | Secret the aggregator uses to sign delivery receipts (16+ characters). |
| `testAllowlist` | setting | required in sandbox |  | Sandbox only: comma list of the internal phone numbers (E.164) that may receive messages while the channel is in sandbox mode (the founder's and testers' own). |

**Twilio-style SMS (Twilio, or any API compatible with its Messages resource)** (`sms.twilio`; modes: simulated, sandbox, live; blocking items: NH-SMS)

| Field | Kind | When | Secret path purpose | What the founder supplies |
|---|---|---|---|---|
| `apiKey` | secret reference | required in sandbox and live | `/{product}/{env}/sms-api-key` | Twilio Console: store ONE secret whose value is <AccountSid>:<AuthToken> (test credentials for sandbox). |
| `senderId` | setting | required in sandbox and live |  | Twilio sending number (E.164) or alphanumeric sender id or Messaging Service SID. |
| `publicWebhookUrl` | setting | required in sandbox and live |  | The exact public https URL Twilio will call for status callbacks (Twilio signs this URL). |
| `apiUrl` | setting | optional |  | Optional: only for a Twilio-compatible vendor with another host (default https://api.twilio.com). |
| `testAllowlist` | setting | required in sandbox |  | Sandbox only: comma list of the internal phone numbers (E.164) that may receive messages while the channel is in sandbox mode (the founder's and testers' own). |

<!-- founder-values:end -->

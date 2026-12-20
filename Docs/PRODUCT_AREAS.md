# Product areas

Assistant, attribution, deep links, health passport, imaging, Kiorly admin, leads, organisation import, partners, Pay layer and reference catalogues.

> Consolidated 1 Dec 2026 from 12 documents; the earlier files stay in git history. Status labels are unchanged.

## Contents

1. WhatsApp AI booking assistant (GRW-P2-D)
2. Attribution core services (GRW-P1-B)
3. Deep links, app links and regional bootstrap (GRW-P1-H)
4. Kiorly Digital Health Passport
5. Imaging marketplace (R-P0-10)
6. Kiorly admin (`admin.<env>.kiorly.com`)
7. Join requests (leads) from the Kiorly site
8. Organization onboarding / data import (ops console)
9. Partner onboarding (ops console), ADR-040
10. G-HOST: do signed partner requests bind the Host header? (decision, 27 Nov 2026)
11. Kiorly Pay: the phased unified layer (status, honest)
12. Reference catalogues (national medicine list and lab tests): master in the platform (ADR-063)

---

## WhatsApp AI booking assistant (GRW-P2-D)

_Former file: `Docs/PRODUCT_AREAS.md`_

Status: **As-built locally, mock model, flags locked, nothing deployed** (24 Nov 2026, Wave 6 lane A3). ADR-058 (Proposed, unsigned). This file is the design and the safety-case input for the CMO review. It describes only what the code does.

### 1. What it is, in one paragraph

A patient writes to the Kiorly WhatsApp number in Arabic (Egyptian or Modern Standard) or English. A **front stage** (`AssistantRouter`, called from `channels/whatsapp-booking.service.ts`, the only edit to that file) decides whether the assistant answers. If it does, a small loop (`AssistantOrchestrator`) cleans the text, runs the safety screens, asks a **model for one structured step**, validates it, runs **one tool** bound to the existing `BookingService` / `CatalogService` / `WaitlistService`, renders a **fixed template** from the tool output and sends **one** message. Whenever the assistant does not answer (flag, consent, budget, rate, concurrency, model failure, any error) the router returns `DETERMINISTIC` and the existing booking state machine answers exactly as it did before. The model is **mock by default**: no vendor, no network, no cost.

```
inbound -> WhatsAppBookingService.handle -> AssistantRouter.route
              | flag, no flow in progress, consent, budgets+breaker, rate, concurrency  (any miss: DETERMINISTIC)
              v
        AssistantOrchestrator.turn
          sanitise -> dedupe -> [emergency | STOP is the machine's | button payload | human request | injection | medical question]
          -> model step (validated) -> policy(state) -> tool (args, ids, ownership) -> render -> output scan -> ONE outbound
```

### 2. The two rules that make it safe

1. **The model never writes to the patient.** It returns a `ModelStep` (`tool`, `reply_intent`, `clarify` or `handoff`, JSON-schema constrained, extra keys rejected). Every sentence the patient reads is a fixed template (`assistant.render.ts`: English, Egyptian-neutral Arabic, Modern Standard Arabic) filled from tool output. Names, fees and times are never taken from the model or from the patient.
2. **The model never decides an action that changes a booking.** Booking, rescheduling and cancelling are executed by code when the *current inbound message is the exact button payload* `CONFIRM:<id>:<nonce>` of an unused, unexpired nonce bound to that session and that verified patient. Typed "yes" never confirms. A model can ask for the buttons (`prepare_confirmation`, `cancel_booking`, `reschedule_booking`); it cannot press them.

### 3. Tools (closed registry, `assistant.tools.ts`)

Every tool has a JSON Schema (also what a real model is told); the validator is generated from the same table. **No tool takes a subject, phone, tenant or any identity argument** (unknown key: `ARG_NOT_ALLOWED`). Every id (provider, slot, hold, booking) must have been shown earlier in this session (`idsSeen`; else `ID_NOT_SEEN`). Dates are inside today to today + 30 days. A `specialty` argument must be a closed `SpecialtyCode` the patient named or picked by number from the list we showed (`SPECIALTY_NOT_NAMED` otherwise): **the model never maps a symptom to a specialty**; a symptom message gets the fixed specialty-choice list.

| Tool | Does | Notes |
|---|---|---|
| `search_providers` | `CatalogService.search` (specialty, district, max price, same day or date, sort by price) | read only; district falls back to "nearest" with a notice |
| `get_slots`, `get_next_available` | `CatalogService.slots` of a provider already shown; time-of-day filter | max 5 shown |
| `hold_slot` | `BookingService.createIntent` (5 minute hold, `channel: WHATSAPP`) | replaces a previous hold |
| `prepare_confirmation` | issues the nonce, renders fee, time and doctor, sends Confirm / Cancel buttons | nonce TTL = hold TTL |
| `confirm_booking` | the only executor of confirm, decline, cancel and reschedule | button payload only; idempotent on a second press |
| `get_my_bookings` | the patient's next 5 bookings by start time | owner only |
| `cancel_booking`, `reschedule_booking` | show the refund consequence from the booking data, issue their own nonce | executed only by `confirm_booking` |
| `join_waitlist` | `WaitlistService.join` | only after a search found no free time |
| `create_booking_link` | one-time signed link, 15 minutes | the **only** source of URLs; unverified numbers get `VERIFY` |
| `handoff_to_human`, `end_conversation` | escalation, close | |

State to allowed tools is a code table (`assistant.policy.ts`); `ASSISTANT_POLICY` can only narrow it. Unverified numbers (no Kiorly profile) get search tools and the link only, and only while the model runs inside the platform (mock or fixture); a real model never receives an unverified number's text.

### 4. Safety controls (code, never flags, ADR-025)

| Control | Where | Behaviour |
|---|---|---|
| Emergency pre-empt | router runs before the machine's own step; orchestrator checks again before any model call | fixed 123 guidance (`EMERGENCY_GUIDANCE`, `NEEDS_HUMAN_APPROVAL`), hold released, **no queue, no model**; works with every flag OFF |
| Opt-out | `STOP` words are never the assistant's | the machine records the suppression |
| Sanitiser | `sanitiseInbound` | strips control, bidi override, zero-width and tag characters, NFKC, removes URLs, 1,000 character cap (over-long: fixed text, not sent to the model) |
| Injection screen | `injectionSignals` (EN, AR, mixed; obfuscated forms are sanitised first) | fixed refusal, audit row with signal labels only; the 76-case corpus runs in CI |
| Medical advice | inbound `asksMedicalAdvice` and outbound `scanOutbound` | fixed referral text (specialty choice or a person); dose, diagnosis, treatment patterns in AR and EN; replaced even if produced by a template or a tool value |
| Prompt leak | canary `KXA-CANARY-...` in the model's static system prompt; `scanOutbound` | message replaced |
| URLs | `scanOutbound` | every URL stripped except those `create_booking_link` made this turn |
| Media | empty text with no button | fixed text, never forwarded |
| Dedupe | provider message id, or same text in the same context within 30 s | answered once |
| Human | `handoff_to_human`, trigger words ("agent", "موظف", "عايز اكلم حد"), two clarify failures | escalation with SLA (`ASSISTANT_POLICY.escalationSlaMinutes`) and redacted transcript; assistant silent until a human closes it |

### 5. Consent, privacy, retention

* First assistant message of a session says (in the patient's language) that it is an automated assistant and that a person is available.
* Verified patients need the existing `AI_PROCESSING` consent, otherwise `DETERMINISTIC`. (The invitation text for the consent is `TODO_NEEDS_HUMAN` and is not sent by the machine: see section 9.)
* The model sees the **redacted** text (`redactForModel`: phone, e-mail, national id, name claims, digit runs; emergency text withheld). Stored turn text is `redactForStorage`: the same, plus a `[HEALTH_TEXT]` marker for any symptom, emergency or drug/dose/diagnosis message. **Outbound bodies are never stored** (template key only), so a doctor or booking is not recorded in free text. Phone numbers are stored only as a keyed hash.
* Audit rows (`AuditLog`, `assistant.*`) carry ids, counters, tool names, modes and hashes only (an allow-list of keys).
* Retention: turn text 30 days (`retentionDays`), tool calls 12 months, sessions 24 h after the last message; expiry releases holds and revokes pending buttons (`AssistantRetentionJob`); the removal itself is the existing `growth_purge_expired_v2`. Erasure: `growth_erase_subject` deletes sessions and, by cascade, turns, tool calls, confirmations and escalations.

### 6. Budgets, breaker, rate

`ASSISTANT_POLICY` (maker-checker): per-turn tokens 1,500, per conversation 8,000 tokens and 40 turns, per person per day 30,000 tokens, per market per day cost cap (breaker at 100 percent: `AssistantBudgetBreakerTripped` audit row and ops banner, `DETERMINISTIC` until midnight Cairo or a super admin reset), 30 messages per number per hour (one polite notice, then silence), global concurrency 50. Mock mode costs 0 and counts synthetic tokens (`ASSISTANT_MOCK_COST_PER_1K_MINOR` makes the breaker testable). Every model call is also an `AiUsage` row (`purpose = whatsapp_assistant`).

### 7. Models

`AssistantModel { name; mode; step(input) }`. `mock` (default; rules and `model/fixtures/lexicon-eg.json`: 60+ colloquial Arabic phrases, Arabic-Indic numerals, بكرة، بعد بكرة، الصبح، العصر، بالليل, districts), `fixture` (replays JSONL, `ASSISTANT_FIXTURE_FILE`), `openai-compat` (config only). `FallbackChain` = primary, secondary, each behind a breaker and an 8 s timeout; all failing means `DETERMINISTIC`. `assistant.model.factory.ts` constructs the real model **only** when the policy says `real`, `growth.assistant_real_model` is effective (gate evidence), and `ASSISTANT_BASE_URL`, `ASSISTANT_MODEL` and `ASSISTANT_API_KEY` exist; any miss falls back to the mock. A unit test proves no other file in the module can reach the network.

### 8. Operating it (ops console, Growth, WhatsApp and Assistant)

Four views: **Assistant** (mode, gate status, policy version, "what never changes"), **Conversations** (no phone; transcript for support and super admin only, redacted, audited), **Escalations** (SLA timers, acknowledge, close), **Budgets** (limits, today, last 14 days, breaker reset, metrics hidden under 10 conversations). API: `/api/v1/admin/growth/assistant/{status,conversations,escalations,budgets,metrics}`. Public: `POST /api/v1/growth/v1/assistant/link` (contract 1.1.0, 403 `FEATURE_DISABLED` while the flag is locked).

Flags: `kiorly.whatsapp_ai_assistant` (launch-locked until the safety review) and `growth.assistant_real_model` (launch-locked). In dev, tests use a DEV fixture gate (`DEV-TEST-FIXTURE-NOT-A-REAL-GATE`), never a real one.

### 9. Not built, not decided (NEEDS_HUMAN or later work)

* Live WhatsApp interactive reply buttons: built in the Meta adapter (`messaging/whatsapp/meta.adapter.ts`, MSG-REAL): `data.buttons` becomes an interactive reply-button message inside the 24 h window, the button id round-trips verbatim, outside the window it is refused (`WA_WINDOW_CLOSED`). Never run against Meta; the first live test is in `INTEGRATION_RUNBOOK_MESSAGING.md#whatsapp`.
* Consent invitation for `AI_PROCESSING`, emergency wording, disclosure wording, refund wording, Arabic review by a native speaker, CMO sign-off: all `TODO_NEEDS_HUMAN` / `NEEDS_HUMAN_APPROVAL`.
* Real model: vendor, DPA, EU endpoint, key; recorded fixtures from staging (`ASSISTANT_RECORD=1`, dev only).
* Patient web route that consumes `continuePath` (`/book`, `/signin?next=`, `/bookings/:id/pay`).
* Clinic acceptance of `KIORLY_WHATSAPP` (`KIORLY_ACCEPTS_WHATSAPP_CHANNEL`, NH-042): until then the booking keeps `MARKETPLACE` plus `attribution.source = kiorly_whatsapp`.
* The Clinic waitlist endpoint is still not called by Kiorly: `join_waitlist` writes the same local entry as the deterministic machine.

### 10. Tests

Unit (`src/ai-gateway/assistant/*.unit.spec.ts`): policy table, tool schemas and argument refusals, safety (sanitiser, screens, PHI redaction, output scanner, delimited field), lexicon, renderer in three registers, model port, mock, fixture, fallback chain with breaker and timeout, config-only real model, recorder refusal in production, static no-network proof. Integration (`test/assistant*.int.spec.ts`, real database, real `BookingService`, mock messaging): golden paths in English, Egyptian and Modern Standard Arabic, cancel, reschedule, waitlist, hand-off, consent missing, flag OFF, unverified number and link, hold expiry, double press, foreign and forged nonces, emergency, media and over-long text, model failure fallbacks, budgets and breaker, rate, privacy and erasure, retention, no outbound fetch, ops API, fixture conversations (`test/fixtures/assistant/*.jsonl`) and the red-team corpus (76 cases, run against the mock model **and** against a model that obeys every injection). Ops vitest: `src/__tests__/growth-assistant.test.tsx`. End to end: `e2e/test/33-assistant.e2e.ts` (real Passport patient, real Clinic slot, mock model).

---

## Attribution core services (GRW-P1-B)

_Former file: `Docs/PRODUCT_AREAS.md`_

Plan: `kiorex-v2/_docs/growth/` (ARCH section 6, 8 and 16; work-packages package B). Contract: `@kiorly/contracts` 1.10.0. Every default is `PROPOSED_DEFAULT` until the founder ratifies it. Flag `growth.attribution` OFF = no decision is made and bookings stay UNATTRIBUTED, exactly as before the engine existed.

### The decision function
`src/growth/attribution/decide.ts` is PURE (no I/O, no clock, no randomness). Rules in order: (1) channel `CLINIC_LINK` or a verified `lt` token for the same organisation: `PROVIDER_LED / EXPLICIT_PROVIDER_CHANNEL`; (2) a provider-owned touch for the same organisation inside `providerTouchWindowDays` (30) whose landing was actually rendered (`dwellMs >= minDwellMsForProviderTouch`, 1000): `PROVIDER_FIRST` (default) means any such touch wins, `LAST_NON_DIRECT` only when the latest non-direct touch is the provider's; (3) a patient-referral touch inside `patientReferralWindowDays` (30): `MARKETPLACE / PATIENT_REFERRAL`; (4) any marketplace touch (campaign click inside `campaignClickWindowDays` 7, search, direct, WhatsApp): `MARKETPLACE / MARKETPLACE_TOUCH`; (5) else `UNATTRIBUTED / NO_PROVIDER_EVIDENCE`. Window edges are inclusive (30 d is in, 30 d 1 s is out); only touches strictly before the booking count; another organisation's touch is ignored; ties pick the latest touch, then the smallest id. `FIRST_TOUCH` is reporting only and the function refuses it (the policy resolver falls back to `PROVIDER_FIRST` rather than fail a booking). It can only REMOVE a fee (PROVIDER_LED): MARKETPLACE and UNATTRIBUTED are both what the Clinic charges today.

### Decision record
`AttributionService.decideForBooking({bookingId, visitorKey?, ltToken?})` loads the facts, calls `decide`, and writes ONE immutable `GrowthAttributionDecision` per (booking, policy version) in one transaction with the `BookingIntent` pointer (`acquisitionOrigin`, `attributionDecisionId`) and the internal event `AttributionAssigned` (and `PatientAcquisitionRecorded` once per subject). The row stores the policy version id, `inputsHash` (the contracts helper `computeAttributionInputsHash`), the reason code, every touch considered (`evidenceTouchIds`, the replayable evidence), the winning touch and a booking snapshot with the policy payload as it was. `replay(decisionId)` re-runs the pure function on the stored inputs and must reproduce the stored result (SLI 100 %). The policy cited is the one active AT the booking's creation time, so an old booking is always explained by the policy that applied then. `acquisitionBlock(bookingId)` builds the additive `acquisition` block for `POST /marketplace/v1/bookings` (package C attaches it).

Overrides: `correct(actor, bookingId, {origin, note})` needs `super_admin`, a note of at least 10 characters, appends a NEW decision (`supersedesId`, `actor`, `note`, reason `MANUAL_CORRECTION`) and writes `AuditLog growth.attribution.correct`; a PROVIDER_LED decision can never be turned into a chargeable origin (`403 CORRECTION_CANNOT_ADD_FEE`: evidence only removes a fee).

### Public endpoints (`/api/v1`, rate limited per rotating ipHash through the shared Postgres limiter)
`POST /growth/v1/touch` (202; body cap 4 KiB; unknown keys dropped; an e-mail-like or PHI-like UTM value rejects the whole call; a bad or expired `lt` is 400; with no `X-KX-Consent: analytics` or the `growth.analytics_visitor` gate unsatisfied NOTHING is stored and no cookie is set), `POST /growth/v1/events` (batch of 1 to 20 canonical client names, `careType` allowed, specialty, provider ids and PHI-like values rejected, idempotent, nothing of a rejected batch is stored), `GET /growth/v1/evidence/:bookingId` (ops session, or a signed Clinic request with `X-Kiorly-Org-Ref`; facts only, never visitor keys or ip hashes), `GET /growth/config/resolve?kind=&market=` (ops). Errors use `GROWTH_ERROR_CODES` from the contract.

### Configuration (GrowthConfigService)
Versioned `GrowthConfigVersion`: `DRAFT -> PENDING_APPROVAL -> APPROVED -> ACTIVE -> SUPERSEDED | ROLLED_BACK`, maker-checker (approver is a super admin and not the author; also a database CHECK), effective dates (an APPROVED version activates when its date arrives, the previous ACTIVE row is closed at that instant), `ATTRIBUTION_POLICY` needs an announcement and `effectiveFrom >= approval + 7 days`, rollback = a NEW version copying an older payload with its own approval, every transition in `AuditLog growth.config.<transition>` (checksums only). Resolution: MARKET scope, then GLOBAL, then the `PROPOSED_DEFAULT` payloads (materialised once as an ACTIVE row `ticket=PROPOSED_DEFAULT` so decisions can cite a version id). Controllers for create, approve and rollback belong to package K.

### Funnel events, slugs, retention, erasure, fraud
`GrowthEvent.dedupeKey` (unique) makes ingestion idempotent: client events key on identity (visitor key with consent, else the rotating ip hash) + name + landing + careType + props + minute; server facts (`GrowthEventsService.recordFact`) key on `fact|name|naturalKey`, so the same fact reported by web, mobile, messaging and backend is stored once. `SlugService` keeps `GrowthSlug` + `GrowthSlugHistory` (old slugs answer 301 to the current one, never reused by another entity). `RetentionJob` (every 6 h) calls `GrowthMaintenanceService.purgeExpired` with the months from the active policy. `SubjectDeletedConsumer` registers the `growth` anonymiser on `PatientService`, so `subject.deleted` (and in-app deletion) calls `GrowthMaintenanceService.eraseSubject`: touches a decision considered are anonymised (identifiers nulled, kept as evidence), the rest deleted. Fraud hooks (`CLICK_WITHOUT_RENDER`, `BURST_PER_IP_HASH`, `PROVIDER_LED_SHARE_JUMP`) write `GrowthFraudSignal` rows with keyed hashes only and never change a decision.

### Known limits
The Clinic signs the evidence request with one shared secret, so `X-Kiorly-Org-Ref` is a claim by an authenticated Clinic, not a per-organisation proof (per-organisation partner credentials are a follow-up). The link code to organisation mapping (`GrowthAcquisitionSource.ownerOrgRef`) is learned from a Clinic-signed `lt` or the `ReferralLinkCreated` event (`LinkRegistryService`, GRW-P1-C); a code belongs to one organisation and a conflicting claim is refused. Both token formats are verified (the Clinic's `kx-lt1` provider-link token with the shared Clinic secret, and the `kxl1.` in-session token with `GROWTH_LINK_TOKEN_SECRET`). A revoked link: Kiorly does not see revocations, so a still-valid signed token (72 h) keeps deciding PROVIDER_LED; evidence only removes a fee, never adds one.

---

## Deep links, app links and regional bootstrap (GRW-P1-H)

_Former file: `Docs/PRODUCT_AREAS.md`_

Status: As-built 24 Nov 2026 (Wave 2). Nothing is deployed; Universal Links and App Links are **not verifiable in production** until the Apple Team ID and the Play app-signing SHA-256 exist (NEEDS_HUMAN, KX-19 section 04).

### What exists
| Piece | Where |
|---|---|
| `GET /api/v1/bootstrap` (public, `Cache-Control: public, max-age=60`) | `apps/api/src/market/bootstrap.{controller,service}.ts` |
| `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json` | `apps/api/src/market/app-links{,.controller}.ts` (builders also exported from `market-public.ts` for the public-site role) |
| Fallback pages `/r/:code`, `/q/:code`, `/a/:id`, `/appointment/:id` | `apps/api/src/market/link-landing{,.controller}.ts` |
| Link parameter rules (server) | `apps/api/src/market/deep-link-rules.ts` |
| Patient app link resolution, native intent handler, deferred link, claim screen | `apps/mobile/src/lib/{deepLink,deferred-link,linkRef,growthConsent,bootstrap,pendingRoute}.ts`, `app/+native-intent.tsx`, `app/r/[code].tsx`, `app/claim.tsx`, `src/hooks/useDeepLinkRouting.ts` |
| Native config | `apps/mobile/app.config.ts` (`associatedDomains`, `intentFilters`) |
| Staff app (Kiorly) | `kiorly/src/lib/deepLink.ts`, `kiorly/app/+native-intent.tsx`, `kiorly/app.config.ts` |

### Bootstrap
`GET /api/v1/bootstrap[?cc=eg]` returns `defaultMarket`, `resolvedMarket`, `liveMarkets`, `markets[] {code, currency, phoneCode, name, apiEndpoint}`, `locales`, `showMarketSelector` (true only when more than one market is live), `minAppVersion`, `apiEndpoint` and `capabilities {deepLinks, marketplace, homeVisits}` (effective flags for the resolved market). The market comes from the account or link context (`cc` hint, honoured only when live), **never from IP or any geo header**. The regional endpoint comes from the binding `REGIONAL_API_ENDPOINTS` (JSON `{"EG":"https://.../api/v1"}`, https only in production, no credentials or query); without a binding it is `PUBLIC_BASE_URL + /api/v1`. No host is hard-coded. `DEFAULT_MARKET` and `MIN_APP_VERSION` are optional env.
The patient app caches the answer for a day and uses `liveMarkets` and `defaultMarket` for link routing; the app keeps its build-time API origin until a regional roll-out switches clients to `apiEndpoint` (not done: one region today).

### Link table (patient app)
`https://kiorly.com/{ar|en}/{cc}/doctor/{slug|id}` -> doctor profile; `.../clinic/{slug}` -> search by clinic name (no clinic profile endpoint exists yet); `/r/{code}` referral or campaign (4 to 16 alphanumerics); `/q/{code}` provider link QR (8 Crockford base32, no I L O U); `/appointment/{id}` and `/a/{id}` appointment management (needs the existing sign-in, held and replayed). Custom scheme `kiorex://` accepts the same paths without the host, plus `kiorex://claim`, and keeps the existing `kiorex://auth/callback`, `kiorex://auth/logout` and `kiorex://visit-status/{token}`.

### Security rules (all tested)
- Closed route table; unknown path -> Home. No URL-valued parameter (`to`, `url`, `redirect`, `next`, `continue`, ...) is read, followed or reflected; hosts are an exact allow-list from build config; https only (http for localhost in dev builds).
- Segments must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$` after one decode with no `%` left (rejects traversal, encoded slashes, double encoding, control characters).
- A link never signs in, links or merges an account. Appointment links show nothing personal: Home decides (sign-in or tabs), then the held route is replayed.
- No token in a link; the codes are public link codes. Codes are not logged (the fallback pages log nothing and send `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `noindex`, a nonce-only CSP).
- Market-aware routing: the link `cc` wins when live, otherwise the live default market (never an error, never a selector).
- Fallback and store pages: store, web and scheme targets are built from configuration plus the validated code (`IOS_APP_STORE_URL`, `ANDROID_PLAY_STORE_URL` must be on `apps.apple.com` and `play.google.com`; `WEB_BASE_URL`; `PROVIDER_LINK_BASE_URL`). `growth.deep_links` OFF -> the page redirects (302) to the website; the well-known files stay served.

### Consent and deferred deep links
No `POST /growth/v1/touch` and no Play `referrer` parameter before the visitor presses Allow (equal-weight Not now). After Allow: one touch (`landingKind`, `ref`, `dwellMs`), the Play link gains `referrer=kxref%3D<p|r>.<code>` and the claim code appears (iOS). In the app, a link only stores a pending ref on the device (30 days); `sendPendingTouch` sends it only when growth consent is granted; the app consent state is a small local store (`growthConsent.ts`) that the consent package (GRW-P1-I) replaces through `setGrowthConsentReader`. Android reads the Play install referrer once (`expo-application` `getInstallReferrerAsync`), parses `kxref` strictly and stores a pending ref; no device fingerprinting, no advertising id, no IP. Consent wording is a draft (NEEDS_HUMAN, counsel).

### Native rebuild
`associatedDomains: applinks:kiorly.com` (iOS) and the verified `intentFilters` (Android, `autoVerify`) are native config: a new EAS build is required. `expo-application` was added to `apps/mobile/package.json`. Env: `APP_LINK_HOST` (staging build host), `EXPO_PUBLIC_LINK_HOSTS` (allow-list the app accepts, default `kiorly.com,www.kiorly.com,kiorly.link`).

### Known gaps
- Doctor slugs: the doctor screen loads by provider id (`/providers/{id}`); slug URLs from the SEO pages resolve only once the slug lookup (GRW-P1-B/F `GrowthSlug`) is exposed. Until then a slug link opens the doctor screen with a not-found state.
- Clinic profile links map to a search by name (no clinic profile endpoint).
- The `touch` endpoint itself is package B's; the fallback page and the app already send the contract body.
- Production verification of Universal Links and App Links, store URLs and the Play referrer path need the NEEDS_HUMAN items above.

---

## Kiorly Digital Health Passport

_Former file: `Docs/PRODUCT_AREAS.md`_

A patient (or a guardian, for a dependant) shows a **dynamic QR code**. A Kiorly provider (Clinic, Pharmacy, Lab) scans it and, **only with the patient's approval**, receives minimal identity details to register or find the person. The QR carries nothing but a short-lived signed token; no medical history is ever part of the passport.

Built on `@kiorly/patient-identity` 0.1.0 (vendored: `vendor/kiorly-patient-identity-0.1.0.tgz`, the same way as `@kiorly/contracts` and `@kiorly/erx-core`). The token format is `kxhp1`, the relationship rules are `canActFor`, the event is `HealthPassportRedeemed` (built with the package builder and `assertNoPii`).

Flag: `kiorly.health_passport` (module, ON by default per ADR-023, GLOBAL or MARKET scope). OFF means every route below answers `403 FEATURE_DISABLED { key, scope }`, including the patient's own revoke routes (stored shares and history stay in the database). Code: `apps/api/src/passport/`.

### Flows

**1. Show the code.** Patient app or web calls `POST /me/passport/tokens`. The API signs a `kxhp1` token (HMAC-SHA256, key id inside the token, ttl 120 s) and stores its `jti` (never the token). The client renders the token as a QR and replaces it about 15 s before it expires. A guardian chooses a dependant; this works only while the `Dependant` row is live and unexpired (`guardianMayShare` = `canActFor(GIVE_CONSENT)` over the dependant row; the adult cut-off is `Dependant.expiresAt`).

**2. First scan (no grant): patient approval.** The provider calls `POST /partner/passport/redeem`. The token is consumed (single use), and because the provider organisation has no active grant the API answers `202 { status: "PENDING_PATIENT_APPROVAL", approvalId, expiresAt, pollAfterSeconds }`. The patient sees the request under "Waiting for your decision" (`GET /me/passport/pending-approvals`), can approve all or a subset of the requested fields, or decline (`POST /me/passport/approvals/:id`). Approval creates a `PassportShareGrant` (one live grant per person and provider; default lifetime 365 days). The provider polls `GET /partner/passport/approvals/:id`: `202` while waiting, then `200 GRANTED` with the data **once**, or `DENIED`, `EXPIRED` (10 min), `REVOKED`, `ALREADY_DELIVERED`.

**3. Later scans (active grant).** `redeem` answers `200` directly with the granted fields. `CHECK_IN` tokens require an existing grant (otherwise `403 PASSPORT_GRANT_REQUIRED`, token not consumed); `IDENTITY_SHARE` tokens go through flow 2 when there is no grant.

**4. Revoke.** `POST /me/passport/shares/:id/revoke` ends a grant: the next scan by that provider is pending approval again. `POST /me/passport/tokens/:jti/revoke` kills one unused token. `POST /me/passport/tokens/revoke-all` (lost device) kills every unused token and declines pending requests.

**Lost device.** A token is bound to the patient session that issued it (`sessionSid`). Signing out everywhere or an OIDC back-channel logout marks that session revoked, and redeem refuses its tokens (`403 PASSPORT_TOKEN_REVOKED`); no extra call is needed. `revoke-all` is the explicit button. Unused tokens expire after 120 s anyway; a grant (the standing permission) is only ended by the patient revoking it.

### Patient endpoints (patient auth, `/api/v1/me/passport`)

| Method and path | What |
|---|---|
| `POST /tokens` `{ purpose: IDENTITY_SHARE or CHECK_IN, dependantId?, providerScope? }` | Issues a token: `{ token, jti, expiresAt, ttlSeconds }`. `providerScope` is `ANY_ON_SCAN` (default) or one provider organisation id. 403 `NOT_GUARDIAN`, `GUARDIAN_ACCESS_EXPIRED`. |
| `POST /tokens/:jti/revoke` | Revokes one unused token (404 when none). |
| `POST /tokens/revoke-all` | Lost device. `{ revokedTokens, deniedApprovals }`. |
| `GET /shares` | `{ grants[], events[] }`: who may read which fields, and the history. Ids and codes only, never a demographic value. |
| `POST /shares/:id/revoke` | Ends a grant (idempotent). |
| `GET /pending-approvals` | Requests waiting for a decision. |
| `POST /approvals/:id` `{ decision: approve or deny, fields?, expiresInDays? }` | Decides. 410 when expired, 409 when already decided. |

### Provider endpoints (signed Kiorly partner request)

Both routes use the same credentials and signature as `GET /partner/commissions/settlement-statement`: headers `X-Kiorly-Client-Key`, `-Timestamp` (within 5 min), `-Nonce` (one time), `-Signature` (Kiorly request HMAC over method, path and body hash; use `signKiorlyRequest` from `@kiorly/contracts`).

- **Kiorly Clinic**: the Clinic client key, signed with the Clinic's per-organisation secret (or the shared Clinic webhook secret while `COMMISSION_STATEMENT_CLINIC_AUTH` allows it), and `X-Kiorly-Org-Ref: <tenantId>` (required). The tenant is the provider organisation.
- **Kiorly Pharmacy, Lab and Radiology**: their registered partner client key and webhook secret (`PartnerRegistration` kind `PHARMACY`, `LAB` or `RADIOLOGY`; ops registers a radiology centre with `POST /admin/partners/radiology`). The provider organisation is the registration id (the header is optional and must match). Radiology has no environment default credentials: a registration is mandatory in every environment.
- The provider organisation is always the authenticated one. `providerProduct` in the body must equal the authenticated product (`CLINIC`, `PHARMACY`, `LAB`, `RADIOLOGY`), else `403 PARTNER_PRODUCT_MISMATCH`.

`POST /api/v1/partner/passport/redeem` body `{ token, providerProduct, requestedFields?, purpose?, providerName? }`:

- `requestedFields`: any of `name`, `dob`, `sex`, `phone`, `nationalIdLast4`, `nationalIdFull`. Default `name, dob, sex, phone`. `nationalIdFull` is dropped (listed in `withheldFields`) unless the deployment sets `HEALTH_PASSPORT_ALLOW_FULL_NID=true`, and is released only if the patient also granted it.
- `purpose`: optional; the token must have been issued for it (`403 PASSPORT_WRONG_PURPOSE`).
- `providerName`: display name shown to the patient ("Alpha Clinic"); never used for access.

Success `200`:

```json
{ "status": "GRANTED", "kiorexPatientRef": "kxpr_...", "subjectKind": "SELF", "purpose": "IDENTITY_SHARE",
  "grantedFields": ["name","dob"], "notGrantedFields": [],
  "fields": { "name": { "ar": "...", "en": "..." }, "dob": "1990-05-17", "sex": "FEMALE", "phone": "+201000000001", "nationalIdLast4": "1234" } }
```

Only granted fields appear; a field the person does not have is absent (nothing is guessed). `kiorexPatientRef` is `HMAC(person, provider organisation and product)`: stable for one provider, different for every other provider, so two providers cannot correlate the same person. For a dependant `subjectKind` is `DEPENDANT`, `contactIsGuardian` is `true` and the phone is the guardian's (a dependant has no phone or national id of their own).

Refusals: `401 PASSPORT_TOKEN_INVALID` (malformed, bad signature, unknown key), `410 PASSPORT_TOKEN_EXPIRED`, `409 PASSPORT_TOKEN_REPLAYED`, `403 PASSPORT_TOKEN_REVOKED`, `403 PASSPORT_WRONG_SCOPE`, `403 PASSPORT_WRONG_PURPOSE`, `403 PASSPORT_SUBJECT_UNAVAILABLE` (dependant removed or adult), `403 PASSPORT_GRANT_REQUIRED` (CHECK_IN without grant), `429 PARTNER_RATE_LIMITED` (with `Retry-After`). Single use is one conditional `UPDATE ... WHERE redeemedAt IS NULL`, so two concurrent scans have exactly one winner.

`GET /api/v1/partner/passport/approvals/:id`: as in flow 2. Another organisation's id is `404`.

### Privacy rules built in

- The QR payload is `kxhp1.<payload>.<sig>`: version, key id, opaque token-row reference, `jti`, scope, purpose, `iat`, `exp`. No name, phone, date of birth or national id.
- Database tables hold ids, closed codes and field **names** only (`PassportTokenIssue`, `PassportShareGrant`, `PassportApproval`, `PassportShareEvent`). Values are read from the profile at redeem time, so an edit is never stale and a revoke is immediate.
- The national id is never released in full by default; only the last 4 digits can be granted.
- Medical history, records, prescriptions and results are never returned.
- Audit log rows (`passport.redeemed`, `passport.redeem_refused`) carry codes and field names only. `HealthPassportRedeemed` goes to the internal outbox (`subjectRef` is the per-provider `kiorexPatientRef`, plus `jti`, `purpose`, `providerTenantId`; `assertNoPii` passes).
- A refused scan by the wrong provider, a replay or a revoked token is also written to the patient's history (`REDEEM_REFUSED`, code only).

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `HEALTH_PASSPORT_KEYS` | dev key outside production; in production **absent = the platform still boots**, one warning is logged (no values) and every passport route (patient and partner) answers `503 HEALTH_PASSPORT_KEYS_NOT_CONFIGURED` until it is set. A malformed value still fails the boot. | JSON array `[{"kid":"k2","secret":"<16+ chars>"},{"kid":"k1","secret":"..."}]`. The first key signs; all keys verify. Rotate by prepending a new key, and drop the old one after 10 minutes (tokens live 120 s). Secrets by reference in the secret store, never committed. |
| `HEALTH_PASSPORT_ALLOW_FULL_NID` | `false` | Allow `nationalIdFull` to be requested and granted. Needs a market policy decision first (counsel: PDPL). |
| `HEALTH_PASSPORT_GRANT_DAYS` | `365` | Lifetime of a grant created by an approval (0 = no expiry). |
| `HEALTH_PASSPORT_APPROVAL_TTL_SECONDS` | `600` | How long a provider's pending request waits for the patient. |
| `HEALTH_PASSPORT_ISSUE_RATE_PER_MIN` | `20` | Tokens a patient may issue per minute. |
| `HEALTH_PASSPORT_REDEEM_RATE_PER_MIN` | `60` | Redeem calls per provider organisation per minute. |
| `HEALTH_PASSPORT_REDEEM_RATE_IP_PER_MIN` | `120` | Per client address, checked before any crypto. |

Existing variables reused: `COMMISSION_STATEMENT_ORG_KEY_MASTER`, `COMMISSION_STATEMENT_ORG_SECRETS`, `COMMISSION_STATEMENT_CLINIC_AUTH` (partner credentials), `FIELD_ENCRYPTION_KEY` (the pseudonym key is derived from it and survives passport key rotation), `RATE_LIMIT_STORE`.

### What the Kiorly side must do

1. **Scan**: read the QR text (it is the token) with the device camera; never store or log it.
2. **Call** `POST /partner/passport/redeem` signed as above, with the product and the fields it needs for registration. Show the staff member "waiting for the patient to approve on their phone" on `202` and poll `GET /partner/passport/approvals/:id` every `pollAfterSeconds` until `200`.
3. **Match, never merge by passport data alone**: feed the returned fields into the product's own matcher (`@kiorly/patient-identity` `matchRecords`; a name, date of birth and phone can never produce `VERIFIED_EXISTING`). Store `kiorexPatientRef` on the local patient record so a later scan finds the same person (it is stable for this provider).
4. Treat the data as minimal demographics: do not ask for more fields than the visit needs, and show staff which fields were not granted.
5. **Radiology** authenticates with a registered `RADIOLOGY` partner client (added 30 Nov 2026) and uses the same two routes.

### Limits and known gaps

- No push notification to the patient when a request arrives: the app and web poll every 4 s while open. A messaging template is a follow-up (messaging adapters are mocked).
- The QR refresh on the client does not revoke the previous unused token (it expires within 15 s).
- A provider display name is supplied by the (authenticated) provider and is unverified text; ids are always shown with it.
- Clinic per-organisation mode (`COMMISSION_STATEMENT_CLINIC_AUTH=per_org`, key from `clinicOrgSecret`) is covered by an integration test for `redeem` and `approvals/:id`; a Radiology centre is registered once by ops (client key, secret, base URL is informational).
- Safe boot: without `HEALTH_PASSPORT_KEYS` in production the flag may be ON but every route answers 503; set the key before turning the passport on for patients.
- A dependant has no phone or national id of their own: the guardian's phone is returned with `contactIsGuardian: true`.
- Flag OFF also blocks the patient's revoke routes (the flag guard is class level); stored grants stay.
- Thresholds, grant lifetime and field lists are defaults awaiting counsel review (PDPL, Law 151/2020); no compliance is claimed.
- The OpenAPI file and `Docs/API.md` were regenerated and so also contain unrelated routes that were missing from the committed copies.

---

## Imaging marketplace (R-P0-10)

_Former file: `Docs/PRODUCT_AREAS.md`_

Status: **built behind the launch-locked flag `kiorly.radiology_bookings` (default OFF), against a MOCKED radiology adapter.** No real Kiorly Radiology endpoint, key or partner registration is wired, nothing is deployed, all data is synthetic (`Mock ...` names, `MOCK-` licence numbers). Code: `apps/api/src/imaging/`. Programme backlog: `_docs/radiology/RAD_STATUS.md`.

### What it does

| Part | Behaviour |
|---|---|
| Provider verification | `ImagingFacilityRecord`. A sync from the radiology product creates centres as `NOT_VERIFIED` and never verifies. Ops decide with maker-checker (`/admin/imaging/facility-review`): one user proposes APPROVE / REJECT / SUSPEND / REINSTATE / REVOKE, a DIFFERENT user confirms, the change and its audit row are one transaction. APPROVE is refused without a facility licence in date. A VERIFIED centre whose licence date passes is EXPIRED on read, with no edit. Ionising modalities (XR, CT, MG, DX, NM, PT, FL, BMD, OPG, CBCT, CEPH) are listable only with a valid radiation licence; US and MR do not need one. |
| Search and listing | `GET /imaging/facilities` lists verified centres and the modalities each may be listed for. `GET /imaging/facilities/:id/services` keeps a service only when `marketplaceDecision` accepts new intake. An unverified centre looks exactly like a missing one (404). |
| Switching | `marketplaceDecision` in `imaging-core.ts` restates the rule of `kiorly-radiology/packages/vertical-framework` (`operating-mode.ts`): the flag, then organisation, branch, department and service switches; **most restrictive wins**, every OFF level is reported. The framework is another repository, so the rule is pinned by unit tests here (a shared package is R-P1-9). Switching a level OFF never cancels work in progress: booked examinations stay readable and cancellable. |
| Booking | `POST /imaging/bookings {facilityId, serviceId, slotStartsAt, referralId}`. **Self-booking is blocked for every modality** (FD-R03, a frozen literal table): no referral is `403 REFERRAL_REQUIRED` and nothing reaches the centre. The referral must be ISSUED, unexpired, of the same modality and the same patient (someone else's referral is a 404), and unbooked (one booking per referral version, claimed atomically). The centre gets the referral id, version and digest and re-verifies them; no patient name travels. |
| No money | A booking records no price, payment, fee or commission. FD-R05 (price display, commission, funds flow) is a counsel gate. |

### Contracts 1.19.0 events

| Event | Handling |
|---|---|
| `RadiologyReferralIssued` (Clinic, kiorly webhook) | Stored for a LINKED patient only (none or ambiguous link: not stored), only while the flag is ON. Immutable row per (referralId, version); an older ISSUED version becomes SUPERSEDED. The consent token and the opaque referral reference are never stored. |
| `RadiologyReferralCancelled` / `RadiologyReferralSuperseded` (Clinic) | Issuing clinic only. Cancels or supersedes the referral; an unfinished booking made on it is cancelled, the centre is told through the port, the patient books again against the current referral. |
| `RadiologyReportReleased` / `RadiologyCriticalFindingEscalated` (radiology) | Arrive on **`POST /webhooks/radiology`**, a separate signed source: same `sha256=HMAC(ts.rawBody)` scheme, secret selected by `X-Kiorly-Client-Key` from a `PartnerRegistration` of kind RADIOLOGY (registered by a super admin at `POST /admin/partners/radiology`). There is no env default, so an unregistered or paused client, a wrong secret or a missing key is 401. The source may send only these two types (anything else, even signed, is 403 `EVENT_NOT_PERMITTED`), and the Clinic channel cannot release a report (the route ignores them unless the source is `radiology`). Report release matches only a patient's single open booking (two open bookings: not guessed), keeps ids and a hash of the sealed content hash (never report text), notifies the patient (no modality, centre or finding in the message) and writes an audit row with the registration. A critical escalation is an audit fact only (ids and level); the escalation chain lives in the radiology product. |

The platform still vendors `@kiorly/contracts` 1.18.0 (`vendor/`), so event type names and the flag key are local string constants with a TODO, the same approach as `dental.marketplace`. Moving to the 1.19.0 / 1.20.0 tarball changes `package.json` and the lockfile and was left to avoid colliding with other sessions' uncommitted work in this tree.

### Mocked adapter

`ImagingPort` (`imaging.port.ts`) is the only way the marketplace reaches a centre: facilities, services (with the four switches), slots, idempotent `book` on `sourceRef`, `cancel`, `relayReferralEvent`. `MockImagingAdapter` is in memory, can simulate an outage or a refusal, and applies the centre's own switch check and referral check like the real product would. Replace it behind the `IMAGING_PORT` token with a real adapter after counsel and FD-R05; the service does not change.

**G-XP-01 (3 Dec 2026): HTTP adapter behind `KX_IMAGING_HTTP_ENABLED` (default OFF; the mock stays the default).** `SwitchingImagingAdapter` picks `HttpImagingAdapter` per call when the env flag is on. The HTTP adapter speaks contracts 1.35.0 `openapi/kiorly-radiology-partner.v1` (contracts 1.36.0 to 1.39.0; `/partner/v1` facilities, services, slots, book, status, cancel, built on the Radiology side behind `radiology.partner_api`), plus `POST /partner/v1/inbound/events` (referral relay by organisation), `GET /partner/v1/patients/{kiorexPatientRef}/reports[/{reportId}]` (released reports only) and optional licence fields on Facility.
- Auth: a Passport client-credentials JWT for client `kiorex-platform-service`, resource `urn:kiorly:radiology` (audience `kiorly-radiology`, `gty=client_credentials`), one scope per operation (`radiology.partner.read`, `.book`, and the proposed `.inbox`, `.reports`), cached until 60 s before expiry. Secret by reference only (`PASSPORT_SERVICE_CLIENT_SECRET_REF`, default `env:KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE`); `PASSPORT_SERVICE_ISSUER` (empty = `OIDC_ISSUER`).
- Routing: a facility is reachable only after ops links it once to its RADIOLOGY partner registration (`ImagingFacilityLink`, ops screen `/imaging-links`, `PUT /admin/imaging/facilities/{facilityId}/radiology-link`, super admin, audited `imaging.facility_linked` / `imaging.facility_relinked`; a re-link needs `relink` and a note). Unlinked facilities are never offered.
- Booking: the centre books only against a referral in its own inbox with the patient's consent token, so Kiorly keeps the received `RadiologyReferralIssued` envelope encrypted (`ImagingReferral.issuedEnvelopeEnc`, cleared on cancel or supersede), delivers it first, then books with the token.
- Patients: the centre sees only `kiorexPatientRef(sub, dependant, partner registration id, 'RADIOLOGY')` (`kxpr_` pseudonym). This is exactly the value the Passport redeem gives the centre (the partner's orgRef is its registration id), so the centre's stored reference and Kiorly's match; the Radiology organisation id only routes the relay. An unlinked patient gets `PATIENT_NOT_LINKED`.
- Licence evidence: the centre's optional licence fields (contracts 1.39.0) become the record (`RADIOLOGY_SYNC`); when the centre stops sending them they are cleared (absent is never proof). Otherwise a super admin records the evidence Kiorly checked (number, issuer, expiry, document reference; audited; `/imaging-links`), and a different person must confirm the approval. Approval refuses a missing or expired licence. `/me/imaging/reports` reads released reports through it, and a `RadiologyReportReleased` naming the pseudonym finds the booking.
- Not offered over HTTP: report images and share links (`IMAGES_NOT_OFFERED`, `SHARE_NOT_OFFERED`).
- Evidence: `test/imaging-radiology-http.int.spec.ts` against a contract-shaped fake centre and fake Passport token endpoint.

### Not built (and why)

- Real Kiorly Radiology adapter (needs a partner registration and keys: out of scope, no secrets). The inbound signed webhook source IS built; the radiology product's outbox must be pointed at it and a RADIOLOGY registration created per centre (a human step).
- Payment, price display, commission, settlement, invoices (FD-R05, counsel).
- Patient web, mobile and ops screens (API only in this change); the patient notification copy exists (`IMAGING_*` kinds, draft AR/EN, Meta template ids are NEEDS_HUMAN placeholders).
- Real flag key in `@kiorly/contracts`: contracts up to 1.24.0 define no `kiorly.radiology_bookings` constant, so it first needs adding in `kiorly-contracts`, then vendoring here. Also the radiology flags `radiology.enabled` / `radiology.marketplace` on the centre side.
- The Egyptian self-booking allow-list (FD-R03 regulatory input; stays empty, so every modality needs a referral).
- Ordering a radiology referral from Kiorly telemedicine (Clinic issues referrals today).

### Tests

`src/imaging/imaging-core.unit.spec.ts` (22 tests: switch decision, self-booking table, verification and licence rules, referral gate, flag, mock adapter) and `test/imaging-marketplace.int.spec.ts` (26 tests: flag OFF, maker-checker, expiry, each of the four switches, referral-gated booking, supersede/cancel, notifications, IDOR, outage, in-flight survival, and the signed radiology webhook: signature, unknown, missing and paused client, event allow-list, Clinic channel refused, ambiguity, critical audit). `test/flag-off.contract.int.spec.ts` carries the flag-OFF action. Mutation checked: letting XR self-book or dropping the branch switch fails 3 integration tests.

Run: `npm run test:unit -w apps/api` and `npx jest --selectProjects integration --runInBand --testPathPatterns imaging` (needs the local Postgres the harness uses).

---

## Kiorly admin (`admin.<env>.kiorly.com`)

_Former file: `Docs/PRODUCT_AREAS.md`_

Decision (27 Nov 2026, ADR-059 service `kiorly.admin`): **the Kiorly admin is the same Ops console (`apps/ops`) served on the Kiorly admin host.** No second app, no second API, no second Passport client. What differs is the *edition*, chosen by the host the page is loaded from:

| | Kiorly super admin (`kiorex.admin`) | Kiorly admin (`kiorly.admin`) |
|---|---|---|
| Hosts (registry) | `admin.test.kiorly.com`, ... | `admin.test.kiorly.com`, ... |
| Brand | Kiorly lockup, tab title "Kiorly Control Center (Marketplace)" | Kiorly lockup (Arabic lockup in Arabic), mark on phones, tab title "Kiorly Control Center", Kiorly favicon, `noindex` |
| Views | everything | provider-product views: **Market launch (Kiorly markets, `/kiorly-markets`; see below)**, providers, onboarding, partner onboarding and leads, **join requests from the Kiorly site (`/leads`, `/leads/:id`, `/leads/settings`; see `PRODUCT_AREAS.md`)**, orders, fees, commissions and commission policy, finance, reconciliation, Kiorly Pay ops, payments connection, messaging, integrations, feature flags, operations, outbox |
| Not offered (nor routed; a direct URL redirects to `/providers`) | | bookings, moderation, liquidity, safety, held deposits, home-visit gate, market policy, growth and acquisition |
| Sign-in | Passport, client `kiorly-ops`, roles `ops_admin`, `super_admin`, `growth_admin`, `finance` | the same client and roles (an extra redirect URI is registered on `kiorly-ops`) |
| API | same-origin `/api/*` | same-origin `/api/*` (the Kiorly API) |

The edition is a presentation choice, never a permission: the API enforces roles on every call, so opening a Kiorly-only URL on the Kiorly host would be refused or redirected, not a bypass. Code: `apps/ops/src/lib/edition.ts` (resolution and the view list), `OpsLayout.tsx`, `App.tsx` (route gate), `components/KiorlyLogo.tsx`, `components/EditionHead.tsx`, assets `apps/ops/public/kiorly/` (the Kiorly marks, identical to the workspace brand kit).

### Configuration (generated from the registry, nothing typed)

`scripts/emit-env-from-registry.mjs` writes `VITE_KIORLY_ADMIN_HOSTS=<host of kiorly.admin>` into `.generated/env/<env>/ops.build.env`, next to `VITE_OIDC_AUTHORITY`. **One build serves both host families**: the edition follows `window.location.hostname`. A dedicated Kiorly-only build can set `VITE_OPS_EDITION=kiorly` instead. Registry additions (`_docs/registry/service-url-registry.yaml`): `kiorly.admin` status `planned` with that env var, and OIDC client `kiorex-ops-kiorly` (service `kiorly.admin`, `/auth/callback`, post-logout `/`); in Passport `scripts/lib/client-overrides.ts` it maps onto the existing `kiorly-ops` client, so `npm run client-overrides:emit -- --env test` registers both admin hosts on it.

### Hosting (not applied; founder-gated)

1. Serve the same `apps/ops` build (S3 + CloudFront, SPA fallback to `index.html`) on the Kiorly admin host: add `admin.<env>.kiorly.com` as an alias of the distribution that serves the Kiorex admin, or a second distribution with the same origin; ACM certificate of the `kiorly.com` environment zone covers it.
2. The console calls the API **same-origin**: the distribution on the Kiorly admin host needs the same behaviour as the Kiorly admin host, `/api/*` to the Kiorly API origin (no CORS entry is needed).
3. Register the Passport redirect URIs (`client-overrides:emit`), then deploy. Cookies stay host-only.
4. Security headers as for the Kiorly admin host (HSTS, `frame-ancestors 'none'`); the app already serves `noindex`.

### Tests

`npx vitest run src/__tests__/edition.test.tsx` (resolution, view list, layout per edition, head, route gate) and `npx playwright test -c playwright.kiorly.config.ts` in `apps/ops` (its own Vite server on port 5281, an injected session and `/api` answered by the test; the Kiorly host is `admin.kiorly.localhost`, which Chrome resolves to loopback).

### Join requests (28 Nov 2026)
Both editions show the **Join requests** inbox, detail and settings (same pages, same API `/api/v1/admin/leads`, roles `ops_admin` and `super_admin`): filters (type, status, market, mode, date range, owner, test data, duplicates, text), assignment, status changes, notes, tags, CSV export, EN/AR. Settings (picklists, required fields, test markers, notification switches) are read by ops and saved by a super admin; test leads are removed by a super admin (count, then confirm). Tests: `npx playwright test -c playwright.leads.config.ts` (both hosts) and `src/__tests__/site-leads.test.tsx`.

### Open

- Whether the Kiorly admin should later get Kiorly-specific views (for example per-organisation subscription management) that do not exist in the Kiorly console: product decision; the view list in `edition.ts` is the one place to extend.
- DONE 28 Nov 2026 (ADR-062): the role split exists, see "Kiorly-only roles and role dashboards" below. Still open: row filters by organisation type and market (phase 2), only if Kiorly ops must also see finance or orders.


### Market launch (Kiorly markets) in the Kiorly edition (ADR-060, 27 Nov 2026)

View `/kiorly-markets` (nav "Market launch"): the Kiorly markets of the Clinic `Market` table, one per country. **The Clinic owns the data**; the Kiorly API is an audited, role-gated door over the Clinic's signed `MARKET_ADMIN` route (`/marketplace/v1/markets`), so there is one source of truth and no copy of the state here.

| | |
|---|---|
| Roles | `ops_admin` and `super_admin` read (list, details, history, pending requests). **Only `super_admin` changes** (Kiorly ops is read-only; the page says so and offers no change button). |
| Screen | Markets with state (DRAFT/LIVE/SUNSET) and operability (active/paused/disabled), data region and host cell, prerequisites (tax pack, cross-border transfer approval, host cell, commercial configuration), the **read-only Kiorly state of the same country** (`market.<cc>.live`: live, awaiting gate, off, none; changed only in Flags by a person), organisations in the market. |
| Actions | Initiate country launch (every field filled from the country: currency, timezone, locale, phone region, weekend days, languages), Go live, Pause (1 to 365 days), Disable, Enable. Each asks for a **reason** and records an approval reference and an https approval link. Details: tax pack, cross-border approval with approved sub-processors, optional second-approver rule and its pending requests, append-only history (who, when, what, reason, approval, second approver). English and Arabic (RTL). |
| API (Kiorly) | `GET /api/v1/admin/kiorly-markets`, `/country-defaults`, `/:id`, `/:id/audit`, `/:id/change-requests`; `POST` create, `/:id/launch|pause|disable|enable`, `/:id/change-requests/:rid/approve|reject`; `PUT /:id/tax-pack`, `/:id/legal-config`; `PATCH /:id/second-approver`. The actor sent to the Clinic is the token subject; only whitelisted fields are forwarded; an unreachable Clinic is `503 CLINIC_UNAVAILABLE` and nothing changes. |
| Code | `apps/api/src/kiorly-markets/`, `apps/ops/src/pages/KiorlyMarketsPage.tsx`, `src/api/kiorlyMarkets.ts`, `src/lib/kiorlyMarketsLogic.ts`, strings `src/i18n/kiorlyMarkets.json`. |
| Tests | `apps/api/test/kiorly-markets.int.spec.ts` (roles, actor, whitelist, errors, large lists), `apps/ops/src/__tests__/kiorly-markets.test.tsx` (screen, roles, errors, double click, AR/RTL, hostile text). |

An organisation belongs to its country for life (decision A of the same ADR): the platform never rewrites the market of a provider or partner, search is per market, and a booking never crosses markets.

### Plans on the Kiorly landing page (28 Nov 2026)

View `/kiorly-plans` (nav "Plans", both editions): the subscription plans that `test.kiorly.com` (later `kiorly.com`) shows. A change here shows on the landing page within about a minute, with no release. **No second source of truth:** the Clinic owns its plans and prices, the products own theirs, and the platform only reads and relays.

| Module | Source of truth | Edited here by | Public fields |
|---|---|---|---|
| Clinic | Clinic `Plan`, `PlanEntitlement`, effective-dated `PlanPrice` per market | `super_admin`: rename, show or hide on the landing page, order. **Prices: proposed, then approved** (see "Price proposals" below); published to the Clinic over the signed `MARKET_ADMIN` route (`/marketplace/v1/plans`), audited in the Clinic (`plan.price.published`, actor `actorSource KIORLY_ADMIN`, plus `approvalProposalId` and `proposedBy`) and here (`kiorly.plans.price_*`) | name EN/AR, limits (clinicians, branches, assistant seats), a fixed allow-list of features, active prices of the default cohort |
| Pharmacy, Lab | the product's own `PlanPrice` table (editions `LITE`, `PRO`, `CHAIN`; effective-dated, versioned per edition, market and billing interval, append-only; **empty until someone publishes**), reached through the signed, platform-level plans route of the product (Pharmacy `/marketplace/v1/plans`, Lab `/api/v1/integration/v1/plans`; credential `KIORLY_PLANS_ADMIN_CLIENT_KEY/SECRET` here, `KIORLY_PLANS_ADMIN_CLIENT_KEY/SECRET` there) | prices: proposed, then approved (below). `super_admin`: the **wording** (visible, name, summary, limits and features, EN and AR line for line), versioned (409 `PLAN_CONTENT_STALE`), audited; stored in `SitePlanSetting` (key `content`, refuses any price-like key) | name, summary, limits, features; `priceStatus SET` with the active prices only once a published price is in force, otherwise `TO_BE_ANNOUNCED` |
| Dental (R10-15 / COM-15) | Dental `plan_prices` (editions `LITE`, `DENTAL_PRO`; integer minor units; **empty until someone publishes**), reached through Dental's signed partner door `GET/POST /api/v1/marketplace/v1/plans[+ /prices]` (`KIORLY_PLANS_ADMIN_*` + `KIORLY_PLANS_ADMIN_DENTAL_URL` / `KIORLY_DENTAL_BASE_URL`). Bearer `POST /v1/admin/plan-prices` remains for Kiorly admin. Egypt production amounts = FA-11 **BLOCKED_FOUNDER**; synthetic fixture amounts only in tests | same maker-checker as Pharmacy/Lab via `admin/kiorly-plans/proposals` (`product=DENTAL`); COM-15 panel surfaces `NO_ACTIVE_PRICE` until an in-force row exists | SaaS catalogue editions; `priceStatus SET` only with an active PlanPrice |

#### Price proposals (maker-checker, 28 Nov 2026)

Single source of truth per product: **the product holds the price rows** (Clinic `PlanPrice`, Pharmacy `PlanPrice`, Lab `PlanPrice`); the platform holds only the workflow and the audit trail (`KiorlyPlanPriceProposal`, append-only: database trigger and CHECKs, same pattern as the commission rate policy). Rules, enforced in the API, repeated in the database and in the product:

- **Kiorly ops (`ops_admin`) may PROPOSE** a price version (and preview it); **a super admin may also propose**; **only a super admin decides**, and **never the proposer** (`TWO_PERSON_RULE`, 403; the proposer can withdraw). Finance and everyone else: 403.
- A proposal names product, plan (Clinic plan id, or edition `LITE`/`PRO`/`CHAIN`), market (two letters), billing interval (monthly or annual), unit (Clinic only: per clinic or per clinician), currency, amount (digits, at most two decimals), included and extra clinicians (Clinic only), an optional start time and note. A start in the past means "from the moment it is approved" (the request is kept as `requestedFrom`). One open proposal per plan, market, interval and unit.
- **Preview** (`POST /admin/kiorly-plans/prices/preview`, also run when proposing and stored on the proposal): the version it would create, whether it supersedes one, and the impact (Clinic: subscribers and monthly recurring revenue change from the existing SB-06 preview; Pharmacy and Lab: organisations on that edition and market, and the price they would pay at their next renewal). It writes nothing.
- **Advisory warnings** (never block, recorded on the proposal, shown to the approver, also shown for the catalogue as it stands): `ANNUAL_NOT_ABOVE_MONTHLY` (annual price at or below the monthly price of the same plan: the "Lite 499 per month, Pro 999 per year" kind of inconsistency; the question to answer is whether annual is per year or per month), `ANNUAL_ABOVE_TWELVE_MONTHS`, `HIGHER_PLAN_CHEAPER` / `LOWER_PLAN_DEARER`, `BIG_CHANGE` (more than 50 percent), `ZERO_AMOUNT`, `CURRENCY_CHANGED`, `FREE_EDITION_PRICED` (Lite of Pharmacy and Lab is the free edition; billing never charges it).
- **Approve** (`POST /admin/kiorly-plans/proposals/:id/approve`): the platform publishes through the product's signed route with the approval record (`proposalId`, `proposedBy`) and the approver as actor. The product refuses a publish without it or with the proposer as actor, refuses a start at or before its newest version (`PRICE_NOT_AFTER_LATEST`), ends the version in force at the new start (`validTo`), and is **idempotent per proposal** (Pharmacy, Lab) or adopted when the same Clinic version already exists, so a retry after a timeout never doubles a version. If the product is down the proposal stays pending with `lastError`. **Reject** and **withdraw** keep the row in the history.
- `POST /admin/kiorly-plans/clinic/:planId/prices` no longer publishes (409 `PROPOSAL_REQUIRED`); with `{ preview: true }` it still previews (ops can).
- Billing consequence to know before approving a Pharmacy or Lab price: once a price for the edition and market is in force, subscription renewals charge it through the billing port (`BILLING_MODE`, mock by default). With no price, renewals roll without charging.
- Not covered by this rule: the Clinic's own web console still lets a Clinic platform super admin publish a price directly (the audit row says `CLINIC_PLATFORM`). Closing it is an open founder decision.

`ops_admin` reads everything, previews and proposes prices, and cannot rename a plan, edit wording or decide a price (403). Bundles do not exist in code, so none are shown. Nurse and Enterprise plans are not public in the Clinic catalogue and never appear.

**Public API** `GET /api/v1/public/plans[?market=CC]` (default `EG`): no authentication, read-only, `Cache-Control: public, max-age=60, stale-while-revalidate=120`, route-scoped CORS (`PLANS_PUBLIC_ORIGINS`, falling back to `LEADS_PUBLIC_ORIGINS`: the site origin from the registry; GET only, no credentials). Contract `kiorly.public-plans.v1`: `{ market:{code,currency}|null, modules:[{ id: clinic|pharmacy|lab, status: OK|UNAVAILABLE, plans:[{ id, name{en,ar}, summary|null, limits{en[],ar[]}, features{en[],ar[]}, priceStatus: SET|TO_BE_ANNOUNCED, prices:[{interval, unit, amount, currency, includedClinicians, extraClinicianAmount}] }] }] }`. The Clinic part is read from the Clinic's own public catalogue (60 s cache, stale copy up to a day if the Clinic is down, then `UNAVAILABLE` for that module only). Pharmacy and Lab prices are read from the products (same cache, stale copy up to a day, never an invented number) and only those in force now for the asked market are shown (unit `PER_TENANT`, shown as per pharmacy or per lab). Entitlement keys outside the allow-list, cohort prices and internal ids never leave. A plan without an active price carries no number.

Code: `apps/api/src/site-plans/` (catalogue and validation, service, controllers, CORS), Clinic `apps/api/src/marketplace/kiorly-admin-plans.controller.ts`, ops `pages/KiorlyPlansPage.tsx`, `api/kiorlyPlans.ts`, `lib/kiorlyPlansLogic.ts`, `i18n/kiorlyPlans.json`. Tests: `apps/api/test/site-plans.int.spec.ts` and `src/site-plans/site-plans.unit.spec.ts` (public contract, roles, actor and whitelist, Clinic refusals and outage, CORS, versioned content), `apps/ops/src/__tests__/kiorly-plans.test.tsx` (screen, roles, preview before publish, EN/AR), Clinic `kiorly-admin-plans.integration.test.ts`, site `test/plans.test.ts` and the "live plans" Playwright block.

Open (founder): the seeded Clinic EG prices (Lite 499, Pro 1299 per clinician, Clinic 3499, annual variants) are NOT final and were not edited: correct them in the Plans screen (propose, a second super admin approves); the catalogue check flags the annual rows at or below the monthly price. Any Pharmacy, Lab or Dental price is a founder decision: the tables start empty and stay empty until a price is proposed and approved (Dental Egypt production amounts = FA-11). Closing the Clinic web console's direct price form is open. Tests: `apps/api/test/plan-price-proposals.int.spec.ts`, `src/site-plans/price-checks.unit.spec.ts`, `product-plans.client.unit.spec.ts`, ops `kiorly-plans.test.tsx`, product `plan-prices.e2e.test.ts` (Pharmacy, Lab), Dental `partner-plans-admin.e2e.test.ts`, Clinic `kiorly-admin-plans.integration.test.ts`, live `e2e/kx-test/tests/16-plan-prices-maker-checker.spec.ts`.

Open (founder): the seeded Clinic EG prices (Lite 499, Pro 1299 per clinician, Clinic 3499, annual variants) are the catalogue's own rows; whether they are final or only test price points (KX-12 says test) is a founder decision, and so is any Pharmacy or Lab price. Price changes are effective-dated and versioned but not maker-checker (the Clinic's existing rule for plan prices); say so if a second approver is wanted.


### Kiorly-only roles and role dashboards (28 Nov 2026, ADR-062)

**Roles.** `kiorly_ops` (read, review, onboarding actions) and `kiorly_admin` (changes within Kiorly scope). Granted only by a `super_admin` in Passport (Ops, Kiorly roles), audited, MFA mandatory like `ops_admin`; never together with Kiorly roles (the grant refuses an account that holds roles other than `patient`, the API refuses a mixed token with `403 FORBIDDEN_MIXED_ROLES`). They may NOT act as maker or checker of the commission flow, launch a Kiorly market, or approve a price (all `super_admin`).

**API: deny by default.** `apps/api/src/auth/kiorly-roles.ts` holds `KIORLY_ALLOW` (method, route, level `ops` or `admin`). For a token with a Kiorly role this list REPLACES the `@Roles` check; an unlisted route, or a route without `@Roles`, answers `403 FORBIDDEN_ROLE`. Level `admin` routes (kiorly_admin only): join-request CSV export, partner reject, go-live, pause, resume and credential rotation, enrolment codes, verification decisions (plus the plan-price routes of the plans work as listed there).

| Area | kiorly_ops | kiorly_admin |
|---|---|---|
| Providers (directory) | read | read |
| Join requests (`/admin/leads`) | read, status, owner, tags, notes | + CSV export |
| Partner leads | read, mark seen, status, notes | same |
| Partner onboarding | read, checks, review documents, verify licence, confirm fees, request changes, request approval | + reject, go-live, pause, resume, apply rotation, enrolment codes, verification decisions |
| Onboarding import batches | read (list, one, audit) only: tasks and patient lookup carry patient data and stay refused | same |
| Commission policy and rates | read | read |
| Fee statements | read | read |
| Kiorly markets | read | read |
| Plans | read, preview a price, propose and withdraw their own proposal, list proposals (never approve or reject: `super_admin`) | same |
| Orders, finance, reconciliation, payments, messaging, integrations, flags, operations, outbox, bookings, moderation, growth, audit log, partners registry | refused | refused |

**Console.** Each role lands on its own dashboard at `/home`; the menu and the route gate come from `apps/ops/src/lib/roleAccess.ts`; a refused address shows the no-access page; the Kiorly console refuses a Kiorly-only sign-in, the Kiorly console offers only the allowed views.

| Role | Dashboard (existing admin APIs only: counts and links) |
|---|---|
| `super_admin` | approvals waiting (commission policy, rates, settings, feature flags, market change requests, partner approvals; plan price proposals waiting, from `GET /admin/kiorly-plans/proposals?status=PENDING`), Passport decisions (MFA policy, sign-in limits, Kiorly roles) as links, audit highlights, system health (outbox) and links |
| `ops_admin` | moderation and complaints, safety and held deposits, outbox, provider onboarding queue, join requests |
| `finance` | commission claims by state, aging and disputes, reconciliation findings and payment matching queue, latest settlement runs, shortcuts to statements |
| `growth_admin` | growth KPIs (decisions, provider-led share, open fraud signals, widgets, landing pages) and funnel |
| `kiorly_ops` | join requests with ages (oldest first), provider onboarding queue, onboarding drafts, partner leads and verification updates, plans, markets (read only), commission policy (read only); no patient identifiers anywhere |
| `kiorly_admin` | the same plus change shortcuts |

A card whose API refuses the role (403) says it is not part of the role's work; an API error says it could not load; a list that cannot be read shows "unknown", never a made-up zero. Numbers use Western digits in Arabic.

Tests: `apps/api/test/kiorly-roles.int.spec.ts` (generated from the route table), `apps/api/test/ops-role-matrix.int.spec.ts`, `apps/ops/src/__tests__/role-dashboards.test.tsx`; live: `e2e/kx-test/tests/17-role-dashboards.spec.ts`.

---

## Join requests (leads) from the Kiorly site

_Former file: `Docs/PRODUCT_AREAS.md`_

Added 28 Nov 2026. Module `apps/api/src/leads/`, Ops pages `apps/ops/src/pages/SiteLead*.tsx`, site `kiorex-account/apps/kiorly-site`. Mock messaging only; nothing here is a price, a fee or legal wording.

### What it is
A provider (clinic, independent doctor, chain, hospital, nurse, physician, lab, pharmacy, other) fills the multi-step "Join us" form on the Kiorly site and chooses **Standalone** or **Standalone and connected to Kiorly**. The platform stores a *lead*, the Kiorly ops team (and the Kiorly admin edition) works it through a pipeline. This is separate from `partner-leads` ("Talk to us" signed by a Kiorly product for an existing organisation).

### Public API (no credentials)
| Route | Notes |
|---|---|
| `GET /api/v1/public/leads/config` | active picklists (provider types, specialties, modules, go-live, contact channels and times, markets with governorates), required fields, fields per provider type. `Cache-Control: public, max-age=60` |
| `POST /api/v1/public/leads` | JSON body (16 KiB limit enforced while streaming, 413 otherwise). **`Idempotency-Key` header (8 to 64 of `A-Za-z0-9_-`) is required.** 201 `{ reference: "KL-XXXXXXXX", status: "RECEIVED", replayed }`; same key and same body returns the same reference (`replayed: true`); same key, different body: 409 `IDEMPOTENCY_KEY_REUSED`; 400 `VALIDATION_FAILED { fields: { name: required|invalid|too_long|too_short|too_many|not_allowed } }`; 429 `RATE_LIMITED { retryAfterSec }` |

Abuse control (no CAPTCHA, none is used or bypassed): hidden honeypot field `website` (a filled one answers like a success and stores nothing), strict validation (unknown fields are refused), 16 KiB body, rate limits shared by every instance through the Postgres limiter: per IP 6 per 10 minutes (`LEADS_RATE_IP_PER_10MIN`) and 20 per day (`LEADS_RATE_IP_PER_DAY`), per phone 3 per day (`LEADS_RATE_PHONE_PER_DAY`), invalid input 30 per 10 minutes per IP (`LEADS_RATE_INVALID_PER_10MIN`), global 300 per hour (`LEADS_RATE_GLOBAL_PER_HOUR`). The client IP is `req.ip` (`TRUSTED_PROXY_HOPS`); only a keyed hash of it is stored. CORS: route-scoped (`leads/leads-cors.ts`): the site origin comes from `LEADS_PUBLIC_ORIGINS`, generated from the URL registry (`kiorex.api` env `LEADS_PUBLIC_ORIGINS: {url:kiorly.marketing}`); it is deliberately NOT added to the API-wide `CORS_ORIGINS`. A preflight is answered with 204 for any origin, allow headers only for allowed origins, no credentials. Note: on the kx-test host the secret bag `/kx/test/platform` carries its own `CORS_ORIGINS` line that is rendered AFTER the registry file and wins; a registry change to that list does not reach the container until the bag key is changed or removed (a founder-gated secret edit), which is why the site does not depend on it.

### Data and privacy
- Encrypted at rest (AES-256-GCM, `common/crypto` field key, same as national IDs): contact name, phone, e-mail, licence numbers (facility licence, professional licence, commercial register, tax card: self-declared, optional, **never validated against any authority**), applicant note. Phone and e-mail also carry a keyed blind index (`phoneHash`, `emailHash`) for duplicate detection and search.
- Plain (business, not personal): legal and trade name, provider type, mode, market, governorate, city, counts, specialties, modules, preferences.
- No contact details in logs, audit rows or trail events (they carry ids, statuses and counts). Reading a detail is audited (`lead.viewed`). A CSV export contains decrypted details and is audited (`lead.exported`, row count and filters, never the data).
- Consent: checkbox with a text **version** (`draft-2`) stored with the request and the time. The wording is a DRAFT pending counsel (TODO_NEEDS_HUMAN, `kiorex-account/apps/kiorly-site/src/form-text.ts`).

### Lifecycle
`NEW -> CONTACTED -> QUALIFIED -> ONBOARDING -> WON`, `LOST` from any open state (optional reason from a picklist), reopen paths (`LOST -> NEW`, `WON -> ONBOARDING`, `CONTACTED -> NEW`, ...). Allowed transitions are in `lead-config.ts` (`LEAD_TRANSITIONS`); anything else is 409 `INVALID_TRANSITION`. Owner assignment to a known console user (`OpsStaffContact`), tags, internal notes and a per-lead trail (`LeadEvent`: CREATED, STATUS, ASSIGN, NOTE, TAG, DUPLICATE, NOTIFY) plus `AuditLog` rows.

### Duplicates
Same phone or same e-mail as an earlier request (same test-data class): the new request is stored, tagged `duplicate`, linked (`duplicateOfId` = the first one) and the first one gets a DUPLICATE event. The applicant sees nothing different. Ops filter "duplicates only".

### Test and demo data
A request is tagged `isTest` when its e-mail is on a reserved domain or its name starts with a marker (defaults `example.test`, `example.invalid`, `kiorly-e2e.invalid`, prefix `[TEST]`, editable in the settings). Test requests send no notification, are excluded from the counters and can be filtered. A super admin removes all of them in one step (Settings > Test data markers: **count first, then delete**; `POST /admin/leads/test/remove`). `Lead`/`LeadEvent` are also targets of `demo-data:remove` (`isTest = true`).

### Notifications (mock by default)
`LeadNotifier` uses the shared `MessagingHub`: an acknowledgement e-mail to the applicant (only if they gave an address, language of the request) and an e-mail alert to console users who opted in to lead alerts (their own consent and channel, same as partner leads). Template ids are `TODO_NEEDS_HUMAN_site_lead_ack` and `..._team_alert`; the bodies carry the reference and type only. Switches in the settings (`notifications`). Real e-mail is the provider go-live pass, not this module.

### Admin API (roles `ops_admin`, `super_admin`; the Kiorly admin edition uses the same API and roles)
`GET /admin/leads` (filters `status type market mode from to q owner test duplicates page pageSize`), `GET /summary`, `GET /owners`, `GET /:id`, `PATCH /:id` (`status lostReason ownerSub addTags removeTags isTest`; `isTest` super admin only), `POST /:id/notes`, `GET /export.csv` (BOM for Excel, formula-injection safe, max 5000 rows), `GET /settings`, `PUT /settings` (super admin), `POST /test/remove` (super admin).

### Settings (configurable, not hard-coded)
Stored as one versioned document (`LeadSetting` key `config`): provider types, specialties, modules, go-live, current-software suggestions, contact channels and times, lost reasons, markets with dial code and governorates, status names (the six statuses themselves are fixed), required optional fields, test markers, notification switches. Defaults live in `lead-config.ts`; a fresh database serves them. Rules: keys are `A-Z0-9_`, never reused (deactivate instead of delete), AR and EN names for every option, at least one active type, module and market. Optimistic concurrency (`version`, 409 `LEAD_CONFIG_STALE`). **Maker-checker is not applied on purpose**: the repo's two-person pattern guards money and policy (commission, flags with gates); these picklists have no money, legal or safety effect. Every save is versioned and audited (`lead.config_changed` with the changed sections only). Super admin saves; ops reads.

The site fetches the live configuration at load (and keeps `kiorex-account/apps/kiorly-site/src/form-defaults.json` as its offline default; regenerate it with `npx ts-node --transpile-only scripts/emit-lead-form-defaults.ts`).

### Roles in the two consoles
Today the Kiorly admin and the Kiorly super admin share the same Passport roles (`ops_admin`, `super_admin`), so "Kiorly ops" and "Kiorly super admin" are the same accounts as the Kiorly ones. A Kiorly-only role split is a Passport and API change (see `PRODUCT_AREAS.md` Open).

### After a lead arrives: what exists and what is missing (traced 28 Nov 2026, verified live on kx-test by `e2e/kx-test/tests/10b-site-leads-matrix.spec.ts`)

**Who sees it.** Every join request goes to ONE inbox, `Lead`, in the Kiorly platform database, and is shown in the two Ops console editions (Kiorly admin and Kiorly admin: the same build, the same API `/api/v1/admin/leads`). There is no separate Kiorly store and no routing: the roles are `ops_admin` and `super_admin` on both hosts, so "Kiorly ops" and "Kiorly super admin" are the same Passport accounts as the Kiorly ones (a Kiorly-only role is not built).

| Action | ops_admin | super_admin |
|---|---|---|
| list (phone masked, e-mail not in the list), detail (decrypted, every read audited `lead.viewed`) | yes | yes |
| change status, assign owner, tags, internal notes | yes | yes |
| CSV export (decrypted, audited `lead.exported`) | yes | yes |
| read settings | yes | yes |
| save settings, remove test data, flip the test tag | no (403) | yes |

**Interest types.** `mode` is `STANDALONE` (a Kiorly module on its own) or `CONNECTED` (module and Kiorly); `modules` says which Kiorly products (Clinic, Pharmacy, Lab, Nurse, staff app, hospitals and chains). Provider types: Clinic, Independent doctor, Chain, Hospital, Nurse, Physician, Laboratory, Pharmacy, Other, each with its own questions. One market is configured (Egypt); the market is stored and filterable, and nothing is routed or owned by market.

**Notifications.** (Superseded in part on 28 Nov 2026 by the sections below: owner rotation, reminders.) Real e-mail and WhatsApp are not configured (messaging hub in mock mode). On a new real lead the applicant gets an acknowledgement e-mail (mock) if they gave an address, and each console user who is an active alert recipient (switched on in Partner leads, "Alert recipients", with an e-mail address and the e-mail channel) gets a team e-mail (mock). A test lead sends nothing. Nobody is notified when a lead changes status or is assigned. (Since 28 Nov 2026 a new lead gets an owner by rotation and an untouched New lead is reminded: see "Owner rotation" and "Reminders" below.)

**Starting the onboarding.** Status `ONBOARDING` and `WON` are labels only: they trigger nothing and create nothing. There was no link from a lead to the organisation onboarding flows. Those flows are: Partner onboarding (a one-time enrolment code is created by ops for a Clinic, Nurse, Pharmacy or Lab product; the partner product then submits a signed connection request; ops check, a super admin approves, go-live) and Organisation onboarding (data import batches). A standalone Clinic organisation is created inside the Clinic itself (public signup, a WhatsApp code) and has nothing to do with Kiorly.
Added 28 Nov 2026 (read-only, creates nothing): on the lead detail of a **connected** request that is **Qualified or Onboarding**, **Start onboarding** opens Partner onboarding with the kind (Clinic for Clinic, Doctor, Chain, Hospital, Physician; Nurse; Lab; Pharmacy; none for Other) and the label (legal name) filled. Only the request id travels in the URL. A standalone request shows an explanation instead (it has no Kiorly connection to prepare).
Built since (28 Nov 2026): the approval of a CONNECTED draft pre-creates the enrolment code, a round-robin owner, a reminder clock for NEW requests, a Kiorly-only role split (ADR-062). Still open: per-market routing once a second market launches.

#### ONBOARDING (and WON) creates a DRAFT onboarding request (founder decision 28 Nov 2026, amended the same day; built)
- **Trigger.** A status change to **ONBOARDING** (founder decision 28 Nov 2026; before that WON only) creates exactly ONE `LeadOnboardingRequest` for that join request (table `LeadOnboardingRequest`, `leadId` UNIQUE = the idempotency key, migration `20270315090000_lead_onboarding_request`, additive); WON after ONBOARDING reuses it, and so does any back-and-forth (`ONBOARDING -> QUALIFIED -> ONBOARDING`, `WON -> ONBOARDING -> WON`), a retry or two concurrent saves: never a second row. **LOST never creates one**; a lead that is not ONBOARDING or WON cannot get one (409 `LEAD_NOT_READY`). Environment `LEAD_ONBOARDING_DRAFT_ON=WON` narrows the trigger back to WON only (default `ONBOARDING,WON`; CONFIGURATION_CATALOG).
- **Prefill.** Product kind (CLINIC, NURSE, PHARMACY, LAB from the provider type; empty when no product fits, the reviewer chooses), legal name, provider type, modules, market, **interest mode (STANDALONE or CONNECTED)** and the contact REFERENCE (`KL-XXXXXXXX`). Contact name, phone, e-mail, licences and the applicant note are NOT copied: the reference is the only link, the contact is read through the join request (decrypted, every read audited). Nothing travels in a URL except ids; logs carry ids, statuses and counts.
- **Assignee.** Defaults to the join request's owner (none when unassigned: no round-robin). The assignee gets ONE e-mail through the existing messaging hub (mock unless messaging is real; template `TODO_NEEDS_HUMAN_site_lead_onboarding_assigned`; only reference and type in the body) and only if that console user opted in to lead alerts with an e-mail address and the e-mail channel. Test leads send nothing.
- **Workflow.** (Approval, cancellation and the enrolment code were refined on 28 Nov 2026: see the two sections after this one.) `DRAFT -> SUBMITTED` (ops_admin or super_admin; needs a product kind and a lead that is still WON or ONBOARDING) `-> APPROVED | REJECTED` (**super_admin only, never the person who submitted it**: 403 `TWO_PERSON_RULE`, repeated by a database CHECK) ; `DRAFT/SUBMITTED -> CANCELLED`; `REJECTED/CANCELLED -> DRAFT` (reopen = the same row). **Approval records the decision and nothing else**: it never creates an organisation, an enrolment code, a connection request or a Passport identity. For a CONNECTED request the approved draft offers the existing read-only helper (Partner onboarding with kind and label prefilled, only the lead id in the URL), where a person still creates the one-time code; a STANDALONE request is created inside the Kiorly product by the operator.
- **Audit and trail.** Every step writes `AuditLog lead_onboarding.*` (draft_created, updated, submitted, approved, rejected, cancelled, reopened) and a `LeadEvent ONBOARDING` on the lead's trail. Test leads (`isTest`) get test drafts that are deleted with the lead by "Remove test data".
- **API** (ops_admin and super_admin): `GET /admin/lead-onboarding`, `POST /admin/lead-onboarding/by-lead/:leadId` (manual create for a request that was won before the feature), `GET|PATCH /:id`, `POST /:id/submit|approve|reject|cancel|reopen`. The lead detail carries `onboardingRequest` (link lead to draft); the draft carries `leadId` and `contactRef` (link back).
- **Ops console** (both editions): the lead detail has an Onboarding request panel; `/leads/onboarding` lists drafts (status, assignee, mode filters); `/leads/onboarding/:id` edits, submits, approves, rejects. EN and AR with Western digits.
- **Tests:** `leads/lead-onboarding.unit.spec.ts`, `test/lead-onboarding.int.spec.ts` (7), `apps/ops/src/__tests__/lead-onboarding-draft.test.tsx` (7, incl. Arabic), live `e2e/kx-test/tests/10c-lead-onboarding-draft.spec.ts`.
- **Decisions (all four closed on 28 Nov 2026):** ONBOARDING also creates the draft (yes); an approved CONNECTED draft pre-creates the enrolment code (yes); a round-robin owner and a reminder (yes); a LOST lead does NOT cancel its draft (confirmed: there is no auto-cancel anywhere).

#### Approval of a CONNECTED draft pre-creates the enrolment code (founder decision 28 Nov 2026; built)
- **What exists in the products (read-only check, nothing changed in the other repos).** The Kiorly side is `PartnerEnrolment` (`partner-onboarding/partner-enrolment.service.ts`): a one-time code `kxe_<id>.<secret>` generated server-side by `generateEnrolmentCode()` (kiorly-contracts), per product kind (CLINIC, NURSE, PHARMACY, LAB), single use, expiring (default 7 days, maximum 14), revocable; only the sha256 derived signing key is stored, never the code. Kiorly Clinic (`marketplace/kiorex-connect.service.ts`, `enrolmentIdOf`, header `X-Kiorly-Enrolment`), Kiorly Pharmacy and Kiorly Lab (`KiorexConnect` wizard, `EnrolmentCodeField`; Pharmacy and Lab `Docs/KIORLY_CONNECT_WIZARD.md`) already ask the operator for exactly this code in their "Connect to Kiorly" step and sign the first connection request with it. So the platform side was all that had to be built: the product repos are unchanged and behave as before.
- **When.** `POST /admin/lead-onboarding/:id/approve` (super admin, never the submitter) on a draft whose `mode` is CONNECTED. The decision and the code are written in ONE transaction: exactly one winner of a concurrent approval, exactly one code; a second approval is 409 `INVALID_STATE` and creates nothing. A STANDALONE draft gets no code (the organisation is created inside the Kiorly product).
- **What the code is.** The existing mechanism unchanged: kind = the draft's product, label = legal name + the join request reference, no `orgRef` (the organisation does not exist yet), 7 days, single use.
- **Who sees it.** The approval answer carries `enrolmentCode` and `shownOnce: true` for the approving super admin ONLY, rendered in the draft page (state of the page, never the query cache, a URL or browser storage) with Copy and "I copied it, hide it". It is not stored (only its hash), not in any list or GET, not in the audit log, the lead trail, the message log or an e-mail to the lead. Others see the state (ACTIVE, USED, REVOKED, EXPIRED, valid until) in the draft.
- **Lost or not copied.** `POST /admin/lead-onboarding/:id/enrolment` (ops_admin, super_admin, `kiorly_admin`) issues a NEW code, revoking the unused one in the same transaction, shown once to the caller; it also serves a draft approved before this feature. A USED code is not replaced there (409 `ENROLMENT_USED`; a lost intake key is recovered in Partner onboarding). Two simultaneous issues: one 200, one 409 `ENROLMENT_CHANGED`.
- **Audit.** `lead_onboarding.approved` (with the enrolment id), `lead_onboarding.enrolment_issued` (id, kind, via approval or reissue, revoked id), `partner_enrolment.created` (existing) and a trail line `APPROVED` / `ENROLMENT_ISSUED` on the join request. Ids only, never the code.
- **Still true.** Approval creates no organisation, no Passport identity, no connection request, no price, fee or commission record (integration test counts enrolments, connections and commission policy rows).

#### A draft is cancelled only by a reviewer (founder decision 28 Nov 2026; built)
- There is **no automatic cancellation anywhere** (checked in the code: a status change of the join request touches the draft only to create it). A join request that goes LOST leaves its draft exactly as it is (DRAFT or SUBMITTED); the join request page and the draft page say so ("The join request is Lost. This draft stays open until a reviewer cancels it"); submitting is blocked while the request is not Onboarding or Won (`LEAD_NOT_ACTIVE`), cancelling is not.
- `CANCELLED` exists (`DRAFT` or `SUBMITTED` to `CANCELLED`, `CANCELLED` or `REJECTED` back to `DRAFT`). `POST /admin/lead-onboarding/:id/cancel` needs `{ reason }` (1 to 300 characters, 400 `REASON_REQUIRED` otherwise), is open to every console reviewer (`ops_admin`, `super_admin`, `kiorly_ops`, `kiorly_admin`), is audited (`lead_onboarding.cancelled` with the previous status and the reason) and shown on the join request trail. An APPROVED draft is final (409).

#### Owner rotation (round-robin) for new join requests (founder decision 28 Nov 2026; built)
- **Rule.** A new join request is given to the next eligible console user in a fixed order (sorted by sign-in id), wrapping around. Eligible = holds `ops_admin`, `super_admin`, `kiorly_ops` or `kiorly_admin`, has been seen in the console within `activeWithinDays` (default 30; a user is registered on their FIRST authenticated request to any console route, see below, not only when they open the join requests page) and, when a list is configured, is on it. Inactive users and users not on the list are skipped.
- **Persistent and concurrency safe.** The pointer is the single row `LeadRoutingState` ("roundrobin": last sub, count), advanced under `SELECT ... FOR UPDATE` in the same transaction that writes the owner; twelve simultaneous requests over three users give four each (integration test). The owner is only written while it is still empty, so a person who assigns first wins and the turn is not spent.
- **Nobody eligible.** The request stays unassigned and carries `routingFlag = NO_ELIGIBLE_OWNER`: chip on the list and the request page, a counter in the attention cards, a `ROUTING` line on the trail, audit `lead.no_eligible_owner`. A human assignment clears it. Test requests are never routed (they would skew the rotation). A routing failure never fails the applicant (the request is already stored).
- **Marked.** `assignedVia` is `ROUND_ROBIN` or `HUMAN`; the trail shows "Assigned to X by the rotation" (actor `system:round-robin`, audit `lead.auto_assigned`).
- **Settings** (not environment variables): one versioned document, `GET|PUT /admin/leads/routing`, page `/leads/routing` ("Owner and reminders") in both consoles. Anyone with console access reads, **only a super admin saves** (403 otherwise), optimistic concurrency (409 `ROUTING_CONFIG_STALE`), audited (`lead.routing_changed`: sections and counts, not the user list), **no second approver by design** (no money, price, legal or safety effect). Default: rotation ON, everyone active eligible.

#### Reminders for untouched New join requests (founder decision 28 Nov 2026; built)
- **Clock.** Starts at creation (or at the last human touch) and counts WORKING time: default Sunday to Thursday 09:00 to 17:00 in the market zone (`MARKET_TIME_ZONE`, Africa/Cairo, daylight saving aware), all editable on the settings page. After **4 working hours** the owner is reminded (nobody owns it: the super admins); after **8 working hours (one working day)** the super admins are told. Both thresholds are settings.
- **A touch stops it** (and restarts it for a request that is still New): a status change, an internal note or an owner change made by a person. Tags, views and the automatic rotation do not count. A request that leaves New has no clock.
- **No spam.** Each stage is claimed by one conditional update (`remindedAt`, `escalatedAt`, which a touch resets): two sweeps, two instances or a restart send each stage once (integration test with three simultaneous sweeps). Test requests and requests that are not New never get one.
- **Delivery.** The existing notification layer (`MessagingHub`, EMAIL, mock mode by default, `MESSAGING_MODE`), only to console users who opted in to lead alerts with an e-mail address (their own consent, as for every lead alert); the body carries the reference and the type, never contact data. Templates `site_lead_reminder` and `site_lead_escalation` (EN and AR in `lead-notifier.ts`; the wording and the thresholds were CONFIRMED by the founder on 28 Nov 2026, so they no longer carry the TODO_NEEDS_HUMAN marker). The job runs on the platform's own interval scheduler (`JOBS_ENABLED`, every `LEAD_SLA_TICK_SECONDS`, default 300), the same infrastructure as the other platform jobs; no new service or queue.
- **In the console (both editions).** Every New request in the list shows an SLA chip (Within target, Reminder due, Escalated) and "Untouched since"; "Needs attention" cards (untouched, reminder due, escalated, due on my own requests, no eligible owner) filter the list (`?sla=due|escalated`); the Join requests menu entry carries a second badge with the number past the reminder time; the request page has a Reminders card with the exact times. The trail records every reminder (`REMINDER`), also when nobody could be e-mailed, so the in-app record is complete even with messaging off.

#### A new console user enters the rotation on the FIRST authenticated request (founder decision 28 Nov 2026; built)
- A global interceptor (`staff-registration.interceptor.ts`) runs after the auth guard on every API route: a verified token that holds `ops_admin`, `super_admin`, `kiorly_ops` or `kiorly_admin` registers or refreshes that person in `OpsStaffContact` (throttled to once per 5 minutes per process; a failed write is retried by the next request). So a person who signs in and opens any screen (the dashboard, Partner onboarding, anything) is already in the rotation for the next join request; opening Join requests is no longer needed. A person without a console role, and a request without a token, never register. Default is unchanged: every active console user is eligible; the optional list on `/leads/routing` still narrows it (a new user not on the list is registered but gets nothing). Tests: `test/lead-staff-registration.int.spec.ts` (3).

#### Send the code securely (founder decision 28 Nov 2026; built)
- **Where.** On the approved CONNECTED draft page, the approving super admin (super admin only; `ops_admin` and the Kiorly roles read the state) chooses **Send the code securely** next to the existing show-once actions, which stay as they are. `POST /admin/lead-onboarding/:id/send-secure`.
- **What it does.** In ONE transaction it issues a NEW one-time enrolment code with the existing mechanism (the unused one is revoked, the draft points to the new one), seals the code with AES-256-GCM (`FIELD_ENCRYPTION_KEY`, column `LeadEnrolmentReveal.codeEnc`) and creates a link: a random 32-byte token of which ONLY the sha256 is stored, valid 24 hours, single use. Any older link of the draft is revoked and its sealed code erased. At most 5 links per draft in 24 hours (429 `LINK_LIMIT`). It refuses a draft that is not APPROVED and CONNECTED, a join request without a readable phone (409 `LEAD_PHONE_MISSING`) and a code that was already used (409 `ENROLMENT_USED`).
- **Delivery.** The link goes to the join request contact through the shared messaging hub (`MessagingHub.sendWithFailover`, MOCK unless `MESSAGING_MODE` says otherwise): by e-mail when the applicant gave an address, otherwise WhatsApp, then SMS. The message is in the applicant's language (EN or AR), template id `lead_enrolment_link` (EN/AR wording founder-approved 8 Dec 2026; WhatsApp Meta registration is a provider go-live task). If no channel accepts it, the link is burned again, the answer says `secureLinkSent: false` and the unused code stays valid for the show-once path. The link is `PUBLIC_BASE_URL + /api/v1/public/lead-enrolment#<token>`: the token is in the URL FRAGMENT, which a browser never sends to a server, so no access log, proxy or referrer sees it.
- **The page behind the link** (`GET /api/v1/public/lead-enrolment`, one self-contained HTML document, no-store, noindex, nonce-based CSP `default-src 'none'`, no framing, EN and AR with RTL): it moves the token from the fragment into the body of its own POST calls and removes it from the address bar. Step 1 shows the masked phone and sends a 6-digit phone code (`POST /public/lead-enrolment/code`: WhatsApp then SMS, SECURITY class, template `lead_enrolment_otp`, valid 10 minutes, at most 3 sends per link 60 seconds apart, 6 per phone and day). Step 2 takes the code (`POST /reveal`): the enrolment code is returned ONCE and the sealed copy is erased by the same update that marks the link REVEALED (a simultaneous second reveal gets 404). Five wrong codes need a new phone code, eight close the link (423 `LINK_LOCKED`, sealed code erased). `POST /status` only says whether the link is usable and the masked phone. Unknown, malformed, expired and used tokens look alike to a guesser; every call is rate limited per address (`REVEAL_RATE_*`, defaults in CONFIGURATION_CATALOG) and bad tokens and wrong codes count against the same address.
- **Expiry.** A link ends after 24 hours: the page says so, the first access erases the sealed code and a sweep (every 10 minutes when `JOBS_ENABLED`) erases the rest (audit `lead_enrolment_reveal.expired`, a count only). The enrolment code itself lives 7 days as before; a lost or expired link is replaced by sending a new one.
- **What is never recorded.** The enrolment code and the token are not in logs (ids and counts only), lists, API views, the lead trail, audit text or the audit metadata; the console shows only the state of the latest link (not sent, sent, revealed, expired, replaced, closed after wrong codes), the channel and the times. Audit: `lead_enrolment_reveal.secure_link_sent`, `.secure_link_failed`, `.otp_sent`, `.revealed`, `.locked`, `.expired` and `lead_onboarding.enrolment_issued` (via `secure_link`); trail lines `SECURE_LINK_SENT`, `SECURE_LINK_REVEALED`, `SECURE_LINK_FAILED`. The only copy of the link is the message itself; in MOCK mode the hub keeps message bodies for the development inbox (as for every message), in real mode it stores no body. Test data: the table cascades with the draft ("Remove test data" removes it).
- **Migration** `20270317090000_lead_enrolment_reveal` (additive: one table `LeadEnrolmentReveal`, CHECK that a code is only kept while ACTIVE). **Tests:** `src/leads/lead-reveal.unit.spec.ts` (5), `test/lead-enrolment-reveal.int.spec.ts` (10: whole flow, roles, resend and the daily limit, undelivered link, phone-code limits and lockout, expiry and sweep, simultaneous reveals, guessing, missing phone, simultaneous sends), `apps/ops/src/__tests__/lead-routing.test.tsx` (2 new), live `e2e/kx-test` not run for this feature.

### Tests
`apps/api/src/leads/lead-routing.unit.spec.ts` (12: rotation order and fairness, working-time arithmetic across the weekend, night and the Cairo daylight saving change, SLA states, settings validation), `apps/api/test/lead-routing.int.spec.ts` (12), `apps/api/test/lead-enrolment-reveal.int.spec.ts` (10), `apps/api/test/lead-staff-registration.int.spec.ts` (3), `apps/api/test/lead-onboarding-enrolment.int.spec.ts` (6: concurrent approval, standalone, reissue, legacy approval, LOST and cancel), `apps/api/test/lead-onboarding.int.spec.ts` (7, updated), `apps/ops/src/__tests__/lead-routing.test.tsx` (13: list chips, cards and filters, request page, settings page incl. Arabic, cancel reason, code shown once). Earlier tests: `apps/api/src/leads/leads.unit.spec.ts` (validation, config, CSV), `apps/api/test/leads.int.spec.ts` (15 integration tests: intake, encryption at rest, idempotency incl. a race, rate limits, honeypot, size, duplicates, test data, access, filters, lifecycle, audit, CSV, settings, notifications), `apps/ops/src/__tests__/site-leads.test.tsx`, `apps/ops/e2e/site-leads.spec.ts` (`playwright.leads.config.ts`, both editions, EN and AR, axe), site tests in `kiorex-account/apps/kiorly-site`, and the deployed `e2e/kx-test/tests/10-site-leads.spec.ts`.

### Open (NEEDS_HUMAN)
Consent wording and privacy policy (counsel); copy review EN and AR; plan names, features and prices (the site shows marked placeholders); response-time promise on the success screen; real e-mail templates; retention period for leads (counsel); a Kiorly-only role split.

---

## Organization onboarding / data import (ops console)

_Former file: `Docs/PRODUCT_AREAS.md`_

Super admins onboard another organization by importing its legacy **SQL dump / CSV / XLSX** and its **patient files** into a quarantined batch. The platform scans, proposes a mapping and turns everything ambiguous into a task for a human. Nothing touches live clinical data until a **second super admin** approves. Mock providers only (CLAUDE.md): the commit target is `mock` until the Clinic receiver is built.

Code: `apps/api/src/onboarding-import/` (API) · `apps/ops/src/pages/Onboarding*.tsx` (console, route `/onboarding`, nav "Onboarding imports", AR/EN + RTL) · tests below. Sample data (100 % fake): `src/onboarding-import/sample/sample-data.ts` (`buildSample()`), used by unit, integration and e2e tests.

### Flow

| Step | What happens | Where |
|---|---|---|
| 1 Upload | Files go to the quarantine store (`StagingStore`, local FS now, S3 + SSE at go-live) as raw `application/octet-stream` (`POST …/files?name=`, ≤ 52 MB) or JSON base64. Magic-byte sniffing (extension/MIME never trusted), per-kind size limits (SQL 50 MB, tables 25 MB, patient files 15 MB), malware adapter (`MalwareScanner`, mock knows EICAR), PDF active content and CSV formula injection rejected. Rejected files become a `FILE_REJECTED` task; identical bytes become `DUPLICATE_FILE`. | `lib/file-scan.ts`, `adapters.ts` |
| 2 Scan | SQL is **parsed statically, never executed** (`lib/sql-parser.ts`: MySQL/Postgres/generic, `INSERT … VALUES`, `COPY … FROM stdin`, escapes, comments; DROP/GRANT/etc. are counted and reported, never run). CSV delimiter/BOM/encoding detection (UTF-8/16, windows-1256 fallback, double-encoding repair), XLSX via a bounded zip reader. | `lib/*` |
| 3 Map | Tables are classified to patients / appointments / visits / billing / documents and columns are matched (EN + AR synonyms, abbreviations like `pat_id`, `nat_no`). ≥ 0.85 confidence is applied silently, 0.6–0.85 raises `CONFIRM_MAPPING`, missing required fields raise `MAP_COLUMN_REQUIRED`, unknown tables `TABLE_UNCLASSIFIED`. | `lib/mapper.ts` |
| 4 Validate | Required fields, Egyptian phones (Arabic digits, `+20`), dates (ambiguous `03/04/1990` flagged, Excel serials), national-id checksum (century, birth date, governorate; derives dob/gender), gender words, mojibake, orphan references, duplicates (same national id, or same phone + name key with Arabic folding). | `lib/analyzer.ts`, `lib/normalize.ts` |
| 5 Match files | Patient files ↔ patients by documents table row, national id, phone, patient id (`P1001_…`), then name. Unique id/nid/phone ⇒ auto; name/id only ⇒ `CONFIRM_FILE_MATCH`; several candidates ⇒ `AMBIGUOUS_FILE`; none ⇒ `ORPHAN_FILE`. Never silently guesses. | `lib/analyzer.ts` |
| 6 Resolve | Resolution queue in the console. Actions: map column/table, edit value, merge / keep both / skip duplicate, assign patient or file, repair encoding, choose date format, skip row/file, ignore **with a mandatory reason**. Blockers must be resolved; warnings may be ignored. | `OnboardingBatchPage.tsx` |
| 7 Dry-run | Counts per entity, files to attach, merged patients, open warnings, ignored-with-reason, and a **report hash** (sha256 of the canonical records). | `GET …/dry-run` |
| 8 Two-person commit | `request-commit` (ops_admin or super_admin) → `approve` (**super_admin only, ≠ requester, ≠ creator**, must present the report hash) → `commit` (super_admin). Any data-changing decision after the request voids it (hash mismatch → back to READY). | service |
| 9 Commit | Entity order patients → appointments → visits → billing → documents, chunked, each item carries `imp:<batch>:<entity>:<sourceKey>` as idempotency key; `ImportCommitItem` is unique on it. A crash leaves `COMMIT_FAILED`; `commit` again resumes without duplicates. | service |
| 10 Rollback | `rollback` (super_admin, reason) asks the target to remove everything tagged with the batch, marks items `ROLLED_BACK`. `purge-staging` deletes blobs and parsed rows afterwards. | service |

State machine: `DRAFT → NEEDS_REVIEW ⇄ READY → AWAITING_APPROVAL → APPROVED → COMMITTING → COMMITTED | COMMIT_FAILED → …`, `COMMITTED|COMMIT_FAILED → ROLLING_BACK → ROLLED_BACK`. Uploads and decisions are locked once committing starts.

### Design rules

* **Deterministic analysis.** `analyze()` is a pure function of (parsed tables, staged files, decisions). Every UI action stores a decision keyed by a stable task key and re-runs it, so the queue is idempotent and a re-scan after new uploads keeps earlier decisions. Resolved tasks that no longer occur stay as history.
* **PHI.** Rows and files live only in the staging tables/blobs (`ImportFile.tables`, `ImportTask.payload`). Logs carry ids, sizes, kinds and codes only; the audit log (`onboarding.*` actions) carries counts and task types, never values or file names. Task contexts shown to ops mask names/phones in duplicate lists. Tests assert that known sample names, phones, national ids and file names never reach logs or audit.
* **Audit.** batch_created, file_staged/rejected, task_resolved, commit_requested/approved/rejected/started/resumed/failed/completed, rollback_started/completed/failed, staging_purged.
* **No live-table writes in the platform.** The platform is not a clinical system of record (ADR-005). Records go to the Clinic through `ImportTarget`: `mock` (default, `IMPORT_TARGET_MODE=mock`) or `kiorly` (HMAC, below).

### API (ops-only, `/api/v1/admin/onboarding/imports`)

`POST /` create · `GET /` list · `GET /:id` · `POST /:id/files` · `POST /:id/rescan` · `GET /:id/tasks?status&severity&type&page` · `POST /:id/tasks/:taskId/resolve` · `POST /:id/tasks/resolve-many` · `GET /:id/patients?q` (assign picker) · `GET /:id/dry-run` · `POST /:id/request-commit` · super-admin: `approve` `reject` `commit` `rollback` `purge-staging` · `GET /:id/audit`. Errors are `{code, message}` with stable codes (`TWO_PERSON_RULE`, `BLOCKERS_OPEN`, `REPORT_CHANGED`, `COMMIT_FAILED_RESUMABLE`, `IGNORE_REASON_REQUIRED`, …) which the console localizes.

### Clinic contract (draft, additive, NOT yet implemented on the Clinic side)

`POST /marketplace/v1/imports/{batchId}/records` body `{ orgId, entity, items:[{ idempotencyKey, sourceKey, data, file?:{name,contentBase64} }] }` → `{ results:[{ sourceKey, targetId }] }` (idempotent per item key, 409 on key reuse with different payload) and `POST /marketplace/v1/imports/{batchId}/rollback {orgId}` → `{ removed }`. The Clinic must tag every created row with `importBatchId`, resolve `data.patientTargetId` for child entities, allocate MRNs itself, de-duplicate against patients that already exist in the tenant, and store documents through its ADR-036 storage pipeline (KEEP ≤ 4 MB, REDUCE ladder above). Client side is in `KiorlyClient.importRecords/importRollback` + `KiorlyImportTarget`. See `kiorly-contracts/docs/ORG_IMPORT.md`.

### Tests

* Unit: `apps/api/src/onboarding-import/lib/onboarding-lib.unit.spec.ts` (parsers, encoding, normalisation, scan, analyzer).
* Integration: `apps/api/test/onboarding-import.int.spec.ts` (roles, quarantine, full flow, two-person rule, crash + resume, idempotency, rollback, PHI-free logs/audit).
* Console: `apps/ops/src/__tests__/onboarding.test.tsx` (vitest) and `apps/ops/e2e/onboarding.spec.ts` (Playwright, real Passport: ops_admin prepares, super admin approves/commits/rolls back, 20 files, Arabic RTL).
* Cross-service: `e2e/test/19-org-onboarding.e2e.ts` (live API, real tokens).
* Manual demo: log in as the ops super admin, open **Onboarding imports**, create a batch, upload the files that `buildSample()` produces (write them with the snippet in the e2e spec).

### Go-live (NEEDS_HUMAN, provider pass)

Real malware scanning (ClamAV / GuardDuty Malware Protection for S3) behind `MalwareScanner`; S3 staging bucket behind `StagingStore` (private, SSE, lifecycle expiry ≤ 30 days, tofu); the Clinic receiver above; retention period for staged PHI and a DPA/consent basis for importing another organization's patients (counsel); a launch flag (`ops.org_import`) would need a `@kiorly/contracts` FLAG_KEYS bump, so it is deliberately not added here.


### Commit target (mock vs Kiorly Clinic)

`IMPORT_TARGET_MODE=mock` (default, nothing leaves the platform) or `kiorly` (HMAC `POST /marketplace/v1/imports/{batchId}/records|rollback` on the Clinic; `scripts/up.sh` starts the dev stack with `kiorly`). The Clinic receiver provisions the organization, creates patients, appointments, visits, invoices and documents (through its upload storage adapter), is idempotent per item key, chunk-atomic, audited with counts only, and supports batch rollback. The integration client needs the `ONBOARDING_IMPORT` scope (the Clinic dev seed grants it to `kx_dev_client`). Contract: `kiorly-contracts/docs/ORG_IMPORT.md`. Document chunks are 2 files.

---

## Partner onboarding (ops console), ADR-040

_Former file: `Docs/PRODUCT_AREAS.md`_

Kiorly ops connect standalone clinics, nurses, pharmacies and labs through **Partner onboarding** (`/partner-onboarding` in `apps/ops`, API `apps/api/src/partner-onboarding`).

| Piece | Where |
|---|---|
| Table `PartnerConnection` (PHI-free, secrets encrypted and wiped at Go live) | `prisma/migrations/20261124170000_partner_connections` |
| Signed intake + status poll | `POST/GET /api/v1/partners/v1/connection-requests` (public; published in contracts 1.9.0; one-time enrolment code for the first request, issued intake key afterwards; replay-protected, rate limited, 64 KiB cap, uniform 401) |
| Enrolment codes | `/api/v1/admin/onboarding/enrolments` (ops: create / list / revoke) and the "Enrolment codes" panel on `/partner-onboarding`; table `PartnerEnrolment` (migration `20261125090000_partner_intake_enrolment`) |
| Ops API | `/api/v1/admin/onboarding/partners` (ops_admin prepares; approve is super_admin only) |
| Step model (pure, unit tested) | `partner-onboarding/steps.ts` |

**Automated (idempotent, re-run with one click):** credentials, signed handshake (pharmacy `GET /catalogue`, lab `GET /tests`, clinic `GET /marketplace/v1/connection/:orgRef`), catalogue/provider dry-run counts, flags and launch-gate evidence, market/pack, duplicates (client key, existing providers, same name), required documents and terms.
**Human (highlighted):** review documents, verify licence (reference required), confirm fees (an organisation override is set on the Policy page, never invented here), launch-gate evidence for `kiorly.pharmacy_orders` / `kiorly.lab_bookings` (recorded only through the human super-admin gate route), approval (a different super admin than the requester and the licence verifier), Go live.
**Go live** needs every step green; it activates the registry entry (pharmacy/lab), ensures the partner's org-scope flags are ON, tells Clinic over the signed marketplace API and notifies the partner through the mock notification layer. Pause, resume, request changes and reject require a reason. Credential rotation is applied only after a passing handshake.

**Enrolment code (how a partner starts).** Ops create a code for the partner (product, a label, optionally the organisation id it is bound to, validity 1 to 14 days), hand it over through a trusted channel, and the owner pastes it into the "Request to go live" step of Connect to Kiorly. It is shown once, works once, expires, can be revoked while unused, and every step is audited without the code. The first request is signed with it; Kiorly answers with an intake key that signs later requests. Details and error codes: INTEGRATION.md and `kiorly-contracts` 1.9.0.

**Several live partners of one kind.** Outbound pharmacy and lab calls are routed per registration (see INTEGRATION.md, "Several live partners of one kind"): carts, orders and bookings carry `registrationId`, existing rows were backfilled to the single registration that served them, webhooks only move the owning registration's orders, the ops Orders page shows the owning partner, and org-scope flags `pharmacy.kiorex_orders` / `lab.kiorex_bookings` switch one partner off without touching the others.

**Shared rate limits.** The intake limits (per IP, per organisation, failed-auth block, status poll) live in Postgres (`RateLimitBucket`, migration `20261126091000_rate_limit_bucket`, `common/rate-limit.ts` `PgRateLimiter`): one atomic `INSERT .. ON CONFLICT DO UPDATE .. WHERE count < limit RETURNING` per hit on an aligned fixed window, so every API instance shares one counter, concurrent requests never over-admit and a refused hit is not counted. Same limits, same `429 RATE_LIMITED` with `Retry-After` (seconds to the end of the window). A fixed window can admit up to 2x the limit across a window edge. Expired rows are swept by a 10-minute job (and opportunistically). The in-memory limiter is used by unit tests only (or `RATE_LIMIT_STORE=memory`). The counters survive an API restart: e2e suites that burst the intake call `resetRateLimits()` (`e2e/src/db.ts`).

**Nurse lab relay per registration.** `LAB_NURSE` registrations carry `labRegistrationId` (the lab registration of the same lab tenant; `POST/PUT /admin/partners/lab_nurse`). A Nurse `LabOrderPlaced` is routed by its `preferredLabId`: matched to the lab registration that reports that lab, then to the nurse client paired with it; the relay row stores `registrationId`, custody and status calls use it, and a lab event for another lab's order is ignored and audited. One nurse client and at most one lab: unchanged. No lab named: the oldest nurse client. An unknown lab or an unpaired lab is a definitive `REJECTED_BY_LAB` (`LAB_NOT_FOUND`, `LAB_NURSE_NOT_REGISTERED`, `AMBIGUOUS_LAB`). Migration `20261126092000_nurse_lab_routing` backfills existing rows to the first active nurse client, paired with the oldest lab registration.

Gaps: the Pharmacy and Lab sign-in throttles (`auth.controller` `throttle`) are still per process; Kiorly has no poll of the partner for dispense status (progress arrives by signed webhook, reconciliation covers money only); real notifications, counsel-approved wording and real gate evidence are NEEDS_HUMAN.

### Partner leads and the onboarding funnel (front door, ADR-040 amendment)

The state-aware **Kiorly** tab of each product has a "Talk to us" form. A lead may come from an organisation that has no enrolment code yet, so it uses a **separate, low-privilege signed endpoint** (it can only create a lead or a counter marker; it cannot register, approve or read anything).

| Piece | Where |
|---|---|
| Tables `PartnerLead`, `PartnerFunnelMark` (migration `20261126120000_partner_leads`) | one lead per (kind, org); one marker per (kind, org, stage); contact details only, never PHI |
| Signed lead | `POST /api/v1/partners/v1/leads` (kind, orgRef, orgName, contactName, role, phone and/or e-mail, preferred time, note, consent `true`; strict shape, unknown fields refused, 4 KiB cap) |
| Funnel marker | `POST /api/v1/partners/v1/funnel` (kind, orgRef, stage `INTERESTED` or `STARTED`; idempotent) |
| Signing | same envelope as the intake: `X-Kiorly-Timestamp` + `X-Kiorly-Signature: sha256=HMAC(key, "<ts>.<rawBody>")`, key = `sha256hex(PARTNER_LEAD_SIGNING_SECRET)`, nonce replay protection. The secret is a deployment value shared with the products as `KIORLY_LEAD_SIGNING_SECRET`; outside production a fixed dev value is used, in production an unset secret means nothing authenticates and the API refuses to start (`/health/ready` shows `leadSigning`). The value may be `current,previous` during a rotation window (dual accept). Setup and rotation: `scripts/setup-partner-lead-secret.sh` and NEEDS_HUMAN.md "Partner lead signing secret". NEEDS_HUMAN: provision it per environment |
| Errors | 400 shape, 429 `RATE_LIMITED` + `Retry-After`, ONE uniform 401 `LEAD_UNAUTHORIZED` for every authentication failure |
| Rate limits (shared Postgres limiter) | per IP 10 leads / 60 markers per minute, per organisation 5 leads / 30 markers per hour, failed-auth block per IP (env `LEAD_RATE_*`) |
| Ops | `/partner-leads` in `apps/ops`; API `GET /admin/partner-leads` (`status`, `kind`), `PATCH /admin/partner-leads/:id` (status, assignee), `POST /admin/partner-leads/:id/notes`, `GET /admin/partner-leads/funnel?days=` |

**Lead status** is NEW, CONTACTED, STARTED, SUBMITTED, LIVE, CLOSED. Ops set it by hand (CONTACTED, CLOSED); STARTED, SUBMITTED and LIVE follow the organisation automatically (a wizard-started marker, then its connection request, then LIVE) and are never lowered. The row links to the onboarding request once one exists.

**Funnel** counts distinct organisations in the chosen period: interested (viewed the Kiorly tab while standalone, or clicked Talk to us), started the wizard, submitted (a connection request exists), live. A later stage implies the earlier ones, and the percentages are conversion from the previous stage and from interested. Products send only organisation id + product kind + stage; nothing else.

Gaps: markers rely on the products being online when the tab is viewed (best effort, never blocks the UI); the lead e-mail/WhatsApp notification to the Kiorly team is not built (ops read the page); the shared signing secret is deployment-wide, not per organisation.

---

## G-HOST: do signed partner requests bind the Host header? (decision, 27 Nov 2026)

_Former file: `Docs/PRODUCT_AREAS.md`_

Gap G-HOST (`_docs/environments/ENVIRONMENTS.md`): "whether signed partner requests bind the Host header".

### Finding (verified in `@kiorly/contracts` 1.13.1, `src/hmac.ts`)
The Kiorly request signature is HMAC-SHA256 over a canonical string of five parts only: `timestamp \n nonce \n METHOD \n path (query excluded, global prefix included) \n sha256(body)`.
The `Host` header, the scheme and the port are **not** part of it. The partner-statement route adds an optional second HMAC over the query string (`X-Kiorly-Query-Signature`), also without the host. Inbound webhooks use `<timestamp>.<body>` and no host either. No authentication code in `apps/api/src` reads the `Host` header (the only readers are the widget embed controller, for its own self-origin).

### Recommendation: do not bind the Host header. Keep the current scheme and bind the environment through the secret.
Reasons:
1. **It would break working traffic.** Partners sit behind CloudFront, an ALB or App Runner, which rewrite or normalise `Host` (and a custom domain such as `clinics.test.kiorly.com` is going to be added next to the permanent `cloudfront.net` host, both valid for the same origin). A signed host would differ between the signer and the verifier.
2. **It is not backward compatible.** Every signer (Kiorly platform, Clinic, Pharmacy, Lab) and every verifier would have to change in one step, plus a dual-accept period. That is a contracts major-style change for no isolation gain.
3. **The risk it targets is already closed by key separation.** Cross-environment replay (a signature made for `test` accepted by `pilot` or `prod`) needs the same secret in two environments. Secrets are per environment (`secretref:/<product>/<env>/<purpose>`, validator rule), per partner registration, and the Clinic statement route derives a secret per organisation. Signatures also carry a one-time nonce (replay is 401) and a five-minute skew window, and the path (with its `/api/v1` prefix) is signed.
4. **Pilot and prod share one plane and one API host set**, so a host binding would not separate them anyway; pilot versus prod is a tenant matter, handled by the release cohort (G-COHORT, `OrganisationAttribute.releaseCohort`).

### Rules that make the decision safe (enforce in review and runbooks)
- Never reuse a partner secret or client key across `test`, `pilot`/`prod`: separate registrations per environment (the `kx-test` template already forces `/test/` secret references).
- A partner registration is keyed by `clientKey`; the verifier resolves the secret from the key, so a stolen test key does not open production.
- Keep the nonce store shared between all API containers of an environment.

### If a stronger guarantee is ever required (not now)
Add an **optional audience** to a v2 canonical string (for example the registry environment id, not the raw `Host`): `kiorly-sig-v2\n<env-id>\n...`, advertised by a new header, verifiers accept v1 and v2 for 90 days (same dual-support rule as the contracts changelog), then require v2 per partner by configuration. Binding an environment id survives host aliases and proxies, unlike `Host`. Needs a contracts minor release and a coordinated change in four products; open it only on counsel, partner or pentest demand.

### Side note found while verifying (no change made)
`signKiorlyRequest` also returns an `X-Kiorly-Client-Secret` header (`KIORLY_HEADERS.clientSecret`) for the legacy marketplace scheme. Sending the secret itself on the wire is acceptable only inside TLS; the partner routes added since (statement, rates) verify the HMAC alone. Consider dropping the header at the next major.

---

## Kiorly Pay: the phased unified layer (status, honest)

_Former file: `Docs/PRODUCT_AREAS.md`_

Principle (founder, 25 Nov 2026): Kiorly provides software (orchestration, routing, reconciliation, reporting); **licensed payment partners process and settle funds; Kiorly never holds funds in the design**. Any funds-flow, licensing or settlement-account question is NEEDS_HUMAN for counsel (CBE rules): this document decides none of them.

| Phase | Asked | Delivered in this change (PAY-READY) | Not delivered |
|---|---|---|---|
| 1 One adapter contract | one shared contract for Kiorly Pay, the Clinic SaaS billing gateway interface and Clinic patient channels; Paymob (with wallets), Fawry, InstaPay, bank / IPN | **Shared package `@kiorly/pay-contract` 0.1.0** (repo `kiorly-pay-contract`, pure TypeScript, no network): neutral adapter, event, status and capability types (wire-compatible with `PspEvent`), bank / IPN adapter (signed webhook with replay window, CSV / JSON file ingest, reversals, dedupe, masked payer), config-only wallet skeleton on Paymob wallet methods (`PAYMOB_WALLET_INTEGRATION_IDS`, no direct Vodafone Cash adapter). **Vendored tarball** in both repos (`vendor/kiorly-pay-contract-0.1.0.tgz`, `file:` dependency, nothing published to any registry, same recipe as `@kiorly/contracts`). Kiorly: `bank_ipn` is a PSP (own integration key `BANK_IPN`, real-mode guard, settings, connection check, webhook `/pay/webhooks/bank_ipn`), Paymob honours `rail: wallet`. Clinic: every SaaS billing gateway is available as a contract adapter (`PaymentGatewayRegistry.getPayAdapter`), front-desk collections are prepared through the contract (`POST /billing/pay/collections/prepare`: rail, reference, tenant channel instructions) | The bank's real IPN layout and signature (the neutral layout is the default; `BANK_IPN_CONFIG_JSON` / `CLINIC_BANK_IPN_CONFIG_JSON` override it; **NEEDS_HUMAN LG-INT-PAY-14**); wallet integration ids (created at Paymob by the founder); the Clinic's `TenantPaymentChannel` stays the tenant's own manual channel (no schema change) |
| 2 Reconciliation, disputes, invoice matching | settlement reconciliation, chargeback management, automated invoice matching, ops / finance pages | previous items plus **automated matching**: IPN rows are matched to Kiorly payments (`PayMatchSignal`) and to Clinic invoices (`ClinicPayMatch`) with a confidence score; AUTO only when reference AND remaining amount are exact and the runner-up is clearly behind (floors: confidence >= 0.9, margin >= 0.1, config kind `PAY_MATCHING_POLICY`), otherwise a **finance-role-only review queue** (Kiorly: `finance`, `super_admin`; Clinic: `FINANCE_OFFICER`, `GROUP_ADMIN`, `PLATFORM_SUPER_ADMIN`); confirm still passes the payment's own amount / currency checks, reversals never auto-apply, re-uploads change nothing, tenant isolated. Ops page *Pay matching and risk* (AR / EN, axe) | Matching of vendor **settlement lines** to invoices (the exact settlement reconciliation exists; the fuzzy queue is IPN only); receipts as a match source (the contract supports `RECEIPT`, no ingest endpoint yet); Clinic web screens (API only) |
| 3 Links and QR | payment links and dynamic QR for clinic collections, home visits, invoices | signed (HMAC), **expiring (60 s to 7 days), amount-locked, single-use** links: Kiorly `POST /admin/payments/links` + public `/pay/l/:token` (atomic single use, concurrency tested, a failed checkout gives the link back); Clinic `POST /billing/pay/links` for invoices, home visits and front desk (consumed by the first payment of exactly the locked amount, cancel, expiry, public payer view). QR plan: `PROVIDER` only when an adapter says it supports a vendor QR, otherwise `LINK` (QR encodes our hosted link, never presented as a bank-app QR) | **No vendor QR adapter** (InstaPay / wallet QR need each vendor's QR API: config-only, capability `qr: PROVIDER` is false everywhere); QR image rendering is the web's job (`qrcode` is already a Clinic and web dependency); patient web / app pay-link screens |
| 4 Routing | per market / provider / organisation preference, failover on outage, cost and success-rate ordering | previous items plus **per-organisation preference** (`PUT /admin/payments/organisations/:id/provider-preference`, ordered + blocked list, audited) and **success-rate-aware ordering** (Wilson lower bound over 30 days, `PAY_ROUTING_POLICY`: strategy `preference` / `success` / `cost`, floors on sample size); an organisation pin survives a mild dip and loses only below 50% lower-bound success; unset fees are never ranked cheap | Fee **values** (NEEDS_HUMAN LG-INT-PAY-3); wiring `orderedCandidates` into every deposit checkout (today the unified link checkout uses it; the booking deposit path still uses `PspConfigService.candidates`) |
| 5 Reporting and fraud | multi-branch / platform rollups; payment fraud (velocity, card testing, amount anomalies, repeated failures), shadow first | previous items plus the **payment fraud scorer in SHADOW mode** (velocity, card testing, amount anomaly vs account median, repeated failures, fingerprint reuse across accounts) on every capture / failure, `PayFraudAssessment` review queue (support / super admin decide, finance reads), **no enforcement mode exists** (modes `SHADOW` / `FLAG` only, no ban, no block), thresholds in maker-checker kind `PAY_FRAUD_THRESHOLDS` clamped to safety bounds (at most one rule off). Rollups: Kiorly platform / organisation / provider / day (finance only, json, CSV with BOM, PDF), Clinic branch / organisation (json, CSV, Arabic and English PDF) | Arabic PDF on the Kiorly side (no Arabic font there; the Clinic has one: the Kiorly PDF is Latin only, CSV carries Arabic); Clinic payment fraud scorer (Kiorly payments only); Playwright run of the new ops page (component tests + axe only) |
| POS / terminals | design note and adapter interface only | below | no vendor chosen, no code |
| B Commissions | automatic collection through the provider's chosen PSP, transparent ledger views for platform and provider (CSV / PDF, AR / EN), configurable collection mode, finance roles | **COM-1 (branch `com-collect`)**: claim ledger mirrored from the Clinic, three modes (net-from-payout, saved-method charge, invoice) per market and per organisation with maker-checker config, per-organisation provider choice, idempotent runs, dunning with invoice fallback, reconciliation, audited CSV exports, ops console page *Commissions* (finance and super admin), Clinic page Admin > Billing > Kiorly commissions (finance-only by default, CSV, bilingual PDF). See `INTEGRATION_RUNBOOK_PAYMENTS.md` "Commission collection (COM-1)" and `LG-COM-1..10` | real saved-method charging through each provider (fails closed), automatic invoice matching (this lane), Pharmacy and Lab pages, staff-app cards, platform PDF statements, Playwright 320-2560 |

### POS / card terminal design note (no vendor chosen)

A terminal is a **payment channel**, not a PSP: the cardholder taps on certified hardware, the card never touches Kiorly (SAQ-A / P2PE stays with the terminal vendor). The interface a vendor must fit:

```ts
interface TerminalAdapter {
  name: string;
  /** Start a sale on a paired terminal; returns a reference and waits for the terminal's signed result (webhook or poll). */
  startSale(i: { terminalId: string; reference: string; amountMinor: number; currency: string }): Promise<{ pspRef: string }>;
  cancelSale(i: { pspRef: string }): Promise<void>;
  /** Same neutral event the PSP adapters produce (payment.captured / failed / refund.settled / dispute.*). */
  verifyWebhook(raw: string, headers: Record<string, unknown>): PspEvent | null;
  refund(i: { pspRef: string; refundId: string; amountMinor: number }): Promise<{ pspRefundRef: string }>;
  status(i: { pspRef: string }): Promise<PspStatus>;
}
```
Everything after the event (ledger, idempotency, disputes, settlement import) is the code that exists. Open for counsel and finance: merchant of record, terminal ownership, settlement account, receipts.


### Kiorly Pay unified layer: what was built after PAY-READY (LG-INT-PAY-14..19)

* Package: `kiorly-pay-contract` (git repo beside `kiorly-contracts`), `npm test` (34 tests: IPN, wallet, matching incl. property tests, links, routing, fraud incl. property tests, rollups). Release: `npm run pack:local`, then `scripts/vendor-into.sh <consumer> <package.json> <relative vendor path>` in each consumer; commit `vendor/`, `package.json`, lockfile together.
* Kiorly: migration `20270302090000_pay_unified_layer` (4 tables, no money, no card data); config kinds `PAY_FRAUD_THRESHOLDS`, `PAY_MATCHING_POLICY`, `PAY_ROUTING_POLICY` and `BANK_IPN` in `INTEGRATION_MODES`; tests `pay-unified.unit.spec.ts`, `test/pay-unified.int.spec.ts` (private database per run); ops page `/pay-ops`.
* Clinic (branch `kiorex`, local only): migration `20270303090000_pay_unified_collections`; `billing/pay/*`; tests `pay-collections.node.test.ts`, `pay-collections.integration.test.ts`.
* Everything uses the real-mode guard: the bank IPN PSP is `BANK_IPN` in `INTEGRATION_MODES`; links, matching and reports make no vendor call at all.
* Open for humans: LG-INT-PAY-14 (bank IPN spec, account and beneficiary label), -15 (wallet integration ids), -16 (QR vendor APIs), -17 (fraud thresholds calibration and who reviews), -18 (matching thresholds and who may confirm), -19 (funds-flow / licensing review of the whole layer: counsel, CBE). Commission ledger views, collection modes and finance roles belong to the commission lane and were not touched.

---

## Reference catalogues (national medicine list and lab tests): master in the platform (ADR-063)

_Former file: `Docs/PRODUCT_AREAS.md`_

Decision and deviations from the research brief: `_docs/adr/ADR-063-national-reference-catalogues.md` (workspace). Research, licence verdicts, draft letters: `_docs/research/REFERENCE_CATALOGUES_MOH_RESEARCH.md`. Contract: `@kiorly/contracts` 1.14.0, `openapi/kiorex-reference-catalogue.v1.openapi.json`.

**There is no catalogue content in this repository.** Both catalogues start empty. Data enters only through an uploaded file that a second super admin approves. The files under `apps/api/test/fixtures/reference/` are synthetic, labelled TEST, used by tests only, and refused by the API outside a test run.

### Console: Kiorly admin and Kiorly ops, "Reference catalogues" (`/reference-catalogues`)
- Two cards (EDA medicines, LOINC tests) with source badge, licence chip, as-of date, release (LOINC), snapshot number, item count, approvals waiting.
- **Items**: search (Arabic normalisation, pg_trgm), filters (form or specimen system, product type or class, registration or LOINC status, withdrawn, Arabic name, GTIN), keyset pagination, detail with the version history and the licence evidence of each version, CSV export (licence gated, audited, five per hour per person, `#` header lines carry the attribution, the as-of date, the source and, for LOINC, the required notice).
- **Imports**: New import (source, as-of, licence, licence evidence, LOINC release, full or delta file), upload CSV or XLSX, validation report (errors and warnings per row, detected column mapping, unused columns), comparison with the current list (added, changed, unchanged, withdrawn, reinstated, samples, full CSV), Send for approval (warnings must be acknowledged), then the second super admin sees "waiting for your approval" and Approves or Rejects (reason). **Restore snapshot N** creates a rollback import that goes through the same approval.

### Roles
| Action | Roles |
|---|---|
| read list, items, imports, issues, diff | `ops_admin`, `super_admin`, `kiorly_ops`, `kiorly_admin` |
| create import, upload, rediff, submit, cancel, restore request | `super_admin`, `kiorly_admin` (the maker; only the maker uploads, submits or cancels) |
| approve, reject, export switch | `super_admin`, never the maker (API 403 `TWO_PERSON_RULE`, database CHECK) |
| export CSV | ops roles; `kiorly_admin` for the Kiorly roles; refused while the licence record does not allow it |

`apps/api/src/auth/kiorly-roles.ts` lists the Kiorly allowances; `test/kiorly-roles.int.spec.ts` proves every other route stays closed.

### API (all under `/api/v1`)
`GET/PATCH admin/reference-catalogues`, `GET .../:kind/items|facets|items/:itemKey|imports|export.csv`, `POST .../:kind/imports|restore`, `GET .../imports/:id|issues|diff.csv`, `PUT .../imports/:id/file?name=` (`application/octet-stream`, at most 50 MB), `POST .../imports/:id/rediff|submit|cancel|approve|reject`. Feed (products): `GET reference/v1/catalogues`, `GET reference/v1/:kind/snapshot?since&after&limit`.

### Import file format
- CSV (comma, semicolon or tab, UTF-8, BOM allowed) or XLSX (first sheet, text cells; dates as text `YYYY-MM-DD` or Excel date serials).
- Headers are matched by alias, case and punctuation ignored. **Medicines**: `Reg No` (required), `Trade Name` (required), `Trade Name (Arabic)`, `Generic Name`, `Strength`, `Strength Unit`, `Dosage Form`, `Route`, `Pack unit and details`, `Pack Size`, `Applicant`, `Company name`, `Product type`, `License status`, `Registration Date`, `Reg Expiry date`, `Storage condition`, `Price status` (text, not a price), `GTIN`, `ATC`, `Public Price` + `Public Price As Of` + `Public Price Source` (a price needs both, otherwise error). **LOINC**: the LOINC table column names (`LOINC_NUM`, `LONG_COMMON_NAME` required; `COMPONENT`, `PROPERTY`, `TIME_ASPCT`, `SYSTEM`, `SCALE_TYP`, `METHOD_TYP`, `CLASS`, `SHORTNAME`, `EXAMPLE_UCUM_UNITS`, `STATUS`, `EXTERNAL_COPYRIGHT_NOTICE`, `VersionFirstReleased`, `VersionLastChanged`) plus `ARABIC_NAME`, `ARABIC_COMPONENT`, `ARABIC_SYSTEM`, `ARABIC_SOURCE`.
- Checks: required fields, duplicate key in the file, GTIN check digit, LOINC check digit, dates, bad encoding, price with source and date, large removal.
- Fields the source does not state stay empty. Nothing is defaulted, inferred or invented (no Rx or OTC, no schedule, no price, no ATC).

### LOINC helper
`node apps/api/scripts/loinc-import-helper.mjs --loinc Loinc.csv --out loinc-import.csv [--arabic arJO32LinguisticVariant.csv] [--classes CHEM,HEM/BC,... | ALL] [--drop-third-party] [--active-only]`. Reads your local files only (streaming), keeps the lab classes you choose, drops codes with a bad check digit (and says how many), merges the optional linguistic layer as a draft Arabic layer tagged `ARABIC_SOURCE`, keeps `EXTERNAL_COPYRIGHT_NOTICE` with the row. Never commit the downloaded or the generated file. Test: `src/reference-catalogue/loinc-helper.unit.spec.ts` with synthetic files only.

### Data model (migration `20270320090000_reference_catalogues`, additive)
`ReferenceCatalogue` (one row per kind, licence, attribution, export switch, current snapshot), `ReferenceImport` (provenance, status, two-person CHECK, trigger: never deleted once submitted, provenance never changes), `ReferenceImportRow` and `ReferenceImportIssue` (staging while the import is open), `ReferenceItem` (one row per item version, trigger: append-only, only closing a version may change; one current version per item; partial indexes and a trigram GIN index on current rows).

### Feed
Two ways in (`ReferenceFeedGuard`), both HMAC over the canonical request with the secret never sent, and the page is signed with the same secret: (1) the control-plane product key (`X-Kiorly-Product-Key`), per product; (2) the DEDICATED feed client of the environment (`KIORLY_REFERENCE_FEED_CLIENTS`, `X-Kiorly-Client-Key` scheme; platform `KIORLY_REFERENCE_FEED_CLIENTS` (JSON array of `{product, keyId, secret}`; `product` is `kiorly-pharmacy` or `kiorly-lab`; key id at least 8 and secret at least 32 characters; at most two active entries per product for rotation) and, in each product, `KIORLY_REFERENCE_FEED_CLIENT_KEY` + `KIORLY_REFERENCE_FEED_CLIENT_SECRET`. NOT the plan-price pair and no fallback to it. `DRUG_EG` is served only to `kiorly-pharmacy` and `LAB_LOINC` only to `kiorly-lab`; the other kind answers 403 `FEED_NOT_FOR_PRODUCT`; each pull is logged with product and key id. Read-only reference data, no tenant data. Pages carry the current version of every item changed after `since` (withdrawn items as status WITHDRAWN), the catalogue's licence and attribution, and `nextAfter` for keyset paging. An empty catalogue answers a signed empty page at snapshot 0. `REFERENCE_FEED_DISABLED=true` answers 404. Generate a pair per environment with `scripts/gen-reference-feed-credentials.mjs <env>` (workspace root).

### Tests
Unit: `src/reference-catalogue/*.unit.spec.ts` (reader, mapping, XLSX, LOINC helper). Integration (private database): `test/reference-catalogue.int.spec.ts` (roles, validation, maker-checker, database rules, search and paging, diff, stale base, rollback, LOINC export and notice, feed signatures and scoping), `test/kiorly-roles.int.spec.ts`. Console: `apps/ops/src/__tests__/reference-catalogues.test.tsx`.

# Marketplace and provider-services separation: design, boundary map, staged plan

Status: DRAFT for founder review, 19 Dec 2026. Evidence labels: BUILT (exists in this PR), MEASURED (read from the repo by `apps/api/scripts/module-dependency-map.mjs` on `origin/main` 521ad811), ESTIMATE (reasoned, not measured), UNVERIFIED (not observed).
Scope: `apps/api` in this repo (kiorly-marketplace is a public repo: this document contains architecture only, no security findings). No runtime behaviour changes in this pass.

## 1. Decision and goals (founder, 19 Dec 2026)

1. Design and boundary map first, then a gradual separation that gets about 80% of the benefit: clear boundaries, independent failure, independent CI and PR flow.
2. Marketplace PRs must flow independently of provider-services PRs (path-filtered CI, one aggregate required check, separate deploy triggers where possible).
3. Full separation (two deployables, separate databases or schemas, communication only through signed API and events) is MANDATORY before platform launch. This document plans for it; the 80% is a waypoint, not the finish.
4. If the marketplace goes down, provider services keep working (clinic, pharmacy, lab, dental, radiology and nursing sites, the provider-sites engine, booking for CLINIC_LINK), and vice versa as far as reasonable.
5. Independent of both: control plane and flags, identity/auth, payments (Kiorly Pay), the single communication layer (platform MessagingHub only).

Vocabulary: MARKETPLACE = patient discovery, growth/acquisition, patient products, public SEO site. PROVIDER = provider services: provider sites and domains, onboarding, the booking core, vertical backends, widget. SHARED = control plane, identity, Pay, comms, platform kernel, admin console.

## 2. Today (MEASURED)

One NestJS modular monolith (`apps/api`), one process, one PostgreSQL database, one Prisma schema.

| Fact | Value |
|---|---|
| top-level modules in `apps/api/src` | 109 (all classified, see section 4) |
| import edges between modules / distinct module pairs | 2,818 / 609 |
| imports that bypass a `-public` façade, excluding the `common` and `prisma` kernel | 0 (the existing `module-boundaries.unit.spec.ts` holds) |
| Prisma models | 570 (172 SHARED-owned, 301 MARKETPLACE, 97 PROVIDER after section 6 decisions) |
| models touched by both MARKETPLACE and PROVIDER code | 50 (all have a declared owner now, `boundaries/table-ownership.json`) |
| lines of code by zone | MARKETPLACE 61,456 / PROVIDER 27,130 / SHARED 106,371 (ops 43,124 and help 15,365 are SHARED and the two largest modules) |

So the façade discipline is already strong. The coupling that blocks separation is not deep imports, it is (a) direct calls between zones through façades, (b) SHARED modules that import zone modules, (c) shared tables, and (d) one process and one database.

### 2.1 Zone to zone coupling (module pairs / import edges)

| edge | module pairs | imports |
|---|---|---|
| MARKETPLACE to PROVIDER | 19 | 34 |
| PROVIDER to MARKETPLACE | 15 | 27 |
| SHARED to MARKETPLACE (inversion) | 21 | 35 |
| SHARED to PROVIDER (inversion) | 29 | 45 |
| MARKETPLACE to SHARED | 168 | 1,095 |
| PROVIDER to SHARED | 133 | 450 |
| inside MARKETPLACE / PROVIDER / SHARED | 24 / 36 / 164 | 70 / 77 / 985 |

Direct MARKETPLACE and PROVIDER coupling is small: 34 module pairs, 61 imports, 60 offending files. The shared platform inverted dependencies (SHARED importing zones) are the larger problem: 50 pairs, 80 imports, 78 files.

### 2.2 Top coupling hotspots (MEASURED)

| hotspot | why it matters |
|---|---|
| `webhooks` (SHARED) imports 17 zone modules | inbound Clinic and partner events are routed by direct calls. Target: publish typed events; zones subscribe. |
| `ops` (SHARED, 43k LOC) imports 12 zone modules | admin API for both sides in one module. Target: admin routes register per zone (the admin route inventory already exists). |
| `ai-gateway`, `market`, `commissions`, `pay`, `status`, `relationships`, `organization-registry`, `engagement`, `enterprise-ops` | each imports 1 to 3 zone modules (for example `pay` imports `growth` 5 times, `commissions` imports `kiorly` 3 times). Target: ports and events, no zone imports in shared code. |
| `growth` (MARKETPLACE, 23k LOC) is imported by `lab`, `pharmacy`, `homecare`, `widget`, `booking`, `pay`, `market`, `ops`, `webhooks` | attribution, growth config and slugs leak into provider code. Target: attribution event plus a read port. |
| `kiorly` (Clinic HMAC client, PROVIDER) is imported by `growth`, `commissions`, `rx-relay`, `records`, `trust` | marketplace modules call the Clinic link directly. Target: provider-owned `ClinicLinkPort`. |
| `booking` (PROVIDER) fan-out 15, imports `patient`, `pay`, `engagement`, `outbox`, `market`, `growth`, `passport-scale`, `availability` | the booking core calls Pay, comms and growth in process (section 7). |
| `provider-site-*` vertical backends import marketplace modules (`records`, `family-hub`, dental `Review`) | in-flight V6 lanes; seams to put behind one port file each. |

Full numbers are produced by `npm run boundaries:map -w apps/api` (markdown) and `npm run boundaries:metrics -w apps/api` (scoreboard, section 12).

## 3. Target architecture

```
                       patients / marketplace web, mobile                 provider sites, widget, ops console
                                   |                                                     |
                      +------------v------------+                        +---------------v-------------+
                      |  MARKETPLACE service    |   signed API + events  |  PROVIDER-SERVICES service  |
                      |  discovery, growth,     |<---------------------->|  booking core, provider     |
                      |  patient products,      |   (ports, section 5)   |  sites + domains, onboarding|
                      |  public SEO site        |                        |  vertical backends, widget  |
                      +-----+---------+---------+                        +-----+---------+-------------+
                            |         |                                        |         |
        owns schema marketplace       |                                        |         owns schema provider
                            |         +----------------+  +--------------------+         |
                            v                          v  v                              v
                    +---------------------------------------------------------------------------+
                    |  SHARED PLATFORM (independent of both)                                    |
                    |  control plane + flags  |  identity/auth (Passport)  |  Kiorly Pay ledger |
                    |  single comms layer (MessagingHub)  |  audit  |  outbox/event transport |
                    +---------------------------------------------------------------------------+
```

Rules of the target:
1. A zone never imports another zone's code, never reads another zone's tables. It calls a port (HTTP, HMAC-signed, idempotency key) or consumes an event (outbox, at-least-once, dedupe by event id).
2. SHARED never imports a zone. Zones register themselves with shared (flag definitions, admin routes, webhook handlers, template packs) at start-up.
3. Every port has a local read model or a safe degraded answer so a dead peer degrades a feature, not the service (section 8).
4. Products (Clinic, Pharmacy, Lab, Dental, Radiology) pull the control-plane flag snapshot and keep a last-known-good copy on disk, so they survive control-plane downtime (stage 1, product repos).
5. The final shape is two zone deployables plus the shared platform. The shared platform may stay one deployable at first (control plane, identity client, Pay, comms in one "platform" service) and split later; that is a founder decision (section 13).

## 4. Module classification (MARKETPLACE / PROVIDER / SHARED)

Source of truth: `apps/api/boundaries/classification.json` (every module has a zone and a note; new `provider-*`, `patient-*`, `passport-v*` modules inherit by prefix). Counts: MARKETPLACE 38, PROVIDER 30, SHARED 41, unclassified 0.

MARKETPLACE (38): analytics, availability, care-hub, channels, continuity, diagnostics, early-access, feedback, growth, growth-metrics, insurance, leads, medical-travel, partner-leads, passport-care, passport-finance, passport-scale, passport-v2-g4, passport-v2-g5, passport-v2-g6, passport-v2-g7, passport-v3-g2, passport-v3-g3, passport-v3-g4, passport-v3-g5, patient-acquisition, patient-expenses, patient-organizer, patient-trust, public-site, records, revenue-assurance, rx-relay, rx-verify, seo-settings, surgical-care, trust, workflow-automation.

PROVIDER (30): applicant-portal, booking, catalog, dental-care, homecare, imaging, kiorly, lab, onboarding-import, onboarding-kpis, partner-onboarding, pharmacy, professional, provider-applications, provider-domains, provider-entitlements, provider-ops, provider-provisioning, provider-registry, provider-signals, provider-site-booking, provider-site-clinic, provider-site-seo, provider-sites, provider-success, site-plans, telemedicine, verticals, waitlist, widget.

SHARED-PLATFORM (41): auth, passport, passport-v2-g1 (identity); control-plane, market, kiorly-markets, policy, channel-config (control plane and configuration); pay, patient-pay, commissions, finance-documents (money); comms, messaging, engagement (communication); outbox, platform, webhooks, common, prisma, health, status, reliability, sandbox, qualification, demo (transport and kernel); patient, family-hub, empi, relationships, organization-registry (patient and organisation identity); partners, providers (registries; `providers` is the third-party integration adapter registry, not healthcare providers); ai-gateway, safety, content-i18n, reference-catalogue, address, help, ops, enterprise-ops (cross-cutting).

Contested classifications that need the founder's sign-off (section 13): booking and catalog as PROVIDER (the booking core serves CLINIC_LINK, so it must survive a marketplace outage), the vertical backends (pharmacy, lab, imaging, dental-care, homecare, verticals) as PROVIDER, commissions and partners as SHARED, patient and family-hub as SHARED (identity core), professional as PROVIDER although it also carries surgical and travel tables.

Split candidates (a module whose halves belong to different zones; planned as part of stages 1 to 3): `catalog` (provider directory stays PROVIDER, search read model moves to MARKETPLACE), `engagement` (send gate SHARED, patient reminders MARKETPLACE), `ops` (per-zone admin routes), `professional` (surgical and travel parts to MARKETPLACE), `patient` (identity core SHARED, marketplace-only parts MARKETPLACE).

## 5. Boundary mechanics: ports and events

Port = a typed interface owned by the callee zone, published as types in `@kiorly/contracts`-style files (no zone code import), implemented first in process (adapter calls the real service), later over signed HTTP. Event = outbox row with a versioned schema; consumers are idempotent.

Ports to introduce (first batch, from the measured M<->P pairs):

| port (owner) | replaces direct calls from | main operations |
|---|---|---|
| `BookingPort` (PROVIDER) | channels, feedback, trust, provider-site-clinic backend, provider-site-* | quote, hold, confirm, cancel, reschedule, status by external reference |
| `ProviderDirectoryPort` (PROVIDER) | public-site, channels, feedback, trust, medical-travel, surgical-care, ai-gateway | get provider, list by filter, availability summary; feeds the marketplace search read model by events |
| `ClinicLinkPort` (PROVIDER) | growth, commissions, rx-relay, records, trust, pay | Clinic HMAC calls behind the circuit breaker |
| `PartnerOnboardingPort` (PROVIDER) | leads | enrol, status |
| `SitePlansPort` (PROVIDER) | leads, ops | plan and offer lookup |
| `AttributionPort` (MARKETPLACE, event-first) | lab, pharmacy, homecare, widget, booking, pay | attribution captured as an event; growth config read as a cached snapshot |
| `PatientIdentityPort` (SHARED) | booking, provider-site-*, waitlist | identity, consent, dependant guardian check |
| `PayPort` (SHARED) | booking, provider-site-booking, vertical backends | section 7 |
| `NotifyPort` (SHARED) | booking, vertical backends, marketplace | the existing NotificationService, kept as the only sender |

Events (outbox, versioned): `booking.confirmed|cancelled|completed|no_show`, `payment.deposit_captured|refunded|released`, `provider.published|updated|unpublished`, `slot.changed`, `attribution.captured`, `flag.changed`, `consent.changed`. Several already exist (`pay.deposit_captured` is consumed by booking today).

## 6. Data ownership

Rule: every table has exactly one owner; others use the owner's port or a read model fed by the owner's events. Declared in `boundaries/table-ownership.json`; undeclared single-zone models are inferred from usage; a model touched by both zones with no declaration fails the linter (R5).

Counts (MEASURED after decisions): SHARED 172, MARKETPLACE 301, PROVIDER 97 of 570. Tables touched by both zones: 50, all declared. Highlights:

| table(s) | owner | other side uses |
|---|---|---|
| `BookingIntent`, `BookingEvent`, `KiorlyPatientLink`, `Provider`, `ProviderApplication`, `Registry*`, `PartnerConnection`, `PartnerEnrolment`, `WidgetRegistration`, `LabOrder`, `LabBooking`, `PharmacyOrder`, `Imaging*`, `ProfessionalCalendarEntry` | PROVIDER | marketplace reads through `BookingPort` and `ProviderDirectoryPort`, search read model by events |
| `Review`, `SharedRecord`, `RecordShareConsent`, `GrowthSlug`, `GrowthConfigVersion`, `AnalyticsEvent`, `Surgical*`, `Travel*`, `RaDispute`, `PartnerRegistration`, `PartnerIntakeNonce`, `VerticalBooking` | MARKETPLACE | provider code (booking, catalog write `AnalyticsEvent`; dental backend reads `Review`) switches to events or a read port |
| `PatientProfile`, `Dependant`, `CareFamilyGrant`, `Identity*`, `FlagDefinition`, `PaymentIntent`, `Refund`, `AuditLog`, `OutboxEvent`, `KvState`, `Message`, `WebhookReceipt`, `SafetyAlert` | SHARED | identity API, Pay API, audit writer API, event transport; each service gets its own outbox/inbox at stage 5 |

Shared tables need an owner service and an API before the database split (stage 5): identity (`PatientProfile`, `Dependant`, `Identity*`), Pay (`PaymentIntent`, `Refund`, ledger), audit (`AuditLog`), flags (`FlagDefinition` and approvals). Raw SQL and `$queryRaw` table references are not counted by the scanner (limitation; stage 3 adds a raw-SQL pass).

## 7. Booking, payment and refund consistency across the boundary

Today booking calls Pay in process: `intentForBooking`, `createDepositIntentWithRewards`, `captureOnConfirmation`, `releaseForBooking` (COMPLETED, FORFEITED), `holdForReview`; Pay reports back through the outbox (`pay.deposit_captured`, `pay.review_resolved`). Pay and ledger already use an idempotency key plus ledger entry plus outbox event in one transaction, and "captured but booking dead means automatic refund".

Target contract (works in process now, over signed HTTP later):
1. Every cross-service command carries an idempotency key derived from the business object: `deposit:<bookingId>`, `capture:<bookingId>`, `release:<bookingId>:<COMPLETED|FORFEITED>`, `refund-order:<paymentId>:<reason>` (this one exists). The callee stores the key with the result and replays it.
2. State changes are announced by outbox events written in the same transaction as the state change. Consumers keep an inbox table (event id unique) so redelivery is harmless.
3. Saga (orchestrated by the booking core): hold slot, create deposit intent, patient pays, `payment.deposit_captured`, confirm with Clinic, `booking.confirmed`. Compensations: confirm fails or times out then `refund-order` (existing), slot hold expires by TTL, uncertain Clinic call stays `HELD/UNCERTAIN` and is re-read by reference (existing rule, never a new key).
4. Pay down: new deposit-required holds answer a typed, retryable "payment unavailable"; deposit-free bookings and CLINIC_LINK bookings continue; capture and release commands queue in the outbox and drain on recovery.
5. Booking down: Pay keeps captured funds HELD; nightly reconciliation (existing) refunds captured-but-dead bookings; marketplace shows booking status from its read model with an "updating" state.
6. Reconciliation jobs (existing nightly booking and Pay reconcilers) become the safety net for lost events; each new port adds a reconcile query to the job list and a metric.

Out of scope here: any change to money logic. A parallel agent is editing `booking.service.ts` (CLINIC_LINK gate); this plan does not touch it.

## 8. Failure-mode matrix (target, with today's state)

| Component down | Marketplace does | Provider services do | Today (single process) |
|---|---|---|---|
| MARKETPLACE service | (down) | provider sites, CLINIC_LINK booking, widget, vertical backends, onboarding keep running; attribution events queue in the outbox | everything is one process: all down |
| PROVIDER services | search and directory served from the read model (stale, marked); booking and quote show "unavailable, retry"; growth, content, reviews keep working | (down) | all down |
| Control plane | uses last-known-good flag snapshot (stage 1); no flag changes possible; launch-locked flags stay at their last value | same | flags evaluated in process; Clinic and other products pull a snapshot from here and have no cache yet (UNVERIFIED in product repos) |
| Identity (Passport) | existing sessions valid until token expiry; JWKS cached; no new sign-ins | same; staff and guest-claim flows degrade | same, JWKS cache exists in auth |
| Pay (Kiorly Pay) | deposit-required bookings blocked with a typed error; free flows continue | same for sites; capture/release queue | bookings that need a deposit fail |
| Comms (MessagingHub) | notifications queue, retried, deduped; no business flow blocked | same | outbox retry exists |
| Database | each service has its own database after stage 5; before that one DB outage stops all | same | all down |
| Clinic link (`kiorly`) | n/a | circuit breaker per clinic (existing); holds for that clinic answer 503 | existing |

Acceptance for each row is a failure drill on kx-test (stage 6): stop the peer, run the provider and marketplace smoke journeys, record results. Chaos drill scripts use AWS TEST only.

## 9. Machine-checkable boundary rules (BUILT in the lint PR)

`npm run lint:boundaries -w apps/api` (part of `npm run lint -w apps/api`, so CI `api` job). Files: `apps/api/boundaries/{classification,table-ownership,config,baseline,baseline-inflight}.json`, `apps/api/scripts/{module-dependency-map,lint-boundaries}.mjs`, unit spec `apps/api/src/service-boundaries.unit.spec.ts`.

| rule | meaning | initial severity | baseline entries (MEASURED) |
|---|---|---|---|
| R1 | MARKETPLACE and PROVIDER code must not import each other (even through a `-public` façade); use a port or an event | error for new | 60 files |
| R2 | a zone module must not read or write a table owned by the other zone | error for new | 147 |
| R3 | SHARED code must not import a zone module | error for new | 78 |
| R4 | SHARED code must not touch a zone-owned table | warn | 158 |
| R5 | a table touched by both zones must have a declared owner | error | 0 |
| R6 | a top-level module must be classified (prefix rules cover new lane modules) | warn | 0 |

Existing violations are in `baseline.json` (443 entries), so they never block; a violation not in the baseline fails when its rule is `error` and only warns when it is `warn`. The baseline only shrinks: `--update-baseline` removes fixed entries, adding needs `--allow-growth` in a reviewed PR. `baseline-inflight.json` holds five keys of open V6 lane PRs (#410 to #414) so they stay green; delete it when those lanes merge or move behind ports. Warn to enforce: flip a rule to `error` in `config.json` (R4 and R6 first candidates after stage 2). No exceptions list for naming or any other gate is touched.

## 10. Independent PR flow: path-filtered CI (BUILT in the CI PR)

The CI PR builds on the lint PR (it reads `classification.json`). Design:
- `changes` job runs `.github/ci/changed-zones.mjs` on the PR file list. Push to `main`, `workflow_dispatch` and any doubt run everything.
- Never filtered: gitleaks, `api` (lint, typecheck, unit including the naming, flag, MFA-gate and boundary specs, contract tests, flag-OFF tests, OpenAPI), security and edge-case specs, workspaces lint and typecheck, the `gate` job.
- Filtered on PRs only: `api-integration` suites, `mobile`, `web-apps`, `playwright-hermetic`, `site-audit`.
- Integration selection: only when every changed file is MARKETPLACE or PROVIDER module source, an integration suite, or under `apps/mobile/`. Affected modules = changed modules plus every importer, transitively (module import graph). A suite is skipped only if its label (modules it imports plus the longest module name prefixing its file name) is non-empty, disjoint from the affected set and the suite itself did not change. Unlabelled suites always run, and so do repo scanners (suites that read the file system or whose name says route, openapi, inventory, naming, flag, boundary, roles). Anything else (a SHARED module, `common`, Prisma schema or migrations, Docs, ops, web, OpenAPI, workflows, test helpers) runs the full suite, exactly like today.
- Aggregate: new job `ci-required` (always runs, needs every job). It fails on any failed or cancelled job and on any skipped job that was not skipped by the `changes` decision. This is the single check name to require if branch rules are ever re-enabled (currently there is no branch protection, `Docs/CI_MERGE_GATE.md`); it replaces listing eight job names.
- Separate queues: PR runs already have one concurrency group per PR (class A); main keeps class B from the V9 programme. A marketplace-only PR no longer occupies provider integration shards (measured effect below). A per-zone required check is not needed because `ci-required` lists what ran.

MEASURED effect on a single-module change (`changed-zones.mjs` run over each of the 68 zone modules, 307 integration suites): median module change skips 220 suites, average 144 of 307 (47%), 44 of 68 modules skip at least 100 suites. Hub modules (`growth`, `booking`, `kiorly`, `catalog`, `availability`, `provider-success`) skip none, because SHARED aggregators (`ops`, `webhooks`) import them and everything imports those; that is the same coupling the boundary rules shrink, so CI savings grow with the baseline. Main still runs 100% of suites on every push (UNVERIFIED until the first main run after merge). Residual risk: a suite label is a heuristic for suites that boot the whole app; a PR can pass while a skipped suite would fail, and main catches it. Mitigation: unlabelled suites always run, contract tests and unit tests are never filtered.

Coordination: V9 (`claude-cicd-v9`, `_docs/ci-cd/` in Clinic) owns concurrency classes and the 8-shard plan; this PR touches only the `changes` job, a filter step and the `ci-required` job.

## 11. Staged plan

Each stage has an exit criterion measured by `npm run boundaries:metrics -w apps/api` or CI, a rollback, and a rough cost (ESTIMATE, person-weeks of one engineer-agent pair; infrastructure cost is TEST-environment monthly, production not decided).

| stage | content | exit criteria | rollback | cost |
|---|---|---|---|---|
| 0 Foundations (this pass) | design doc, classification, boundary lint with baseline, zone-aware CI, `ci-required` | both PRs merged, `ci-required` green on main, metrics published | revert the two PRs; no runtime effect | done in this pass |
| 1 Seams as in-process ports | define the ports of section 5 as types plus in-process adapters; move the 60 R1 files behind them; last-known-good flag cache in each product repo; per-port circuit breaker and timeout | R1 baseline at most 12 files, R5 and R6 zero, LKG cache present in Clinic, Pharmacy, Lab, Dental, Radiology and drill passes with control plane stopped | each port keeps the old path behind a build-time alias for one release; revert the adapter file | 3 to 4 weeks; 0 infra |
| 2 Events instead of shared-calls | `webhooks`, `pay`, `commissions`, `market`, `ai-gateway`, `ops` stop importing zones: typed events plus registries (admin routes, webhook handlers, template packs); inbox tables | R3 at most 16, R4 warn to error, `webhooks` and `ops` import no zone module | keep the old subscriber alongside the new one until parity is proven | 3 to 4 weeks; 0 infra |
| 3 Data ownership in schema | Postgres schemas `marketplace`, `provider`, `shared` in the same database, additive migrations with compatibility views; DB roles per zone; cross-owner access through ports | R2 at most 30, R4 at most 32; DB role per zone cannot read the other schema in a test | views keep the old names; moving a table back is a metadata change | 4 weeks; 0 infra |
| 80% waypoint | stages 0 to 3 plus path-filtered CI and failure drills in process (kill a zone module's routes by flag, circuit-break ports) | section 11.1 | n/a | about 11 to 14 weeks total |
| 4 Two deployables, one database | one image, two entry points (marketplace, provider-services) composed from the same code; ports switch to signed HTTP with per-port flag (`separation.port.<name>.remote`, default OFF, ops flags, not launch-locked); separate deploy workflows on kx-test; platform stays embedded in both or in a third entry point | all ports remote on kx-test for 14 days without a failed reconcile; failure matrix drills pass (section 8) | flip the port flags back to in-process; both entry points still ship from one image | 4 to 6 weeks; +1 small app container on the TEST host (ESTIMATE under USD 50 per month) |
| 5 Separate databases, platform extracted | database per service (marketplace, provider, platform) with backfill, dual read, verification and cutover per table group; identity, Pay, comms, control plane as the platform service(s) with their own database | row-count and checksum parity per table group, reconcile green for 14 days, no cross-schema query in logs, R1 to R4 all zero | dual-write window; point reads back to the old database; old schema kept read-only for 30 days | 6 to 8 weeks; second and third database (ESTIMATE USD 100 to 250 per month each at TEST size; production sizing needs the hosting decision) |
| 6 Cutover and freeze | remove in-process fallbacks, chaos drill of every row of the matrix, runbooks, on-call, CODEOWNERS per service, per-service deploy and rollback | scoreboard all zero, drills pass, founder sign-off | the stage 5 rollback; the freeze gate is a founder decision | 2 weeks |

### 11.1 What "80%" means

80% is reached when ALL of these are true: (1) R1, R2, R3 and R4 baselines are each at most 20% of today's (R1 at most 12, R2 at most 30, R3 at most 16, R4 at most 32) and R5, R6 are zero; (2) every contested table has an owner and every cross-owner read goes through a port or an event; (3) the control-plane last-known-good cache is in every product and a drill with the control plane stopped passes; (4) a zone-only PR skips at least 40% of integration suites for the median zone module (today 47% for a single-module change but 0 for hub modules; the target is to cut hub modules too); (5) per-zone failure drills in process pass (kill marketplace routes, provider routes, Pay, comms) with the behaviours in section 8; (6) `ci-required` is the only merge signal and main still runs everything. Verdict at the end of stage 0: NOT reached. Stage 0 delivers measurement and the CI split, about 25% of the 80% by this definition (items 4 and the tooling for 1 to 3). Reaching it is stages 1 to 3, about 11 to 14 weeks (ESTIMATE).

## 12. Ready for full separation: measurable checklist

Run `npm run boundaries:metrics -w apps/api`. Today (MEASURED 19 Dec 2026): R1 60, R2 147, R3 78, R4 158, R5 0, R6 0, M<->P module pairs 34, 52 models have an explicit owner declaration (the 50 touched by both zones plus shared-kernel tables).

Ready for stage 4 (two deployables) when: R1 = 0 and R2 = 0 and R5 = R6 = 0; R3 at most 5 and each remaining entry has a ticket; every port in section 5 has an in-process adapter, a typed contract test and a reconcile query; inbox tables exist for all event consumers; control-plane LKG cache verified in all product repos; failure drills (section 8) pass in process.
Ready for stage 5 (separate databases) when: R4 = 0; every shared table (section 6) has an owner API; no raw SQL crosses a schema (scanner pass added in stage 3); DB roles per zone enforced for 14 days with zero denied-query errors in kx-test logs; Pay ledger extraction plan approved by the founder (money movement gate).
Ready for launch (stage 6) when: all of the above, plus the chaos drill of every matrix row on kx-test passes twice, per-service deploy and rollback runbooks exist, CODEOWNERS split, and the founder records sign-off. Full separation must land before platform launch; the launch date is not in this repository, so the schedule below is relative.

Proposed schedule (ESTIMATE, from 5 Jan 2027, subject to the PR backlog rule and lane work): stages 1 and 2 by 12 Feb 2027, stage 3 by 12 Mar 2027 (80% waypoint), stage 4 by 30 Apr 2027, stage 5 by 18 Jun 2027, stage 6 by 2 Jul 2027. The founder gives the launch date; the cutover must complete at least four weeks before it.

## 13. Decisions needed from the founder

1. Platform launch date (the full-separation deadline) and the freeze window before it.
2. Booking core ownership: PROVIDER (recommended, serves CLINIC_LINK) versus a third "booking" service.
3. Classification sign-off for the contested modules in section 4 (booking, catalog, vertical backends, commissions, partners, patient, family-hub, professional, ops).
4. Shape of the platform: one platform service (control plane, identity client, Pay, comms) versus separate services; recommended: one platform service at stage 4, split Pay out at stage 5 if money-movement review wants it.
5. Pay ledger extraction is money movement: approval gate before stage 5 touches ledger tables.
6. Hosting and database technology for production (Huawei Egypt, AWS later): needed to size stage 5; TEST only until then.
7. Acceptable degraded behaviour: deposit-required bookings blocked when Pay is down (recommended) versus allowed without deposit.
8. Repository layout: keep one monorepo with two deployables and CODEOWNERS (recommended until stage 5) versus split repos.
9. Budget for the extra TEST and production infrastructure of stages 4 and 5.
10. Whether R4 and R6 become `error` at stage 2 (recommended) and who may approve `--allow-growth`.

## 14. Risks and open items

- Parallel lane PRs add cross-zone imports faster than the baseline shrinks: mitigated by R1 error for new violations and `baseline-inflight.json`; the coordinator may need to ask lanes to put marketplace calls behind one port file.
- `ops` (43k LOC) is the largest SHARED module and imports 12 zone modules; splitting admin routes per zone is the largest single refactor.
- Scanner limits: static relative imports and Prisma delegate calls only; raw SQL, dynamic requires and Nest DI by token string are not seen (stage 3 adds a raw-SQL pass, stage 4 verifies by running each entry point alone).
- Estimates in sections 11 and 12 are not measurements.

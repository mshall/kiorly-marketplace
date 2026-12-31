> **Full overview (moved from the root README on 1 Dec 2026).** The root README is a short landing page; the document index is in this folder. Links were rewritten to work from here.

<div align="center">

<img src="assets/kiorly-logo.svg" alt="Kiorly" height="72">

# kiorex-platform

**The Kiorly patient marketplace: web, mobile, ops console and the Kiorly API.**
Real slots from real clinics, deposits through Kiorly Pay, verified reviews, and the feature-flag control plane.

![NestJS](https://img.shields.io/badge/NestJS-12-3730A3?logo=nestjs&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7-0369A1?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-3730A3?logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-19%20%2B%20Vite%208-0369A1?logo=react&logoColor=white)
![Expo](https://img.shields.io/badge/Expo-SDK%2058-3730A3?logo=expo&logoColor=white)
![Node](https://img.shields.io/badge/node-26%20LTS-0369A1?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3730A3?logo=typescript&logoColor=white)
![Tailwind](https://img.shields.io/badge/Tailwind-4-0369A1?logo=tailwindcss&logoColor=white)
![Status](https://img.shields.io/badge/status-pre--launch-E8735E)
![Providers](https://img.shields.io/badge/providers-mocked-lightgrey)
![License](https://img.shields.io/badge/license-private-lightgrey)

[Quick start](#quick-start) · [Architecture](#architecture) · [Flows](#key-flows) · [Screens](#screens) · [Docs](#where-to-read-next) · [Ecosystem map](https://github.com/mshall/kiorly-workspace)

</div>

> **Synthetic data only.** QA personas, logins and reset steps: [Docs/TEST_DATA.md](TEST_DATA.md) (DEV ONLY).
> **Demo data for manual testing** (personas, counts, click-path test scripts, role checklists): [DEMO_DATA.md](../DEMO_DATA.md) (DEV ONLY).

---

## What and why

Kiorly is the patient side of the ecosystem. Patients find a verified doctor, pick a **live slot from the clinic's own schedule**, pay a deposit and get reminders. Kiorly Clinic stays the only system of record for appointments (ADR-005); this platform books against it with holds and idempotency keys, keeps its own money ledger (Kiorly Pay), and runs the **control plane** that lets the super admin switch any capability on or off per market or organisation. One NestJS modular monolith serves the patient web app, the Expo app and the ops console.

<img src="assets/platform-architecture.svg" alt="Kiorly platform architecture" width="100%">

## At a glance

| | |
|---|---|
| **API** | NestJS 12 + Prisma 7 + PostgreSQL 16, `:4000`, prefix `/api/v1`, 56 tables, 21 bounded modules |
| **Apps** | Patient web (React 19, Vite 8, Tailwind 4, `:5180`), ops console / super admin (`:5181`), Expo SDK 58 app (`:8081`) |
| **Toolchain** | Node 26 LTS, npm 12, TypeScript 6.0, Jest 30, Vitest 5, ESLint 10; see [`Docs/ARCHITECTURE.md`](ARCHITECTURE.md) |
| **Languages** | Arabic and English, RTL verified; Jost + IBM Plex Sans Arabic |
| **Identity** | Kiorly Passport OIDC (auth code + PKCE), JWT RS256 with `aud=kiorly-api` |
| **Talks to** | Kiorly Clinic (HMAC REST + webhooks), Pharmacy and Lab (partner APIs), Passport (OIDC) |
| **Money** | Idempotency key + outbox event + ledger entry + reconciliation on every path |
| **Providers** | All mocked (`MODE=mock`): messaging, PSP (`sandbox-fake`), video, maps, AI |
| **Standing rule** | No tax-authority reporting, ever (ADR-011); a test enforces it |

## Features

| Area | What patients and ops get | Status |
|---|---|---|
| Discovery | Search by specialty, doctor or clinic, map with clustering, next slots inline | :white_check_mark: |
| Booking | Hold, confirm with `Idempotency-Key`, reschedule, cancel by policy | :white_check_mark: |
| Deposits | Kiorly Pay, refunds, pay links, weekly payouts, double-entry ledger | :white_check_mark: mock PSP |
| Waitlist | Join only when full; autofill offers on freed slots | :white_check_mark: |
| Reviews | Verified-visit reviews, moderation, aggregates synced to Kiorly | :white_check_mark: |
| Records | Patient vault, shared records, prescription QR, follow-ups | :white_check_mark: |
| Family | Dependants and guardians via Passport, family shares | :white_check_mark: |
| Home visits and care plans | Address book, coverage, nurse timeline, safety console | :lock: launch-locked (gates GHV1/2) |
| Pharmacy, Lab, Telemedicine | Orders, bookings and sessions through partner services | :lock: launch-locked |
| AI navigation | Gateway with PHI redaction, labels and quota | :lock: launch-locked, fake provider |
| Control plane | Flag registry, gates, two-person rule, audit, signed snapshots, push | :white_check_mark: |
| Ops console | Directory, timeline, outbox replay, finance, moderation, messaging, safety | :white_check_mark: |

## Architecture

```mermaid
flowchart LR
  P[Patient web :5180]
  O[Ops console :5181]
  M[Expo app :8081]
  API[Kiorly API :4000]
  DB[(PostgreSQL<br/>kiorly_platform)]
  PP[Kiorly Passport :4400]
  KC[Kiorly Clinic :3010]
  PH[Pharmacy :3100]
  LB[Lab :3200]
  P --> API
  O --> API
  M --> API
  API --> DB
  P -. OIDC .-> PP
  O -. OIDC .-> PP
  API -- HMAC REST --> KC
  KC -- outbox webhooks --> API
  API -- partner HMAC --> PH
  API -- partner HMAC --> LB
```

### Key flows

```mermaid
sequenceDiagram
  participant Pt as Patient
  participant X as Kiorly API
  participant K as Kiorly Clinic
  participant Pay as Kiorly Pay (mock PSP)
  Pt->>X: POST /bookings (slot)
  X->>K: signed hold (Idempotency-Key = booking id)
  K-->>X: held
  X->>Pay: deposit intent
  Pay-->>X: captured (signed webhook)
  X->>K: confirm (same key)
  K-->>X: webhook CONFIRMED (outbox)
  X-->>Pt: booking confirmed + reminders T-24h and T-2h
```

<img src="assets/booking-states.svg" alt="Booking intent lifecycle" width="100%">

<details>
<summary><b>Money and ledgers</b></summary>

Integer minor units; three ledgers never commingled. Accounts: `PSP_CLEARING`, `HELD:<clinic>`, `PAYABLE:<clinic>`, `REFUND_PAYABLE`, `PSP_FEES`, `MARKETPLACE_FEES`. Capture goes to HELD; COMPLETED or NO_SHOW moves it to PAYABLE; the weekly payout drains PAYABLE and calls Kiorly. Captured-but-booking-dead triggers an automatic refund. The database enforces single-sided entries and a deferred balanced-transaction trigger. Deposits held for review (home-visit unsafe abort) are never moved automatically.
Detail: [Docs/ARCHITECTURE.md](ARCHITECTURE.md).
</details>

<details>
<summary><b>Feature flags (control plane)</b></summary>

Every capability ships ON and can be switched OFF from the super admin at global, market or org scope (ADR-023). OFF answers `403 FEATURE_DISABLED {key, scope}` and never hides data. Launch-locked flags work only with human-recorded gate evidence (ADR-024). Safety controls are never flags (ADR-025). Products poll the signed snapshot every 30 s with ETag and also get `flag.changed` pushes. Application code never records a gate.
</details>

## Data model overview

```mermaid
erDiagram
  PatientProfile ||--o{ Dependant : has
  PatientProfile ||--o{ BookingIntent : books
  Provider ||--o{ BookingIntent : receives
  BookingIntent ||--o{ BookingEvent : logs
  BookingIntent ||--o| PaymentIntent : pays
  PaymentIntent ||--o{ LedgerTx : posts
  LedgerTx ||--o{ LedgerEntry : balanced
  BookingIntent ||--o| Review : earns
  FlagDefinition ||--o{ FlagValue : scoped
  FlagDefinition ||--o{ FlagGateEvidence : gated
  OutboxEvent }o--|| BookingIntent : emitted_for
```

56 Prisma models in [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma); migrations in `apps/api/prisma/migrations`.

## Screens

Captured from the running apps with synthetic data (light theme, English). Arabic and dark variants are in the workspace UI review.

| Patient web | Patient web | Patient web |
|---|---|---|
| <img src="assets/shots/web-landing.jpg" alt="Landing page" width="260"> | <img src="assets/shots/web-home.jpg" alt="Signed-in home" width="260"> | <img src="assets/shots/web-appointments.jpg" alt="Appointments" width="260"> |

| Expo app | Expo app | Ops console (mockup) |
|---|---|---|
| <img src="assets/shots/mobile-home.jpg" alt="Mobile home" height="260"> | <img src="assets/shots/mobile-appointments.jpg" alt="Mobile appointments" height="260"> | <img src="assets/ops-mockup.svg" alt="Ops feature flags mockup" width="260"> |

## Quick start

Prerequisites: Node 26 LTS (`.nvmrc`) with npm 12+, Postgres on `:5433` (workspace cluster; see the [workspace README](https://github.com/mshall/kiorly-workspace)), a sibling `kiorly-contracts` (or the vendored tarball in `vendor/`).

```bash
nvm use                                       # Node 26 (.nvmrc)
npm install
cp apps/api/.env.example apps/api/.env       # never commit .env; first create the non-superuser role + database from the comment at the end of that file
npm run db:deploy -w apps/api                # prisma migrate deploy (Prisma 7 reads prisma7.config.ts; generates the client into src/prisma/generated)
npm run db:seed   -w apps/api                # flag registry + dev product keys (no providers, no gate evidence)
npm run dev                                  # api :4000 + web :5180 + ops :5181
```

| Service | URL | Command |
|---|---|---|
| Kiorly API | http://localhost:4000/api/v1 | `npm run dev -w apps/api` |
| Patient web | http://localhost:5180 | `npm run dev -w apps/web` |
| Ops console | http://localhost:5181 | `npm run dev -w apps/ops` |
| Expo web | http://localhost:8081 | `npm run mobile:web` |
| Passport (needed to sign in) | http://localhost:4400 | `npm run dev` in `kiorex-account` |

Full local stack (Passport, Kiorly, Kiorly, Pharmacy, Lab) and demo data: see the workspace README (`e2e/scripts/up.sh`, `scripts/seed-all.sh`).

## Tests

```bash
npm run lint && npm run typecheck && npm test          # all workspaces
npm run test:unit -w apps/api                          # unit
npm run test:integration -w apps/api                   # against kiorly_platform_test, migrations auto-applied
npm run test:flag-off -w apps/api                      # every flag-OFF contract (403 FEATURE_DISABLED)
npm run test:contract -w apps/api                      # OpenAPI contract against live responses
npm run openapi:export -w apps/api                     # regenerate OpenAPI + Docs/API.md (commit both)
npm run mobile:test                                    # Expo app
```

Guards worth knowing: `no-tax-authority.unit.spec.ts` (fails on any tax-authority client) and `module-boundaries.unit.spec.ts` (modules import each other only through `*-public.ts`).

## Environment variables

Full list in [`apps/api/.env.example`](../apps/api/.env.example) (values are dev defaults, never reuse in staging or production).

**Database TLS (staging/production RDS).** Use `DATABASE_URL=postgresql://…/kiorly_platform?schema=public&sslmode=verify-full` and point the process at the RDS global CA bundle with `sslrootcert=/path/global-bundle.pem` in the URL, or `DATABASE_SSL_CA` / `PGSSLROOTCERT` in the environment (URL wins). Modes: no `sslmode` = no TLS (local dev); `require` and `verify-full` = encrypted and verified (default trust store when no bundle is set); `verify-ca` = chain verified, host name not; `no-verify` = encrypted only (seed Lambdas). An unreadable or non-PEM bundle fails at start-up instead of falling back. Implemented in `apps/api/src/prisma/client-factory.ts` (`resolveSsl`).

| Variable | Purpose | Default (dev) |
|---|---|---|
| `PORT`, `DATABASE_URL` | API port and Postgres | `4000`, workspace cluster |
| `OIDC_ISSUER`, `OIDC_AUDIENCE` | Passport issuer and expected audience | local Passport, `kiorly-api` |
| `OIDC_PRIVILEGED_ISSUER` | Staff pool where MFA is required; its `kiorex:acr`/`kiorex:amr` claims satisfy step-up | empty |
| `KIORLY_BASE_URL`, `KIORLY_CLIENT_KEY/SECRET`, `KIORLY_WEBHOOK_SECRET` | Kiorly marketplace client and webhook secret | dev values from workspace `INTEGRATION.md` |
| `PSP_MODE` | `sandbox-fake` locally; real PSPs need onboarding | `sandbox-fake` |
| `MESSAGING_MODE`, `STORAGE_MODE`, `AI_PROVIDER` | Provider adapters | `mock` / `fake` |
| `VIDEO_MODE` | `mock` (dev) or `clinic-p2p` (the Clinic owns the call; no video vendor or key) | `mock` |
| `FIELD_ENCRYPTION_KEY` | AES-256-GCM key for national ID at rest | dev only; KMS in production |
| `DEPOSIT_DEFAULT_MINOR`, `PSP_FEE_BPS`, `*_TAKE_RATE_BPS` | Pricing placeholders (NEEDS_HUMAN) | `0` |
| `DATABASE_SSL_CA` (or `PGSSLROOTCERT`) | Path to the RDS CA bundle PEM; used with `sslmode=verify-full` in staging/production | unset (no TLS locally) |
| `JOBS_ENABLED` | Background jobs (sync, outbox, reminders) | `true` (false in tests) |

## Folder map

```text
kiorex-platform/
├── apps/
│   ├── api/       NestJS API, Prisma schema and migrations, OpenAPI  (apps/api/README.md)
│   ├── web/       patient web, Vite :5180                            (apps/web/README.md)
│   ├── ops/       ops console and super admin, Vite :5181            (apps/ops/README.md)
│   └── mobile/    Expo app (Expo Router)                             (apps/mobile/MOBILE_STATUS_AND_TESTING.md)
├── Docs/          INDEX, API, ARCHITECTURE, RUNBOOK, NEEDS_HUMAN ... (Docs/INDEX.md)
├── infra/         OpenTofu stacks and the demo-seed Lambda           (infra/README.md)
├── scripts/       seed-demo.sh, seed-staging.sh, vendor-contracts.sh
├── vendor/        vendored @kiorly/contracts tarball for CI
└── platform/      data-cells.json, waf-rules.json
```

## Deployment overview

```mermaid
flowchart LR
  GH[GitHub Actions<br/>lint, test, gitleaks] --> IMG[Container image]
  IMG --> SVC[Container service<br/>Frankfurt cell]
  SVC --> RDS[(PostgreSQL)]
  SVC --> SM[Secrets Manager]
  CF[CDN + WAF] --> SVC
  TF[OpenTofu stacks<br/>staging and prod] -. provisions .-> SVC
```

Infrastructure is **OpenTofu only** (ADR-028). Nothing has been applied: `tofu fmt` and `validate` run locally; **no deploy to AWS until the founder says so**. See [infra/README.md](../infra/README.md).

## Security notes

- No PHI in logs or analytics; national ID is AES-256-GCM encrypted with a blind index.
- No secrets, `.env` or build output in git; CI runs gitleaks. Product flag secrets and the Kiorly client secret rotate per environment.
- `@aws-sdk/*` is allowed only inside `src/platform/adapters/*`.
- Messaging, PSP, video and AI run on mock adapters; real providers are wired in a dedicated pre-launch pass, staging first.
- **No tax-authority integration** of any kind (ADR-011). VAT is only a configurable line on Kiorly's own fee statements.

## Where to read next

| Read | For |
|---|---|
| [Docs/INDEX.md](INDEX.md) | Index of every document here |
| [Docs/ARCHITECTURE.md](ARCHITECTURE.md) | Modules, boundaries, money, booking consistency |
| [Docs/RUNBOOK.md](RUNBOOK.md) | Run locally, seeds, jobs, outbox replay, reconciliation |
| [Docs/API.md](API.md) | Every route (generated) |
| [Docs/NEEDS_HUMAN.md](NEEDS_HUMAN.md) | Open decisions and STOP flags |
| [docs/VERTICALS.md](https://github.com/mshall/kiorly-provider-services/blob/main/docs/VERTICALS.md) (provider repo) | Pharmacy, Lab, telemedicine design notes |
| [Docs/ARCHITECTURE.md](ARCHITECTURE.md) | Brand tokens, components, RTL |
| [Docs/ARCHITECTURE.md](ARCHITECTURE.md) | How `@kiorly/contracts` reaches this repo |
| [Docs/TEST_DATA.md](TEST_DATA.md) | Synthetic QA data |
| [Docs/kiorly-cursor-build-sequence.md](kiorly-cursor-build-sequence.md) | Build steps and progress |

## Contributing

`main` is the working branch; open a pull request for review (CODEOWNERS applies). Use Conventional Commits with requirement IDs, for example `feat(booking): KXM-BK-03 idempotent confirm`. Run `npm run lint && npm run typecheck && npm test` first. Stop and ask a human for prices, fees, VAT or refund policy that is not specified, legal or clinical wording, marking a launch gate satisfied, production credentials, and breaking a published contract. Never deploy or push infra changes without founder approval.

## Glossary

| Term | Meaning |
|---|---|
| **Hold** | Temporary reservation of a slot at Kiorly before payment and confirm |
| **Outbox** | Table written in the same transaction as a change, dispatched reliably to other systems |
| **Control plane** | Super admin and registry that owns feature flags |
| **Launch gate** | Human-recorded evidence that unlocks a launch-locked flag |
| **Kiorly Pay** | Kiorly's own deposit and payout ledger |
| **Passport** | Kiorly Passport, the OIDC identity service (repo `kiorex-account`) |

<div align="center"><sub>Private repository. Part of <a href="https://github.com/mshall/kiorly-workspace">Kiorly v2</a>.</sub></div>


---

## Status and documentation (1 Dec 2026)

Kiorly platform: marketplace, vault, wallet, diagnostics, Pay, eRx relay, Health Passport, ops console and the Kiorly patient app (`apps/mobile`).

| Area | Status |
|---|---|
| eRx relay, patient notices, consent introspection, metrics | **BUILT**, **OFF** by default (`ERX_PATIENT_NOTICES`, `ERX_CLINIC_NOTICES`, `ERX_CONSENT_INTROSPECT`); `/rx/verify` reports L1 |
| Policies `erx.validity_days`, `erx.min_trust` | **BUILT** (ops_admin and super_admin may set) |
| Channel configuration layer (payments, WhatsApp messages and bot, email, SMS) | **BUILT**; adapters **FIXTURE_TESTED** against local mocks; no live vendor ever called, no credential exists (`_docs/CHANNEL_CONFIGURATION.md`) |
| Diagnostics (lab orders, compare, wallet, imaging referrals) | **BUILT**, new flags launch-locked; payments **SIMULATED** |
| Health Passport and identity | **BUILT**, `HEALTH_PASSPORT_KEYS` required in production |
| Imaging results for patients (proxy `/me/imaging/reports*`, My results, report view, viewer link, share; EN/AR RTL) | **BUILT**, read-through (nothing stored), **MOCK** radiology port only; jest 382 and 27 imaging tests; simulator fixture run 1 Dec; real adapter, Passport token exchange and `RadiologyReportReleased` routing **UNVERIFIED** (`_docs/radiology/RAD_STATUS.md` E-8) |
| Dental care in the patient app (plan, visits, recalls, ask for a visit) | **BUILT**, launch-locked `dental.patient_app`; stub-tested adapter; not run on a simulator |
| Patient app sync with latest backend | audited 30 Nov (`_docs/mobile/MOBILE_STATUS_AND_TESTING.md`), simulator pass 1 Dec (`_docs/mobile/MOBILE_STATUS_AND_TESTING.md`); real-device and store checks **UNVERIFIED** |

Run and test: see the sections above. Provider modes come from `env/channels/<env>.json` plus the secret store; `simulated` is the default everywhere and `live` is refused outside `prod`.

Labels: **BUILT** (code and tests pushed), **FIXTURE_TESTED** (local mocks or fixtures only), **SIMULATED** (built-in simulator), **OFF** (flag or mode keeps it disabled), **UNVERIFIED** (needs a human, vendor, regulator or counsel). This service runs on kx-test only (1 Dec 2026); there is no pilot or production deployment. Diagram atlas (system, eRx, Lab, Radiology, provider config, identity, environments): `kiorex-v2/_docs/handbook/02_Architecture_and_Diagrams.md`. Handoff and remaining work: `kiorex-v2/_docs/LLM_HANDOFF.md` (section 12 and later). Go-live checklist: `kiorex-v2/_docs/LAUNCH_PREPARATION_GUIDE.md`.


## Status update (1 Dec 2026)

- The API container runs as a non-root user (boot-tested locally and on kx-test: migrate on boot, live and ready probes, `node` uid 1000).
- GitHub Actions in `.github/workflows` are pinned to commit SHAs (tag kept in a comment).
- kx-test runs platform image `e81ec4f` (release `20261201T094240Z-e877a26b`, additive migration `dental_link`). Passport stays at `65305c1c`. Not deployed anywhere else.
- Capability engines are shared through `@kiorly/engines` (see `kiorex-v2/kiorly-engines` and ADR-099); the platform repo does not consume the package yet.
- Phase 0 readiness programme: `_docs/phase0` in the workspace (`FINAL_READINESS_REPORT.md`, `FINAL_ENGINE_SCORES.md`, `EXECUTION_CHECKPOINT.md`).

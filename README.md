<div align="center">

<img src="Docs/assets/kiorly-logo.svg" alt="Kiorly" height="72">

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


</div>

> **Synthetic data only.** QA personas, logins and reset steps: [Docs/TEST_DATA.md](Docs/TEST_DATA.md) (DEV ONLY).
> **Demo data for manual testing** (personas, counts, click-path test scripts, role checklists): [DEMO_DATA.md](DEMO_DATA.md) (DEV ONLY).

---

Kiorly platform: marketplace API, patient web and app, ops console and the flag control plane.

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

## Documentation

| Document | What |
|---|---|
| [Docs/INDEX.md](Docs/INDEX.md), [Docs/README.md](Docs/README.md) | Index |
| [Docs/OVERVIEW.md](Docs/OVERVIEW.md) | Full overview that used to be this README |
| [Docs/ARCHITECTURE.md](Docs/ARCHITECTURE.md) | Architecture, contracts distribution, design system, upgrades |
| [Docs/PRODUCT_AREAS.md](Docs/PRODUCT_AREAS.md) | Feature areas |
| [Docs/API.md](Docs/API.md) | Generated API reference |
| [Docs/RUNBOOK.md](Docs/RUNBOOK.md), [Docs/INTEGRATION_GO_LIVE_RUNBOOK.md](Docs/INTEGRATION_GO_LIVE_RUNBOOK.md) | Operations and go-live |
| [Docs/TESTING.md](Docs/TESTING.md), [Docs/TEST_DATA.md](Docs/TEST_DATA.md) | Testing |
| [Docs/NEEDS_HUMAN.md](Docs/NEEDS_HUMAN.md) | Items only a human can close |
| [Workspace handbook](https://github.com/mshall/kiorex-workspace/blob/main/_docs/README.md) | Ecosystem documentation: 12-document handbook with diagrams, five PDFs, Phase 0 verdict |

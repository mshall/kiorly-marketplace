# Kiorly Control Center

**Status:** ENABLED by default for **test, pilot, and production** (founder GO 12 Dec 2026).  
**Shape:** One admin SPA (`apps/ops`) + one admin API (`apps/api`). Three workspaces: **Global**, **Marketplace**, **Business**. Not two Super Admin apps.  
**Kill switch:** `CONTROL_CENTER_ENABLED=false` (emergency only; default is ON).  
**Deploy / AWS pilot:** GitHub Actions **Deploy to kx-test** is the live AWS pilot (`api.test.kiorex.com`, `admin.test.kiorly.com`). `CONTROL_CENTER_ENABLED=true` is in `apps/api/env/kx-test.env.template`, product-stack runtime default, and staging/prod `env_vars`. P12 migrations apply on boot (`PRISMA_MIGRATE_ON_BOOT=true`).

## Roles

| Role | productScope | Notes |
|---|---|---|
| `platform_owner` | global | Break-glass; MFA step-up preferred |
| `super_admin` | global | **Deprecated** alias of platform_owner (compat) |
| `marketplace_super_admin` | marketplace | Marketplace top; denied on Business-tagged routes |
| `business_super_admin` | business | Kiorly for Business top; denied on Marketplace-tagged routes |
| Existing department roles | per matrix | Unchanged allow-lists; scopes added |

## Enforcement

- Source of truth: `apps/api/src/auth/internal-roles.ts` + `control-center-workspaces.ts` + `admin-route-classification.ts`.
- Guard: every `admin/*` and `identity/*` surface must classify as GLOBAL | MARKETPLACE | BUSINESS | SHARED | PUBLIC. **Unclassified admin routes fail closed** (`403 FORBIDDEN_WORKSPACE`). SHARED (e.g. flags/gates) uses flagOwner policy; PUBLIC (e.g. `auth/me`) skips workspace deny.
- Guard: `403 FORBIDDEN_WORKSPACE` when a workspace-bound route is not allowed for the token. **Hard isolation** for `marketplace_super_admin` / `business_super_admin`.
- **Legacy broad roles** (`ops_admin`, `finance`, `support`, `growth_admin`): temporary exception `NX-CC-LEGACY-BROAD-WORKSPACE` (kill with `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=false`). Retire after Passport seat migration.
- Product supers do **not** satisfy `@Roles('super_admin')` when workspace context is undefined.
- Console: workspace switcher filters nav; never treats UI hide as auth.
- ADR-062 mix rule extended: Marketplace family and Business family never share a token without break-glass.
- Enablement payload: `GET admin/internal/me` → `controlCenter` (`enabled`, `environments`, `excludes`).
- Fitness: `node apps/api/scripts/lint-admin-route-classification.mjs` (wired into API `lint`).

## Hosts

Dual hosts remain (`kiorex.admin` / `kiorly.admin` in the workspace registry). Host edition only sets the default workspace. Preferred long-term entry: `admin.kiorly.com`.

## Reused modules

Pay Control Center, Flags/Gates, Integrations, Onboarding, Plans, Commissions, Identity governance — unchanged domain logic, surfaced under the matching workspace.

## Flag console ownership (BUILT / FIXTURE_TESTED)

| Flag product family | Owning console | Who may mutate |
|---|---|---|
| `kiorly-clinic`, `kiorly-nurse`, `kiorly-pharmacy`, `kiorly-lab`, `kiorly-dental`, `kiorly-radiology` | Business | `business_super_admin` / `platform_owner` |
| `kiorex`, `kiorex-account`, `all`, others | Marketplace | `marketplace_super_admin` / `platform_owner` |

- Helpers: `flagOwner` / `flagConsoleOf` / `ownsFlagProduct` in `apps/api/src/auth/internal-roles.ts`.
- Mutations and list filters return `403 FORBIDDEN_CONSOLE_SCOPE` on cross-console access.
- `/admin/flags` and `/admin/gates` are **workspace-untagged** so product supers reach them; ownership is the console filter, not Global workspace.

## Effective permissions + approvals inbox (BUILT)

- `GET /api/v1/admin/internal/me` — `productScopes`, `workspaces`, `flagConsole`, `effectivePermissions`, `controlCenter`.
- `GET /api/v1/admin/internal/control-center/approvals-inbox` — pending counts from existing maker-checker queues (flags, partners, plan prices, outbox dead, join requests, SEO approvals, open support tickets).
- Ops: `/control-center/approvals`, `/control-center/search`, `/control-center/permissions`, favorites, approvals badge.

## P1 / P2 engineering depth (BUILT / FIXTURE_TESTED)

Unblocked slices shipped 12 Dec 2026 (does **not** flip Gate D, live Pay, AI, or launch-locked money):

| Item | Evidence |
|---|---|
| Masked support tickets | Prisma `ControlCenterSupportTicket` (+ `productScope` / `organizationId` / `tenantId`); list/create/patch filter by role-derived product + country scope (`control-center-tickets.ts`); route class SHARED with row ABAC; free-text warnings; ops `/control-center/support` |
| JIT break-glass elevation → governed PAM | Prisma `ControlCenterJitGrant`; request → approve (second platform owner, step-up) → activate (grantee, step-up) → expire / revoke; workforce-verified, scoped (product/country/vertical/org), offboarding revokes. BUILT + FIXTURE_TESTED — see [`CONTROL_CENTER_JIT_PAM.md`](CONTROL_CENTER_JIT_PAM.md) (guard: admin principals only, ACTIVE + scoped, 15 s shared cache) |
| Country ABAC shell | `CONTROL_CENTER_MARKETS` (default `EG`); `X-Kiorex-Market` / `X-Kiorly-Market` → `403 FORBIDDEN_COUNTRY`; `GET …/control-center/markets` |
| Approvals inbox expand | SEO pending + open support tickets added to inbox aggregates |
| CMS hub | Ops `/control-center/content` links existing `/seo` + `/kiorly-plans` (no second CMS) |
| Commercial simulate | `POST …/control-center/commercial-simulate` returns `mode: SIMULATED` only; ops `/control-center/commercial` |

Helpers/tests: `apps/api/src/ops/control-center-p12.ts` + `.unit.spec.ts`; ticket isolation `control-center-tickets.ts` + `.unit.spec.ts`. Migrations: `20270921000000_control_center_p12`, `20270922000000_control_center_ticket_scopes` (additive).

## Founder holders (APPLIED in Passport seed)

See [CONTROL_CENTER_HOLDERS.md](CONTROL_CENTER_HOLDERS.md). MFA required; first login forces authenticator enrolment. Seats are transferable.

## Still separately gated (not flipped by Control Center enablement)

- Live Pay / Gate D / PSP sandboxes
- AI catalogue flags
- Launch-locked money/messaging flags
- `kiorex.insurance_control_center` (launch-locked)

## A–O acceptance harness (BUILT / FIXTURE_TESTED; LOCAL_E2E when stack is up)

Codified founder scenarios A–O: `apps/api/src/ops/control-center-ao.ts` + unit suite; ops Playwright `apps/ops/e2e/control-center-ao.spec.ts`. Workspace doc: `_docs/control-center/ACCEPTANCE_SCENARIOS_AO.md`.

`CONTROL_CENTER_ENABLED=false` now **enforces** kill switch on `admin/internal/control-center/*` (`403 FEATURE_DISABLED`) and hides CC shell nav in ops; `GET …/me` stays up.

## Follow-ups

- Founder UAT walkthrough with live Cognito holders (pilot/prod pool apply still needs AWS).
- Gate D / live Pay (Scenario F money path) — not flipped by Control Center.
- Drive docs refresh when OAuth available.

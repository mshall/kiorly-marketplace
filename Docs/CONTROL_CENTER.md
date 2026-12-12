# Kiorly Control Center

**Status:** Foundation BUILT / FIXTURE_TESTED (unit). Enablement NO-GO until founder migration mapping and kx-test proof.  
**Shape:** One admin SPA (`apps/ops`) + one admin API (`apps/api`). Three workspaces: **Global**, **Marketplace**, **Business**. Not two Super Admin apps.

## Roles

| Role | productScope | Notes |
|---|---|---|
| `platform_owner` | global | Break-glass; MFA step-up preferred |
| `super_admin` | global | **Deprecated** alias of platform_owner (compat) |
| `marketplace_super_admin` | marketplace | Marketplace top; denied on Business-tagged routes |
| `business_super_admin` | business | Kiorly for Business top; denied on Marketplace-tagged routes |
| Existing department roles | per matrix | Unchanged allow-lists; scopes added |

## Enforcement

- Source of truth: `apps/api/src/auth/internal-roles.ts` + `control-center-workspaces.ts`.
- Guard: `403 FORBIDDEN_WORKSPACE` when a tagged route’s workspace is not allowed for the token. **Hard isolation** for `marketplace_super_admin` / `business_super_admin`. **Legacy broad roles** (`ops_admin`, `finance`, `support`, `growth_admin`) may enter every workspace during migration so existing OpsOnly routes keep working; `@Roles` remain authoritative. `platform_owner` / legacy `super_admin` are break-glass.
- Console: workspace switcher filters nav; never treats UI hide as auth.
- ADR-062 mix rule extended: Marketplace family and Business family never share a token without break-glass.

## Hosts

Dual hosts remain (`kiorex.admin` / `kiorly.admin` in the workspace registry). Host edition only sets the default workspace. Preferred long-term entry: `admin.kiorly.com`.

## Reused modules

Pay Control Center, Flags/Gates, Integrations, Onboarding, Plans, Commissions, Identity governance — unchanged domain logic, surfaced under the matching workspace.

## Flag console ownership (BUILT / FIXTURE_TESTED)

Adapted from marketplace PR #122 ideas into the three-workspace model (do **not** wholesale-merge that branch):

| Flag product family | Owning console | Who may mutate |
|---|---|---|
| `kiorly-clinic`, `kiorly-nurse`, `kiorly-pharmacy`, `kiorly-lab`, `kiorly-dental`, `kiorly-radiology` | Business | `business_super_admin` / `platform_owner` |
| `kiorex`, `kiorex-account`, `all`, others | Marketplace | `marketplace_super_admin` / `platform_owner` |

- Helpers: `flagOwner` / `flagConsoleOf` / `ownsFlagProduct` in `apps/api/src/auth/internal-roles.ts`.
- Mutations and list filters return `403 FORBIDDEN_CONSOLE_SCOPE` on cross-console access.
- `/admin/flags` and `/admin/gates` are **workspace-untagged** so product supers reach them; ownership is the console filter, not Global workspace.

## Effective permissions + approvals inbox (BUILT)

- `GET /api/v1/admin/internal/me` — adds `productScopes`, `workspaces`, `flagConsole`, `effectivePermissions`.
- `GET /api/v1/admin/internal/control-center/approvals-inbox` — pending counts from existing maker-checker queues (flags, partners, plan proposals, outbox dead, join requests). Audited; no new ticket SoR.
- Ops: `/control-center/approvals`, `/control-center/search` (masked support lookup), `/control-center/permissions`, sessionStorage favorites in the command palette, approvals badge in the shell.

## Tests

- `apps/api/src/auth/control-center-workspaces.unit.spec.ts`
- `apps/api/src/auth/flag-console.unit.spec.ts`
- Existing `internal-roles.int.spec.ts` / `ops-role-matrix.int.spec.ts` (require private DB)

## Account migration dry-run

`GET /api/v1/admin/internal/control-center/migration-preview` (Control Center supers only; audited). Ops UI: `/control-center/migration`. Lists `internalStaffMember` + `opsStaffContact` rows holding legacy/control roles with a **proposed** mapping (`super_admin` → `platform_owner`). Does **not** write Passport.

## Founder holders (APPLIED in Passport seed — 12 Dec 2026)

See [CONTROL_CENTER_HOLDERS.md](CONTROL_CENTER_HOLDERS.md). Named tops: `shall@kiorly.com` (`platform_owner`), `admin.marketplace@kiorly.com`, `admin.business@kiorly.com`, `admin.ops@kiorly.com`, plus `admin.*` / `admin.business.*` department convention. MFA required; first login forces authenticator enrolment. Seats are transferable (`staff/:id/reassign` + Passport `control-center-seats/reassign`). Local + Cognito demo seed path; staging/pilot Cognito still need human apply for non-demo pools.

Role home: `platform_owner` / `marketplace_super_admin` use the approvals overview; `business_super_admin` uses the Business onboarding overview.

## Executive strip

`/executive` — permission-aware cards that **reuse** outbox / flags / Pay CC summary / growth / partners / join-request aggregates. Failed or forbidden calls show unavailable/forbidden — never invented GMV or PHI.

## Follow-ups (blocked / founder)

- Staging/pilot Cognito grant for real (non-demo) pools — human MFA apply (seed is BUILT).
- Gate D / live Pay / PSP — BLOCKED.
- Full A–O E2E and P1/P2 (ABAC, multi-country) — not claimed READY.
- Drive docs refresh when OAuth available.
- Enablement **NO-GO** until UAT GO.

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

## Tests

- `apps/api/src/auth/control-center-workspaces.unit.spec.ts`
- Existing `internal-roles.int.spec.ts` / `ops-role-matrix.int.spec.ts` (require private DB)

## Account migration dry-run

`GET /api/v1/admin/internal/control-center/migration-preview` (Control Center supers only; audited). Ops UI: `/control-center/migration`. Lists `internalStaffMember` + `opsStaffContact` rows holding legacy/control roles with a **proposed** mapping (`super_admin` → `platform_owner`). Does **not** write Passport. Founder must apply grants in Passport after review.

Role home: `platform_owner` / `marketplace_super_admin` use the approvals overview; `business_super_admin` uses the Business onboarding overview.

## Executive strip

`/executive` — permission-aware cards that **reuse** outbox / flags / Pay CC summary / growth / partners / join-request aggregates. Failed or forbidden calls show unavailable/forbidden — never invented GMV or PHI.

## Follow-ups

- Founder-named holders for marketplace_super_admin / business_super_admin / platform_owner.
- Expand API route tags until inventory is complete.
- Deeper support / unified queues / full A–O E2E.
- Drive docs refresh when OAuth available.

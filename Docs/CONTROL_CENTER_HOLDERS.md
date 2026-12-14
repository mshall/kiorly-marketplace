# Control Center holders (founder 12 Dec 2026)

Canonical Passport apply: **kiorly-account** [`Docs/CONTROL_CENTER_HOLDERS.md`](https://github.com/mshall/kiorly-account/blob/main/Docs/CONTROL_CENTER_HOLDERS.md).

## Named tops

| Email | Role |
|---|---|
| `shall@kiorly.com` | `platform_owner` (+ `super_admin` compat) |
| `admin.marketplace@kiorly.com` | `marketplace_super_admin` |
| `admin.business@kiorly.com` | `business_super_admin` |
| `admin.ops@kiorly.com` | `ops_admin` |

Department convention: `admin.<role>@kiorly.com` (Marketplace) and `admin.business.<role>@kiorly.com` (Business).

## MFA

Mandatory for every seat role. First login: phone OTP succeeds, then **forced TOTP enrolment** (not skippable). Later logins need the authenticator.

## Seats are transferable

`workEmail` is the seat. When a person leaves:

1. Passport `POST /api/ops/control-center-seats/reassign` (platform_owner) — moves roles, clears previous TOTP, ends sessions.
2. Directory `POST /api/v1/admin/internal/staff/:id/reassign` — same `workEmail`, new `displayName` / `passportSub`.

## Migration preview

`GET /api/v1/admin/internal/control-center/migration-preview` remains a **dry-run** (no Passport writes).

**SEC-04:** generalized persistent role migration. Historical `super_admin` → `platform_owner` only for founder-named holders (`shall@kiorly.com` / `namedPlatformOwnerSubs` on apply preflight). Legacy broad seats (`ops_admin` / `finance` / `support` / `growth_admin`) get structured assignment bindings in the preview; last Platform Owner is protected. `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` is not flipped here.

Apply validation helper (`validateMigrationApplyRequest`) mirrors Passport R-17 + **CC-SUP-001 trusted approval** (kiorly-account **#59**): the payload must carry a Passport-issued `approvalId` (`MAPR-<ulid>`), the **full** 64-hex canonical mappings SHA-256 as `mappingsDigest`, and the mappings it covers; duplicate / no-op rows, product-super minting and more than 200 rows are refused. A digest-only `founderApprovalRef` (`FOUNDER-<digest>`) is refused with `TRUSTED_APPROVAL_REQUIRED`: whoever can submit mappings can recompute a digest, so it is **not** an approval. The helper is a pre-flight shape check only — authorisation is Passport's server-side `migration_approvals` record (request → a second `platform_owner` approves the exact digest → apply consumes it once, bound to environment, identity realm, policy version and expiry; founder-listed approver and executor in pilot/prod). Shared digest test vector in both repos. Passport SoR apply is in kiorly-account — do not Cognito-apply from Marketplace; no live R-17 execution.

**Evidence (CC-SUP-001 + SEC-04):** BUILT + FIXTURE_TESTED (`control-center-migration.unit.spec.ts`).

**Evidence:** BUILT seed + seat reassign API. Local Passport seed APPLIED (roles + work emails). P12 migration APPLIED locally (`ControlCenterSupportTicket` / `ControlCenterJitGrant`). Deploy stacks set `CONTROL_CENTER_ENABLED=true` (test/staging/pilot/prod). Live Pay / AI remain separately gated.

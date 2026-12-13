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

Apply validation helper (`validateMigrationApplyRequest`) mirrors Passport R-17: **digest-bound** `founderApprovalRef` (`FOUNDER-<first16hex>` of canonical mappings SHA-256) or matching `mappingsDigest`; `MAPPINGS_TOO_LARGE` at 200. Passport SoR apply is in kiorly-account — do not Cognito-apply from Marketplace.

**Evidence:** BUILT seed + seat reassign API. Local Passport seed APPLIED (roles + work emails). P12 migration APPLIED locally (`ControlCenterSupportTicket` / `ControlCenterJitGrant`). Deploy stacks set `CONTROL_CENTER_ENABLED=true` (test/staging/pilot/prod). Live Pay / AI remain separately gated.

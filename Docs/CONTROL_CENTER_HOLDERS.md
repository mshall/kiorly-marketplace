# Control Center holders (founder 12 Dec 2026)

Canonical Passport apply lives in **kiorly-account** [`Docs/CONTROL_CENTER_HOLDERS.md`](https://github.com/mshall/kiorly-account/blob/main/Docs/CONTROL_CENTER_HOLDERS.md) (`config/seed-users.json` + `config/idp.json`).

## Named tops

| Email | Role |
|---|---|
| `shall@kiorly.com` | `platform_owner` (+ `super_admin` compat) |
| `admin.marketplace@kiorly.com` | `marketplace_super_admin` |
| `admin.business@kiorly.com` | `business_super_admin` |
| `admin.ops@kiorly.com` | `ops_admin` |

Department convention: `admin.<role>@kiorly.com` (Marketplace) and `admin.business.<role>@kiorly.com` (Business / Kiorly-only roles).

## Marketplace migration preview

`GET /api/v1/admin/internal/control-center/migration-preview` remains a **dry-run** over `internalStaffMember` / `opsStaffContact` (no Passport writes). Founder grants are applied in Passport seed / Cognito demo seed, not by this API.

**Evidence:** BUILT in Passport seed (local). Staging Cognito apply requires human `DEMO_SEED_ALLOWED` + non-prod pool. Pilot/prod Cognito: founder MFA apply. Enablement still **NO-GO**.

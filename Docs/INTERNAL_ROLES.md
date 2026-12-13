# Internal back-office roles and dashboards

Founder request, 3 Dec 2026: every internal department has its own least-privilege role and its own dashboard as the landing page of the ops console (`admin.<env>.…` Marketplace host family, `admin.<env>.kiorly.com` for Kiorly for Business).

**Source of truth:** `apps/api/src/auth/internal-roles.ts`. The console table `apps/ops/src/lib/roleAccess.ts` mirrors it, and `apps/api/test/internal-roles.int.spec.ts` fails when either table or this document drifts.

**Brand column (NX-CC-BRAND-KIORX-ALIAS):** matrix `Brand` values `kiorex` / `kiorly` are **host-family wire keys**, not the public patient brand. Operator UI shows Marketplace / Business via `brandProductLabel`. Query aliases `marketplace` / `business` normalize to those wire keys. See Docs/CONTROL_CENTER.md naming section.

## Matrix (generated; do not edit by hand)

<!-- role-matrix:start -->
| Role | Brand | Scope | Department | Deny by default | Step-up | Dashboards | Routes beyond @Roles |
|---|---|---|---|---|---|---|---|
| `platform_owner` | kiorex | global | super | no | yes | operations, marketing, sales, finance, legal, hr, support, access-review | 0 |
| `super_admin` | kiorex | global | super | no | no | operations, marketing, sales, finance, legal, hr, support, access-review | 0 |
| `marketplace_super_admin` | kiorex | marketplace | super | no | no | operations, marketing, sales, finance, legal, hr, support, access-review | 0 |
| `business_super_admin` | kiorly | business | super | no | no | operations, marketing, sales, finance, legal, hr, support, access-review | 0 |
| `ops_admin` | kiorex | marketplace | operations | no | no | operations | 0 |
| `finance` | kiorex | global | finance | no | yes | finance | 0 |
| `support` | kiorex | marketplace | support | no | no | support | 0 |
| `growth_admin` | kiorex | marketplace | growth | no | no | marketing | 0 |
| `marketing` | kiorex | marketplace | marketing | yes | no | marketing | 32 |
| `pricing_publisher` | kiorex | business | marketing | yes | no | marketing | 11 |
| `sales` | kiorex | marketplace | sales | yes | no | sales | 10 |
| `legal` | kiorex | global | legal | yes | yes | legal | 6 |
| `hr` | kiorex | global | hr | yes | yes | hr, access-review | 9 |
| `identity_provider_steward` | kiorex | global | operations | yes | no |  | 36 |
| `identity_org_steward` | kiorex | global | operations | yes | no |  | 36 |
| `identity_workforce_steward` | kiorex | global | operations | yes | no |  | 36 |
| `kiorly_admin` | kiorly | business | operations | yes | no | operations | 3 |
| `kiorly_ops` | kiorly | business | operations | yes | no | operations | 3 |
| `kiorly_marketing` | kiorly | business | marketing | yes | no | marketing | 17 |
| `kiorly_sales` | kiorly | business | sales | yes | no | sales | 8 |
| `kiorly_finance` | kiorly | business | finance | yes | yes | finance | 5 |
| `kiorly_legal` | kiorly | business | legal | yes | yes | legal | 4 |
| `kiorly_hr` | kiorly | business | hr | yes | yes | hr, access-review | 9 |
| `kiorly_support` | kiorly | business | support | yes | no | support | 8 |
<!-- role-matrix:end -->

Regenerate it with `npx tsx -e "import('./src/auth/internal-roles.ts').then(m=>console.log(m.roleMatrixTable()))"` in `apps/api`.

## Control Center scopes

Each role has a productScope of global, marketplace, or business. platform_owner (and legacy super_admin) is break-glass across workspaces. marketplace_super_admin and business_super_admin are product tops. API routes tagged in control-center-workspaces.ts return 403 FORBIDDEN_WORKSPACE on cross-scope access. See Docs/CONTROL_CENTER.md.

## Flag console ownership

<!-- flag-console:begin -->
| Flag product | Owning console | Super who may change it | Workspace |
|---|---|---|---|
| `kiorex` | Marketplace | `marketplace_super_admin` / `platform_owner` | Marketplace |
| `kiorex-account` | Marketplace | `marketplace_super_admin` / `platform_owner` | Marketplace |
| `kiorly-clinic` | Kiorly for Business | `business_super_admin` / `platform_owner` | Business |
| `kiorly-dental` | Kiorly for Business | `business_super_admin` / `platform_owner` | Business |
| `kiorly-lab` | Kiorly for Business | `business_super_admin` / `platform_owner` | Business |
| `kiorly-nurse` | Kiorly for Business | `business_super_admin` / `platform_owner` | Business |
| `kiorly-pharmacy` | Kiorly for Business | `business_super_admin` / `platform_owner` | Business |
| `kiorly-radiology` | Kiorly for Business | `business_super_admin` / `platform_owner` | Business |
<!-- flag-console:end -->

Cross-console mutations return `403 FORBIDDEN_CONSOLE_SCOPE`. Flag/gate admin routes are workspace-untagged; ownership is this console filter.

## Rules

- **Deny by default.** The new department roles (`marketing`, `sales`, `legal`, `hr` and every `kiorly_*` role) reach only the routes in their allow-list. Their allow-list replaces `@Roles` for them, exactly like the Kiorly roles of ADR-062. A new route is closed to them until someone lists it, and the generated test sweeps the whole route table.
- **Brands never mix.** `kiorly_*` roles are the Kiorly family: a token that holds one of them together with any Kiorex role is refused everywhere (`FORBIDDEN_MIXED_ROLES`).
- **Existing roles unchanged.** `super_admin`, `ops_admin`, `finance`, `support` and `growth_admin` keep their `@Roles` behaviour.
- **Dashboards.** `GET /api/v1/admin/internal/dashboards/:key?brand=` returns aggregates only: counts, sums and references. No dashboard returns a patient identifier. Every view is audited (`internal.dashboard_viewed`) and therefore sealed in the audit chain. A source that does not exist yet (a DPA register until it ships) is shown as **not built**, never as zero.
- **Step-up.** HR offboarding, access-review attestation, legal seal verification and Control Center JIT grant/revoke need a fresh Passport MFA step-up: `acr=urn:kiorex:acr:mfa` and `auth_time` no older than 5 minutes. Without it the API answers `401 STEP_UP_REQUIRED`, and the console sends the person back through Passport sign-in with TOTP.
- **HR.** HR keeps the internal staff directory and access reviews of its own brand. HR never grants `super_admin`, and only a super admin grants an HR role. The actual `kx_roles` grant still happens in Passport.
- **Support.** The safe lookup takes a booking, order, payment, join-request or partner reference and answers with a masked status card. It never returns a name, phone or national id, and every lookup is audited. Masked Control Center support tickets (`admin/internal/control-center/support-tickets`) follow the same rule: subject/ref/status only, no PHI. Ticket list/create/patch are filtered by role-derived `productScope` + authorized markets (`control-center-tickets.ts`); out-of-scope ids return 404.
- **SEO settings.** These routes belong to the SEO settings work, agreed with that session on 3 Dec 2026. Write access per surface is `marketing` for `kiorex-marketplace` and `kiorly_marketing` for `kiorly-site`. The routes are live on main since 3 Dec 2026 (kiorex-platform b211345c) and are checked by the drift test like every other entry.

## Demo users (local dev and kx-test, synthetic)

Each department has one synthetic account in `kiorex-account/config/seed-users.json`, named "Demo …" and with a `+2010000090xx` number. Sign-in is the dev OTP plus a TOTP whose secret is generated per machine (git-ignored `.local/totp-secrets.json`). See `kiorex-account/Docs/DEMO_ACCOUNTS.md`. No real person is used, and no credential is committed.

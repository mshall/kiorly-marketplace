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
| `marketing` | kiorex | marketplace | marketing | yes | no | marketing | 49 |
| `pricing_publisher` | kiorex | business | marketing | yes | no | marketing | 16 |
| `sales` | kiorex | marketplace | sales | yes | no | sales | 14 |
| `legal` | kiorex | global | legal | yes | yes | legal | 29 |
| `hr` | kiorex | global | hr | yes | yes | hr, access-review | 13 |
| `identity_provider_steward` | kiorex | global | operations | yes | no |  | 47 |
| `identity_org_steward` | kiorex | global | operations | yes | no |  | 41 |
| `identity_workforce_steward` | kiorex | global | operations | yes | no |  | 41 |
<<<<<<< HEAD
| `kiorly_admin` | kiorly | business | operations | yes | no | operations | 8 |
| `kiorly_ops` | kiorly | business | operations | yes | no | operations | 8 |
| `kiorly_marketing` | kiorly | business | marketing | yes | no | marketing | 34 |
| `kiorly_sales` | kiorly | business | sales | yes | no | sales | 15 |
| `kiorly_finance` | kiorly | business | finance | yes | yes | finance | 10 |
| `kiorly_legal` | kiorly | business | legal | yes | yes | legal | 27 |
=======
| `kiorly_admin` | kiorly | business | operations | yes | no | operations | 7 |
| `kiorly_ops` | kiorly | business | operations | yes | no | operations | 7 |
| `kiorly_marketing` | kiorly | business | marketing | yes | no | marketing | 21 |
| `kiorly_sales` | kiorly | business | sales | yes | no | sales | 16 |
| `kiorly_finance` | kiorly | business | finance | yes | yes | finance | 9 |
| `kiorly_legal` | kiorly | business | legal | yes | yes | legal | 9 |
>>>>>>> e8982159 (fix(ops): align OPS-02 adoption page with shared UI props)
| `kiorly_hr` | kiorly | business | hr | yes | yes | hr, access-review | 13 |
| `kiorly_support` | kiorly | business | support | yes | no | support | 20 |
<!-- role-matrix:end -->

Regenerate it with `npx tsx -e "import('./src/auth/internal-roles.ts').then(m=>console.log(m.roleMatrixTable()))"` in `apps/api`.

## Control Center scopes

Each role has a productScope of global, marketplace, or business. platform_owner (and legacy super_admin) is break-glass across workspaces. marketplace_super_admin and business_super_admin are product tops. API routes tagged in control-center-workspaces.ts return 403 FORBIDDEN_WORKSPACE on cross-scope access. See Docs/CONTROL_CENTER.md.

## Financial permission scopes (BUILT / FIXTURE_TESTED, 13 Dec 2026)

Which money a token may touch, on top of `@Roles` (department) and the workspace tag (console). **Source of truth:** `apps/api/src/auth/finance-scopes.ts`; console mirror `apps/ops/src/lib/financeScopes.ts`; `apps/api/src/auth/finance-scopes.unit.spec.ts` fails when the mirror or this table drifts.

| Scope | Covers (API route prefixes) |
|---|---|
| `MARKETPLACE_FINANCE` | `admin/commissions/marketplace` (rules, accruals, publish), `ops/growth/finance`, `admin/growth/rewards/finance(.csv)`, `admin/growth/corporate/accounts/:id/statement`, `revenue-assurance/*` staff routes |
| `BUSINESS_FINANCE` | `admin/fee-statements` |
| `GLOBAL_FINANCIAL_GOVERNANCE` | the one Pay ledger and rails: `admin/payments/*` (PSP settings, settlement, reconciliation, payouts, disputes, matching, links, control plane / control center), `admin/payouts`, `admin/reconciliation`; platform commission governance `admin/commissions/*` (COM-1 ledger, COM-2 rates, COM-3 policy, invoices) |

Carve-outs (not finance permissions): `admin/payments/fraud/*` (support decides), `revenue-assurance/{partner,agency,clinician,my}/*` (RaPolicyGuard, own records only).

<!-- finance-scopes:begin -->
| Role | MARKETPLACE_FINANCE | BUSINESS_FINANCE | GLOBAL_FINANCIAL_GOVERNANCE |
|---|---|---|---|
| `platform_owner` | write | write | write |
| `super_admin` | write | write | write |
| `ops_admin` | write | write | write |
| `finance` | write | — | write |
| `marketplace_super_admin` | write | — | read |
| `business_super_admin` | — | write | read |
| `kiorly_finance` | — | write | read |
| `kiorly_ops` | — | read | read |
| `kiorly_admin` | — | read | read |
| `marketing` | write | — | read |
| `growth_admin` | write | — | read |
| `sales` | — | — | read |
<!-- finance-scopes:end -->

Regenerate with `npx tsx -e "import('./src/auth/finance-scopes.ts').then(m=>console.log(m.financeScopeTable()))"` in `apps/api`.

- `read` = GET/HEAD, `write` = every method. A role not listed holds no finance scope. Refusal: `403 FORBIDDEN_FINANCE_SCOPE {financeScope, access, path}` from `FinanceScopeGuard` (registered after `JwtAuthGuard`; it only refuses, never grants).
- `finance` is the Marketplace-brand finance department: governance + marketplace money, never Business money. Held next to a Business-family role (JIT elevation of `business_super_admin`) it contributes governance only.
- `ops_admin` keeps every scope only while it keeps cross-workspace access (`LEGACY_BROAD_WORKSPACE_EXCEPTION`); retire both together.
- `GET admin/internal/me` returns `financeScopes` (e.g. `MARKETPLACE_FINANCE:write`); the console hides money pages whose scope the token does not hold. Pay rails desks (`/pay-ops`, `/pay-control`, `/payments-connection`, `/reconciliation`, `/finance`, `/held-deposits`) need governance **write**, so product supers are not offered them.

**Workspace placement of finance surfaces (decision 13 Dec 2026).** Workspace tags put a surface in a console; finance scopes decide who may read or move its money.

| Surface | Workspace tag | Who gets in |
|---|---|---|
| Commission governance reads: `admin/commissions/policy`, `admin/commissions/rates`, `admin/commissions/capabilities` | SHARED | GET for `super_admin`, `finance`, both product supers (`readGovernance`), and the Kiorly seats via their allow-lists; every write stays `super_admin` maker-checker (product supers never stand in for `super_admin` on these routes) and also needs `GLOBAL_FINANCIAL_GOVERNANCE:write` |
| Marketplace commission rules: `admin/commissions/marketplace` | MARKETPLACE | `marketplace_super_admin`, `marketing` and the legacy broad seats; `business_super_admin` is refused by both the workspace and `MARKETPLACE_FINANCE` |
| Business fee statements: `admin/fee-statements` | BUSINESS | Business seats; Marketplace seats refused by both layers |
| Pay rails and the COM-1 ledger: `admin/payments/*` (incl. `matching/queue`), `admin/payouts`, `admin/reconciliation`, other `admin/commissions/*` | GLOBAL | Break-glass, `finance`, `ops_admin` only; product supers get `403` by design |

Unclassified admin routes still fail closed; nothing here widens that.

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
- **Support.** The safe lookup takes a booking, order, payment, join-request or partner reference and answers with a masked status card. It never returns a name, phone or national id, and every lookup is audited. Masked Control Center support tickets (`admin/internal/control-center/support-tickets`) follow the same rule: subject/ref/status only, no PHI. Ticket list/detail/create/patch/counts/search are filtered by assignment tuples — one seat must cover `productScope` + market + organization + tenant together, never a cross-product of separate seats (CC-SUP-002, `control-center-tickets.ts` + `common/assignment-scoped-query.ts`); out-of-scope ids return 404.
- **Admin search.** `GET admin/internal/control-center/admin-search` is SHARED shell (every internal seat via BASE allow / `@Roles`). Categories are role-gated server-side; ticket hits use `ticketScopeWhere`; phone-shaped queries are refused; results are capped and audited (`internal.admin_search`).
- **Support.** The safe lookup takes a booking, order, payment, join-request or partner reference and answers with a masked status card. It never returns a name, phone or national id, and every lookup is audited. Masked Control Center support tickets (`admin/internal/control-center/support-tickets`) follow the same rule: subject/ref/status only, no PHI. Wave 2 patient-account admin (`admin/internal/control-center/patient-accounts/lookup`) extends the same masking rules for account status / contact presence / restrictions / recovery flags and marketplace history refs — still no clinical chart. Business seats denied (needs_product_api).
- **SEO settings.** These routes belong to the SEO settings work, agreed with that session on 3 Dec 2026. Write access per surface is `marketing` for `kiorex-marketplace` and `kiorly_marketing` for `kiorly-site`. The routes are live on main since 3 Dec 2026 (kiorex-platform b211345c) and are checked by the drift test like every other entry.

## Demo users (local dev and kx-test, synthetic)

Each department has one synthetic account in `kiorex-account/config/seed-users.json`, named "Demo …" and with a `+2010000090xx` number. Sign-in is the dev OTP plus a TOTP whose secret is generated per machine (git-ignored `.local/totp-secrets.json`). See `kiorex-account/Docs/DEMO_ACCOUNTS.md`. No real person is used, and no credential is committed.

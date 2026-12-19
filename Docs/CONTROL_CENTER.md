# Kiorly Control Center

**Status:** ENABLED by default for **test, pilot, and production** (founder GO 12 Dec 2026).  
**Shape:** One admin SPA (`apps/ops`) + one admin API (`apps/api`). Three workspaces: **Global**, **Marketplace**, **Business**. Not two Super Admin apps.  
**Emergency switches:** shell + finer capability freezes (all default ON). See [Emergency kill switches](#emergency-kill-switches).  
**Deploy / AWS pilot:** GitHub Actions **Deploy to kx-test** is the live AWS pilot (`api.test.kiorly.com` (canonical API host, the host operators copy into PSP dashboards; until its DNS, certificate and ingress exist the deployment is still served on the temporary legacy alias, same handler, no redirect: see `Docs/recovery/requests/A.md`), `admin.test.kiorly.com`). `CONTROL_CENTER_ENABLED=true` is in `apps/api/env/kx-test.env.template`, product-stack runtime default, and staging/prod `env_vars`. P12 migrations apply on boot (`PRISMA_MIGRATE_ON_BOOT=true`).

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
- **Privileged MFA (KA-10):** `@StepUp()` on ops refunds / held-deposit review / payouts, commission approve/decide paths, and payment kill-switch engage+lift. Stale or missing MFA → `401 STEP_UP_REQUIRED` (server-side; not UI-only). Live PSP refunds remain Gate D blocked independently.
- Console: workspace switcher filters nav; never treats UI hide as auth.
- ADR-062 mix rule extended: Marketplace family and Business family never share a token without break-glass.
- Enablement payload: `GET admin/internal/me` → `controlCenter` (`enabled`, `environments`, `excludes`).
- **Effective access explainability (§35):** `GET admin/internal/me` → `effectivePermissions.explanation` attributes each workspace/dashboard/step-up to the granting role(s), and flags when `NX-CC-LEGACY-BROAD-WORKSPACE` is the only reason for cross-workspace access (no Cartesian product narrative).
- Fitness: `node apps/api/scripts/lint-admin-route-classification.mjs` (wired into API `lint`) — classifies every OpenAPI `admin/*` + `identity/*` path, fails on SPA/API `OPS_PATH_WORKSPACE` drift, and writes machine-readable [`Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json`](CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json). Live Nest controller metadata is covered by `apps/api/test/admin-route-classification.int.spec.ts` (GENERATED from `ModulesContainer`, not a hand list).

### SEC-02 administrative operation inventory — BUILT / FIXTURE_TESTED

Final Directive §20 SEC-02: every administrative OpenAPI operation is enriched into an `operations[]` record with repository, domain, controller/handler, method, route, resource, required permission, applicable scope dimensions, authorization / query / mutation enforcement, sensitive-field policy, MFA / approval / audit requirements, emergency-gate binding, and linked tests.

| Piece | Location | Notes |
|---|---|---|
| Domain map + enrich | `apps/api/src/ops/admin-operation-inventory.ts` | Required CC domains (providers → IdP mgmt); `assertNoSilentInventoryDrop` / `assertDomainCoverage` fail closed |
| Generator | `lint-admin-route-classification.mjs` → `sec02-enrich-inventory.ts` | Regenerates inventory schemaVersion 2 + `operations[]` |
| Scope catalog | `scopeDimensions` in inventory JSON | Mirrors SEC-01 planes; does **not** rebuild ABAC evaluators (SEC-01 PR) |
| Emergency gates | `control-center-emergency-gates.ts` | Mutation enforcement binds gated routes; ungated high-risk stay documented |
| Tests | `admin-operation-inventory.unit.spec.ts` | Domain mapping, enrichment fields, committed JSON coverage |

Unmapped admin prefixes still fail closed via `admin-route-classification` (`403 FORBIDDEN_WORKSPACE`). Residual gaps (subscriptions SoR ownership, entitlement product SoR, branch column coverage) are explicit in `sec02.residualGaps` — never silently dropped. Does **not** enable flags or flip `LEGACY_BROAD`.

### FINAL-015 inventory → enforcement fitness — BUILT / FIXTURE_TESTED

After SEC-02 documents each admin operation’s enforcement claims, FINAL-015 fails closed when those claims drift from live code:

| Check | Location | Behaviour |
|---|---|---|
| Emergency-gate parity | `admin-operation-inventory-enforcement.ts` | Bidirectional: inventory `emergencyGate` ↔ `CONTROL_CENTER_EMERGENCY_GATES` (capability + category) |
| Mutation / gate consistency | same | `mutationEnforcement=emergency_gate` iff a gate binding is present |
| Linked tests | same | Every `tests[]` path exists on disk |
| Tuple evidence | same | `assignment_tuple` / `resource_scope_tuples` claims must cite ≥1 test |
| MFA ↔ `@StepUp` | unit source probe + `test/control-center-inventory-enforcement.int.spec.ts` | Elevation / financialMutations MFA-required mutations must declare `@StepUp`; HTTP proves `401 STEP_UP_REQUIRED` and kill-switch `403 FEATURE_DISABLED` |

Wired into `sec02-enrich-inventory.ts` (API `lint`). Does **not** flip `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE`. Does **not** enable CS / Adoption / Renewal flags.

## Assignment-scoped authorization (P0 §7.1–7.2) — BUILT / FIXTURE_TESTED

Multiple role assignments are evaluated as **atomic** (role + product + country + vertical [+ org/tenant/resource]) tuples. A request is allowed only when **one** assignment covers every dimension present in the context. Independently scoped seats must **not** form a Cartesian product (e.g. Marketplace Ops×EG×Pharmacy + Business Finance×AE×Clinic must not grant Marketplace Finance EG, Business Ops AE, Marketplace Ops AE, Business Finance EG, Pharmacy in AE, or Clinic in EG).

### SEC-01 full-dimensional ABAC — BUILT / FIXTURE_TESTED

Shared query kernel `ScopeDimension` extends beyond `product|country|organization|tenant` to the full catalog in `apps/api/src/common/abac-dimensions.ts` + `assignment-scoped-query.ts`:

| Plane | Dimensions | Behaviour |
|---|---|---|
| Query restrictions | `product`, `country`, `organization`, `tenant`, `vertical`, `legalEntity`, `facility`, `branch`, `resourceType`, `resourceId` | Prisma `where` / row match via OR of complete tuples. A restricted dimension the model cannot carry **fails closed** (`tupleEnforceable`) — never silently dropped (`assertNoSilentRestrictionDrop`). |
| Action authorization | Same query dims + role + effectivity | `evaluateAssignmentAccess` / `evaluateAbacAccess`: one seat must cover the whole operation. **Vertical-restricted seats deny when the client omits vertical** (`VERTICAL_REQUIRED`). |
| Session obligations | `dataClassification`, `sessionAssurance`, `approvalRequired` | Collected from the matched seat; do not authorize alone. Unsatisfied ⇒ `OBLIGATION_UNSATISFIED`. |
| Meta | `effectivity` | `isAssignmentEffective` (status + window) — single definition shared by query + action. |

CONTROL_CENTER feature flags are unchanged by SEC-01. SEC-02 route inventory documents the same dimension catalog in [`CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json`](CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json) notes (no generated mega-inventory rewrite).

| Piece | Location | Notes |
|---|---|---|
| Evaluator | `apps/api/src/auth/scoped-role-assignments.ts` | `evaluateAssignmentAccess`, `marketsForProductVertical`, `rolesInContext` |
| SEC-01 catalog | `apps/api/src/common/abac-dimensions.ts` (+ `assignment-scoped-query.ts`) | Full `ScopeDimension` set; query vs obligation vs meta planes; Cartesian + silent-drop fitness |
| Façade | `auth-public.ts` (+ `ops-public` re-exports) | Guard/services import façades only |
| Claim seam | optional Passport `kx_role_assignments` | Falls back to synthesizing one EG/`*` assignment per flat `kx_roles` entry |
| JIT seam | `assignmentFromJitScope` | Maps #139 PAM scope `{product,market,vertical,orgId}` into an assignment |
| Markets | `allowedMarketsForAssignments` (+ `allowedMarketsForAssignmentsEnv` on ops-public) | Product/vertical-bound; stacks with #157 resource ABAC |
| Guard (R-06 / CC-SUP-003) | `jwt-auth.guard.ts` + `AuthUser.assignments` | One canonical seat list (replaces `AuthUser.roleAssignments`). `classifyRoleAssignmentClaim` → LEGACY_ABSENT / STRUCTURED_VALID / EMPTY / INVALID / EXPIRED / REVOKED. Only LEGACY_ABSENT synthesizes EG seats from flat `kx_roles`; EMPTY / INVALID / EXPIRED / REVOKED strip every internal role and answer `403 FORBIDDEN_ASSIGNMENT_CLAIM` on administrative surfaces (audited `auth.denied.FORBIDDEN_ASSIGNMENT_CLAIM`). Under STRUCTURED_VALID internal roles = seats in force (a flat `kx_roles` entry cannot override a structured denial). Country via `allowedMarketsForAssignmentsEnv` |
| JIT seats (CC-SUP-004) | `assignmentFromJitScope` | Legacy seats synthesized from pre-JIT roles, so a JIT role is represented only by its scoped seat (product / market / vertical / org). Null `scopeMarket` pins to the matched request market, never `*` |
| Call sites (CC-SUP-004) | tickets / resource-scope / ops providers+bookings+timeline+liquidity / leads / partner connections / queue board / executive / audit / search / `FinanceScopeGuard` | Row scope is the CC-SUP-002 tuple model (`resourceScopeTuplesFor` → `providerScopeWhere`, ticket `tuples`): one complete tuple per seat, OR-ed, never cross-multiplied. A claim state never widens a tuple: an attached but empty seat list (fail-closed claim) yields no tuples / markets — flat-role fallback only when no seat list is attached. Market-only lists, pickers and audit search use the same `AuthUser.assignments` (`allowedMarketsForPrincipal`, `resolveResourceMarkets`). `FinanceScopeGuard` counts only roles whose seat is in force for the scope's product and the authorized market |
| FINAL-GAP-03 resource product gate | `resourceScopeTuplesFor` | Seat selection = `roleCanAccess` ∧ `assignmentCoversProduct(seat, RESOURCE_PRODUCT[family])` (shared SEC-01 helper — no second auth kernel). Structured / JIT seats stay product-bound; `source: 'legacy'` seats stay product-unbound. Provider/partner/lead models have no product column, so the row-plane tuple still projects `product: null` **after** the seat filter — never role-only filtering with unconditional `products: () => null` (that bypass is closed). Client market omit never expands beyond the seat allow-list. Empty covering seats ⇒ empty `markets` (liquidity / partner queue fail closed). Call sites: ops providers/bookings/liquidity, admin-search partners/leads, partner onboarding list/get. Residual Wave 3: architecture fitness (`control-center-final-gap03-fitness.unit.spec.ts`) + negative HTTP (`test/control-center-final-gap03.int.spec.ts`) — **BUILT / FIXTURE_TESTED**. No live flags; no `LEGACY_BROAD` flip; no Account #64 cutover. |
| Tests | `assignment-claims.unit.spec.ts`, `scoped-role-assignments.unit.spec.ts`, `abac-dimensions.unit.spec.ts`, `assignment-scoped-query.unit.spec.ts`, `jwt-auth.guard.unit.spec.ts`, `control-center-tickets.unit.spec.ts`, `test/control-center-assignment-claims.int.spec.ts` | Founder §7.2 denial matrix; SEC-01 Cartesian / vertical-omit / silent-drop; CC-SUP-SEC-009..013 + 020 (empty / malformed / invalid dates / revoked denied, JIT scope preserved, legacy cannot override structured denial) |

Passport seat catalog (kiorly-account) defaults **EG only**; do not invent SA/AE seat assignments without founder. Cognito claim emission remains a separate Cognito-apply step.

## Hosts

**One canonical admin origin (founder directive 16 Dec 2026; ADR `D-admin-single-origin` in the workspace repo, superseding the earlier multi-origin addendum).** Test: `https://admin.test.kiorly.com` (registry id `kiorly.admin`); production: `https://admin.kiorly.com` (prepared as IaC only, not applied). Stable entry routes on that one origin: `/global`, `/marketplace`, `/business` (existing `/control-center/*` routes and deep links keep working). `/` opens the signed-in person's own entry: `platform_owner` to `/global`, `marketplace_super_admin` to `/marketplace`, `business_super_admin` to `/business`; any other role to the first workspace it may open.

- The path, the host and the query string select a view only. They never grant authority: the API guard authorizes every call (assignment-preserving RBAC/ABAC, unchanged). A person who may not open a workspace sees the access-denied page (no redirect, no role names, no loop).
- `marketplace.admin.<env>.kiorly.com` and `business.admin.<env>.kiorly.com` are redirect-only aliases (HTTP 302 to the fixed entry route, GET/HEAD only, no session, no cookie, no OAuth callback, no query forwarding, no open redirect). They are edge functions, not apps.
- The previous marketplace admin host (the legacy host family in the workspace registry) is a legacy host kept working through a temporary redirect to the canonical origin, and its Passport callbacks stay registered until the canonical origin is verified (migration mapping in the workspace repo `_docs/control-center/ADMIN_HOST_INVENTORY_2026-12-16.md`).
- Build flag `VITE_ADMIN_SINGLE_ORIGIN=1` (default OFF; set by `scripts/build-kx-test-web.sh` for test only) lifts the host-edition refusal of Business roles on the canonical origin. The mixed-account refusal and every API authorization are unchanged. Rollback: build with `VITE_ADMIN_SINGLE_ORIGIN=0`.
- Admin API responses (`/api/v1/admin/*`) now carry `Cache-Control: private, no-store`. The SPA stores the OIDC token in the browser (no session cookie of its own); Passport owns the only cookies and they stay host-only.
- Not changed: Cognito stays the default identity provider; no Keycloak cutover.

## Naming — brand wire keys (NX-CC-BRAND-KIORX-ALIAS)

Unified product brand is **Kiorly**. Wire `Brand` values `kiorex` / `kiorly` remain host-family keys for staff directory, dashboard `?brand=`, and ops edition (not the patient “Kiorly” product).

| Alias | Wire key | Operator label |
|---|---|---|
| `marketplace` | `kiorex` | Marketplace |
| `business` | `kiorly` | Business |

- Helpers: `normalizeBrandKey` / `brandProductLabel` (`apps/api/src/auth/internal-roles.ts`, mirrored in `apps/ops/src/lib/roleAccess.ts`).
- Dashboard queries accept `?brand=marketplace|business` as well as legacy wire keys.
- **Owner:** Control Center Workstream I. **Removal:** after staff-directory + Passport seeds + ops hosts migrate off the `kiorex` wire key and no client still sends it.
- Authorization continues to use `productScope` / workspace classification — brand keys are presentation + host-family grouping only.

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

## Financial permission isolation (BUILT / FIXTURE_TESTED, workstream D, 13 Dec 2026)

- Three finance scopes: `MARKETPLACE_FINANCE`, `BUSINESS_FINANCE`, `GLOBAL_FINANCIAL_GOVERNANCE` (`apps/api/src/auth/finance-scopes.ts`). Role grants and route prefixes: [INTERNAL_ROLES.md § Financial permission scopes](INTERNAL_ROLES.md#financial-permission-scopes-built--fixture_tested-13-dec-2026).
- `FinanceScopeGuard` (global, after `JwtAuthGuard`) answers `403 FORBIDDEN_FINANCE_SCOPE` when a finance route's scope is missing. It is an extra deny layer: `@Roles`, `FORBIDDEN_WORKSPACE` and step-up stay as they are.
- Closes the legacy-broad leak where `marketplace_super_admin` + a legacy department role (`support`, `growth_admin`, `finance`) passed the workspace check into Business fee statements. JIT can no longer mint legacy `finance` / `ops_admin` / `support` / `growth_admin` (R-01×R-09 residual); product-super JIT stays product-scoped via finance scopes.
- Product supers and product finance read governance (commission policy / rates) but never mutate it; only break-glass, legacy `finance` and `ops_admin` write governance.
- No second ledger: every scope still posts through Pay (`pay-public`) and the commission module. Gate D / live PSP not touched.
- Ops console hides cross-product money pages (`/fees` for Marketplace; `/revenue-assurance`, `/growth/finance`, `/growth/rewards/finance` for Business) and Pay rails desks from anyone without governance write.
- Workspace placement (after #134 made product supers non-Global): commission policy / rates / capabilities reads are SHARED, so both product supers and `kiorly_finance` read them while writes stay `super_admin` maker-checker; `admin/commissions/marketplace` is tagged MARKETPLACE; Pay rails (`admin/payments/*`, incl. `matching/queue`) stay Global-only and product supers get `403` there by design. Table: [INTERNAL_ROLES.md § Financial permission scopes](INTERNAL_ROLES.md#financial-permission-scopes-built--fixture_tested-13-dec-2026).

## Effective permissions + approvals inbox (BUILT / FIXTURE_TESTED)

- `GET /api/v1/admin/internal/me` — `productScopes`, `workspaces`, `flagConsole`, `effectivePermissions`, `controlCenter`.
- `GET /api/v1/admin/internal/control-center/approvals-inbox` — **actionable** inbox (Master Prompt §27): queue counts **plus** pending rows with type, scope, resource, requester, age, deep-link, and **domain decide path bindings**. No second approval SoR. Sources: flag change requests, partner onboarding, plan price proposals, SEO versions, growth campaign approvals, **JIT elevation** (`PENDING_APPROVAL`, break-glass actionable rows); counts-only for outbox dead, join requests, support tickets.
- Ops `/control-center/approvals` lists actionable rows with Approve / Reject / Withdraw that **POST the existing domain APIs** (`admin/flags/requests/…`, `admin/onboarding/partners/…`, `admin/kiorly-plans/proposals/…`, `admin/seo-settings/…/versions/…`, `admin/growth/campaigns/approvals/…/decide`). Self-approval is hidden in UI and refused by domain services (flags, partners, plans, SEO, campaigns).
- Helpers/tests: `apps/api/src/ops/control-center-approvals.ts` + `.unit.spec.ts`.
- Ops: `/control-center/approvals`, `/control-center/search`, `/control-center/permissions`, favorites, approvals badge.
- **Admin search (Wave 3):** `GET admin/internal/control-center/admin-search?q=&category=` — SHARED shell route; categories (`reference` / `partners` / `leads` / `tickets` / `staff`) gated by role before query; ticket rows use `ticketScopeFor`/`ticketScopeWhere` (productScope + markets); capped masked results; phone-shaped queries refused; audited. UI: `/control-center/search`.

## P1 / P2 engineering depth (BUILT / FIXTURE_TESTED)

Unblocked slices shipped 12 Dec 2026 (does **not** flip Gate D, live Pay, AI, or launch-locked money):

| Item | Evidence |
|---|---|
| Masked support tickets | Prisma `ControlCenterSupportTicket` (+ `productScope` / `organizationId` / `tenantId`); list/detail/create/patch/counts/admin-search use **assignment tuples** (CC-SUP-002, `common/assignment-scoped-query.ts` + `control-center-tickets.ts`): one tuple per structured `kx_role_assignments` seat (role-held only) or per legacy flat role, queries are an OR of complete tuples, row checks need ONE tuple covering product + market + org + tenant — no Cartesian expansion across seats, a wildcard on one seat never lifts another; org/tenant-restricted seats never reach unowned tickets. **CC-SUP-005** create: tuple decided before registry lookups (`ORGANIZATION_REQUIRED` / `TENANT_REQUIRED` / `FORBIDDEN_ORGANIZATION` / `FORBIDDEN_TENANT` / `FORBIDDEN_SCOPE_TUPLE`), `organizationId` → MasterOrganization in the ticket market, `tenantId` → Provider.tenantId with a listing in the ticket market, tenant must belong to the org via ACTIVE `IdentityMapping` (ORGANIZATION, localId/sourceOrgRef = tenant or a clinic of the tenant) → `TENANT_ORG_MISMATCH`; assignee checked against the exact tuple using the contact's last signed-in seat snapshot (`OpsStaffContact.roleAssignments`, additive migration) — org/tenant-owned tickets need assignment evidence (platform governance excepted). Providers / bookings / booking timeline / partner + lead search apply the same tuples (market × tenant; org-only seats match none); legacy flat roles unchanged. BUILT + FIXTURE_TESTED (`control-center-support-tuple-isolation.int.spec.ts` CC-SUP-SEC-006..008, 014..018). Route class SHARED; free-text warnings; ops `/control-center/support` |
| JIT break-glass elevation → governed PAM | Prisma `ControlCenterJitGrant`; request → approve (second platform owner, step-up) → activate (grantee, step-up) → expire / revoke; workforce-verified, scoped (product/country/vertical/org), offboarding revokes. BUILT + FIXTURE_TESTED — see [`CONTROL_CENTER_JIT_PAM.md`](CONTROL_CENTER_JIT_PAM.md) (guard: admin principals only, ACTIVE + scoped, 15 s shared cache) |
| Country ABAC shell | `CONTROL_CENTER_MARKETS` (default `EG`); prefer `X-Kiorly-Market` (legacy `X-Kiorex-Market` accepted) → `403 FORBIDDEN_COUNTRY` on conflict/out-of-scope; `GET …/control-center/markets` |
| Approvals inbox expand | SEO pending + open support tickets added to inbox aggregates |
| Approvals inbox actionable (§27) | Pending rows + domain decide bindings; ops Approve/Reject/Withdraw; self-approve blocked |
| CMS hub | Ops `/control-center/content` links existing `/seo` + `/kiorly-plans` + growth landing pages + growth SEO (no second CMS) |
| CMS publishing depth (ENT-02) + Enterprise CMS (CMS-01..11) + R10-08/09 + R10-03 + **R11-02 DAM ABAC** + **R11-03** + **R11-12 DAM CDN delivery** | **API + OPS UI BUILT / FIXTURE_TESTED; flag OFF.** Extends the content hub with Draft→…→Publish→Rollback; workspace-scoped hubs; surface ABAC (CMS-10); **R10-03** assignment-preserving market/locale/content-type/resource ABAC (`control-center-cms-scope.ts`); **R10-08** operational visual page builder; **R10-09** DAM + **R11-02** assignment-preserving DAM product×market ABAC (`control-center-cms-dam-scope.ts`) + **R11-03** ClamAV Test malware adapter (fail-closed; durable `scanStatus`; only CLEAN publicly eligible; mock only when `CMS_DAM_MALWARE_MODE=mock`) + **R11-12** version-aware public origin delivery (`GET /api/v1/public/cms-dam/:id` metadata + `/v/:version` bytes; Cache-Control; alt text; CDN purge via `createCdnPurgePort`, fail-closed when distribution id unset). Publish writes `CmsPublishStaging`. OFF unless `CONTROL_CENTER_CMS_PUBLISH_ENABLED=true`. AT06–AT08 hosted/CDN **UNVERIFIED**; GuardDuty S3 **NEEDS_HUMAN** (`NH-CMS-DAM-GUARDDUTY`). See [CMS publishing (ENT-02)](#cms-publishing-ent-02) |
| Business Commercial Management (COM-01..15) + **R10-04** resource ABAC + **R11-14..17** lifecycle | **API BUILT / FIXTURE_TESTED.** `…/control-center/commercial-management/*` reuses site-plans / plan-price / offers — no competing catalogue. **R10-04** assignment-preserving product/vertical/market ABAC on catalogue/overview/dental/change-history/propose (`control-center-commercial-scope.ts`); the commercial action role must sit on the same assignment that covers the market; invalid `?product=` ⇒ `400 INVALID_PRODUCT`; Radiology+Nursing in historyProducts; default EG does not imply authorization; maker-checker / MFA / audit preserved on plan-price routes. Cognito unchanged. **R11-14..17:** package list/edit/hide/pauseNewSales/resume/retire/archive/restore through Clinic PATCH (`isPublic`) and Pharmacy/Lab content visibility; price validate/simulate/propose/approve/schedule/activate through PlanPrice proposals; offers draft/validate/simulate/approve/pause/expire through OffersService; eligibility uses existing `bestOffer` (no stacking). Create/clone/entitlement writes, Radiology/Nursing plan admin, and product subscription mutations stay **UNAVAILABLE** (fail-closed). Public catalogue now lists dental/radiology/nurse modules; Dental host unset ⇒ UNAVAILABLE / `NO_ACTIVE_PRICE` — never invents Egypt prices. Pause does not interrupt existing subscribers. Checkout quote recalculates from `catalogRevision`; client amounts discarded. Flag **OFF unless** `CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED=true`. Tests: `control-center-commercial-scope.unit.spec.ts`, `test/control-center-r10-cms-com-abac.int.spec.ts`, `control-center-commercial-lifecycle.unit.spec.ts`, `test/control-center-r11-commercial-lifecycle.int.spec.ts`. |
| Platform health hub (R-19) | Ops `/control-center/health` — read-only aggregation of existing outbox + Integrations Center adapter readiness + `GET /health/ready` (no new SoR) |
| Compliance hub (R-19) | Ops `/control-center/compliance` — links only to existing Comms seal, access-review, growth audit, partner onboarding verification, CC audit |
| Commercial simulate | `POST …/control-center/commercial-simulate` returns `mode: SIMULATED` only; ops `/control-center/commercial` |
| Business Commercial Management (COM-01..15) ops UI + R10-15 Dental connectivity | **OPS UI BUILT / FIXTURE_TESTED (#274).** Ops `/control-center/commercial-management`. **R10-04** ABAC: see row above. **R10-15:** Dental signed commercial admin via `ProductPlansClient` → Dental `GET/POST /api/v1/marketplace/v1/plans[+ /prices]` (`KIORLY_PLANS_ADMIN_*` + `KIORLY_PLANS_ADMIN_DENTAL_URL` / `KIORLY_DENTAL_BASE_URL`); COM-15 / executive stay `NO_ACTIVE_PRICE` / UNAVAILABLE until founder publishes (FA-11 Egypt production amounts **BLOCKED_FOUNDER**). Hosted publish on kx-test **UNVERIFIED**. See [Programme feature flags — effective defaults](#programme-feature-flags--effective-defaults-r10-25) |
| Customer Success Center (CC-ENT-CS) | **API + OPS UI BUILT / FIXTURE_TESTED (OPS-01).** `…/control-center/customer-success/*`, ops `/control-center/customer-success` (+ `/orgs/:orgRef`), business workspace, OFF unless `CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED=true` (`403 FEATURE_DISABLED {key, scope:'env'}`). Deterministic indicators with explanations, CS ownership, tasks/escalations, reports + CSV — see [Customer Success Center](#customer-success-center-cc-ent-cs) |
| Customer Success Center (CC-ENT-CS) | **API BUILT / FIXTURE_TESTED; ops UI partial (OPS-02 adoption page).** `…/control-center/customer-success/*`, business workspace, OFF unless `CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED=true` (`403 FEATURE_DISABLED {key, scope:'env'}`). Deterministic indicators, CS ownership, persisted tasks/escalations, authorized reports + CSV — see [Customer Success Center](#customer-success-center-cc-ent-cs). **OPS-02 Product Adoption** adds vertical-specific activation milestones (Clinic/Nursing/Pharmacy/Lab/Radiology/Dental); OFF unless `CONTROL_CENTER_PRODUCT_ADOPTION_ENABLED=true` |
| Provider 360° Management Center (PROV-01..15) + R10-01/02/05/06/16 | **API + OPS UI BUILT / FIXTURE_TESTED (incremental).** `…/control-center/providers/*`, ops `/control-center/providers` (+ `/:orgRef`), Business workspace. OFF unless `CONTROL_CENTER_PROVIDER_360_ENABLED=true`. Reuses CS tuple scope + org facts + Passport `IdentityMapping`; independent status dimensions (acquisition/onboarding/**commercialReadiness**/ **subscription**/activity/marketplace/compliance). **R10-01:** `commercialReadiness` from onboarding facts (`subscriptionReady`/`payReady`); `subscriptionStatus` from signed product billing projections (OrgSubscription×PlanPrice / Subscription×PlanPrice) — READY ≠ ACTIVE_PAID; missing billing ⇒ UNKNOWN (never FREE/NEVER). **R10-16 / R11-08:** identity and status filters, exact counts, and pages run on the assignment-preserving registry projection (`queryPath=ORG_INDEX_PAGE`). Classification columns are refreshed when source facts, activity policy, or billing reachability change; full facts load for the returned page only. Missing classification is stored as UNKNOWN, never as a silent drop. **R11-06:** incomplete billing snapshot ⇒ subscription UNKNOWN (never NEVER_SUBSCRIBED). **R11-10:** 360 activity buckets use effective activity-policy thresholds. **R10-02 (BUILT / FIXTURE_TESTED):** injectable `ActivitySignalPort` + typed DTO (`lastSuccessfulAuthAt` / `lastInteractiveSessionAt` / `lastMeaningfulUsageAt` / `source` / `freshness` / `coverage`); default UNAVAILABLE → `ACTIVITY_UNKNOWN` (never invents timestamps); refresh/health/poll/M2M excluded from meaningful. Live Passport org-auth enablement **BLOCKED_FOUNDER (FA-18)** — Cognito default, cutover OFF. See [ACTIVITY_SIGNAL.md](ACTIVITY_SIGNAL.md). **R10-05:** bulk `ASSIGN_OWNER` reuses CS `packageAssignOwner` (workforce ACTIVE/not offboarded + Business market assignment eligibility; OCC revision; durable idempotency + per-item outcomes; no raw DB bypass). **R10-06 / R11-18:** `EXPORT_SELECTION` uses Secure Export Framework with dedicated `provider_registry` domain (PROV_EXPORT_ROLES, field allow-list, formula-injection-safe CSV, durable artifact + TTL, download reauth at `…/providers/exports/:id/download`); request/persist/reauth no longer reuse `cs`. Scope reduction or offboarding after generation denies download. Never returns full datasets inline. **R11-19:** CS assignee / owner checks (including self-assign) cover workforce status, product, country, vertical, org/tenant, effective seats, JIT and unexpired delegation. Server-side filter/search/saved views/pagination; deterministic OB-36 health score (no AI); permission-gated 360 tabs. **R11-11:** acquisition tab reads the CRM timeline when CRM is enabled and linked. No clinical SoR / no PHI in analytics. Tests: `control-center-provider-360.unit.spec.ts`, `test/control-center-provider-360.int.spec.ts` (PROV-AT + R10 / PROV-AT16..18 + R11-18/19). Residual: Passport signed activity read after FA-18; health-ordered sort on index path. |
| Migration Hub on Provider 360 (R11-20) | **API BUILT.** `GET …/providers/:orgRef/migration` and `POST …/providers/:orgRef/migration/jobs` read and request jobs on the independent Migration Hub (`KX_MIGRATION_HUB_BASE_URL` + `KX_MIGRATION_HUB_SERVICE_TOKEN`). Unconfigured or unreachable hub ⇒ `UNKNOWN`, never `NOT_STARTED`. Jobs are filtered to the organisation. Clinical extracts are dropped. Egypt Test residency cell is `eu-central-1`; other markets accept only isolated `test-lab`. Hub authz is still the fixture bearer; live IdP is external. Hub is not deployed on kx-test. Not hosted-qualified. |
| Provider acquisition CRM write lifecycle (R10-17) + **R11-02 ABAC** + **R11-11** 360 join | **API BUILT / FIXTURE_TESTED.** Growth SoR `…/control-center/provider-acquisition/*` — prospect create, authorized import, source, duplicate investigation (candidates + reason codes, no merge), qualification, ownership, contact prefs/outcomes, demo, proposal, offer, migration assessment, conversion onto **existing** org identity, registration, onboarding, activation, lost, re-engagement. History preserved after conversion. Unregistered ≠ verified provider. **R11-02** assignment-preserving Business × market × vertical ABAC on list/get/write (`provider-acquisition-scope.ts`); pipeline counts stay scoped. **R11-11** Provider 360 acquisition tab reads CRM timeline via `provider-acquisition-public` when CRM is enabled and linked. OFF unless `GROWTH_PROVIDER_ACQUISITION_CRM_ENABLED=true`. See [PROVIDER_ACQUISITION_CRM.md](PROVIDER_ACQUISITION_CRM.md). |
| Configurable activity policies (R10-19) + **R11-02 ABAC** | **API BUILT / FIXTURE_TESTED.** Versioned thresholds (recently active / active / at-risk / inactive / dormant) + vertical meaningful kinds + milestones; defaults `PROPOSED_DEFAULT` not immutable; `ACTIVITY_UNKNOWN` when telemetry unavailable (coordinates with R10-02 ActivitySignalPort — no invent). **R11-02** assignment-preserving Business × market × vertical ABAC (`control-center-activity-policy-scope.ts`); omitted filters never broaden. OFF unless `CONTROL_CENTER_ACTIVITY_POLICY_ENABLED=true`. |
| Automated provider follow-ups (R10-20 / R11-05 / R11-09) + **R11-02 ABAC** | **API BUILT / FIXTURE_TESTED.** Deterministic triggers (registration/trial/usage/renewal/payment/new provider/onboarding/migration/credential/SLA/reactivation where SoR facts exist) with enable/pause/cooldown/dedupe/idempotency/approval/history/audit; internal CS tasks + approved notification drafts only — **no** live external messaging / auto discount / suspend / financial mutation. **R11-05:** execution loads authoritative SoR facts (CS / billing projection / ActivitySignalPort / CRM prospect) and **ignores** client `facts`; `simulate` / `mode=simulation` accepts synthetic facts with `mode:'simulation'` and creates **no** durable tasks; approve revalidates facts + policy revision. **R11-09:** durable scheduler (`control-center-provider-followup.job.ts`) periodically evaluates enabled rules in bounded batches; DB lease + unique idempotency; retry/failure visibility; manual `POST …/run-due` stays inside the caller's assignment and does not advance the system cursor; fire-time revalidation via `loadAuthoritativeFollowupFacts`. Unavailable facts skip (never invented). **R11-02** assignment-preserving Business × market ABAC on evaluate/approve/list (`control-center-provider-followup-scope.ts`). OFF unless `CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED=true` **and** the job also requires `JOBS_ENABLED`. |
| Identity Provider + Migration Management (IDP-05 / IDP-07 / FINAL-GAP-07 / FINAL-GAP-09) | **BUILT / FIXTURE_TESTED.** Global Workspace › Identity & Access › Identity Providers. API `admin/internal/control-center/identity-providers/*` forwards operator bearer + optional S2S attestation to Passport `/api/v1/idp/*` — **no** process-local lifecycle/job SoR. Ops UI (EN/AR, RTL): provider management (active provider/scope, mode, versions, issuer/client refs, capabilities, MFA, readiness, approvals, previous config, recovery) + Migration Center wizard/ops (preview, conflicts, credential limits, MFA re-enroll, approvals, execute/resume/retry/reconcile/rollback, history, evidence export) + Security tab recovery (`GET …/identity-providers/recovery`, permission `identity.provider.recovery`). OFF unless `CONTROL_CENTER_IDENTITY_PROVIDERS_ENABLED=true`. Permissions `identity.provider.*` — **marketplace_super_admin / business_super_admin do not auto-get them**. Mutations `@StepUp` + `CONTROL_CENTER_ADMIN_WRITES_ENABLED`. No immediate switch toggle; Cognito default; cutover OFF; real-user migration **BLOCKED_FOUNDER**; CLOSE-014 admin lockout recovery wired (isolated drills only); no secrets/OTP/keys in responses. See [IDP_CONTROL_CENTER_PASSPORT_CLIENT.md](IDP_CONTROL_CENTER_PASSPORT_CLIENT.md). |
| Enterprise operational depth (WS4 CLOSE-028..036) | **API BUILT / FIXTURE_TESTED.** `admin/internal/control-center/enterprise-ops/*` — governed-action maker-checker (ENT-08), registry lifecycle overview (OPS-04), masked patient admin (OPS-05), support domain queues + unified ops (OPS-06), Trust & Safety cases (OPS-07), marketing guard sweep (ENT-01), compliance register (ENT-05), platform health + incidents (ENT-06), custom roles/delegations (ENT-07), config governance snapshot (ENT-08). Per-domain env switches default OFF (`CONTROL_CENTER_*_ENABLED`). Migration `20270926400000_control_center_enterprise_ops` (additive). Ops SPA wiring **UNVERIFIED** this slice. |
| Workstream E — Ops depth + UI/UX verification | **BUILT / FIXTURE_TESTED (tip main after #272/#273/#274/#275/#276).** Nav audit fixture for CMS hubs + commercial simulate + **Commercial Management** (`/control-center/commercial-management`, #274) + **Provider 360** (`/control-center/providers`, #275 MERGED, wired) + legacy `/providers` role/workspace gates; CMS + commercial pages render empty/loading/error honestly (no fabricated ops metrics / no invented Egypt prices). EN+AR honesty copy. Cognito / R9 IdP **unchanged**. Hosted PASS **not** invented. Tests: `apps/ops/src/__tests__/ops-final-e-nav-ux.test.tsx`, `workspaces.test.ts` CMS path rows. |

Helpers/tests: `apps/api/src/ops/control-center-p12.ts` + `.unit.spec.ts`; ticket isolation `control-center-tickets.ts` + `.unit.spec.ts`. Migrations: `20270921000000_control_center_p12`, `20270922000000_control_center_ticket_scopes` (additive).

**D-72 central root-cause taxonomy + recurring support issue → product defect link (BUILT / FIXTURE_TESTED; no new route).** `apps/api/src/ops/support-root-cause.ts` is the ONE versioned taxonomy, version **`2026-12-19.v1`** (`SUPPORT_ROOT_CAUSE_TAXONOMY_VERSION`): 20 canonical UPPER_SNAKE_CASE codes in 9 categories (`PRODUCT_DEFECT`, `DATA_QUALITY`, `USER_ERROR`, `EXPECTATION_GAP`, `CONFIGURATION`, `INTEGRATION_DEPENDENCY`, `CAPACITY_PERFORMANCE`, `POLICY_OR_ACCESS`, `OTHER`), each with a label and a guidance mapping to the existing OPS-06 `SUPPORT_QUEUES` (all ten queues covered). Pure, deterministic, no clock reads. `validateSupportRootCauseCode` trims + upper-cases, accepts only a canonical code and refuses unknown / empty input (`UNKNOWN` / `MISSING`); there is no free-text or OTHER fallback. **Only `PRODUCT_DEFECT`-category codes are defect-linkable.**

Wired into the existing masked-ticket PATCH (`PATCH admin/internal/control-center/support-tickets/:id`): optional `rootCauseCode`. A valid code is stored on `ControlCenterSupportTicket.rootCauseCode` + `rootCauseTaxonomyVersion` and audited on `internal.support_ticket_updated` (`rootCauseCode`, `rootCauseTaxonomyVersion`, `rootCauseCategory`). An unknown or empty code is refused with `400 ROOT_CAUSE_UNKNOWN` / `400 ROOT_CAUSE_REQUIRED` before any ticket write or audit. The PATCH response adds `rootCause` = `{ taxonomyVersion, code, category, label, defectLinkable, recurrence }`.

**Recurring-issue link (deterministic, fail closed).** Recurrence policy v1 (`SUPPORT_RECURRENCE_POLICY`): **threshold 3** support tickets sharing the same `rootCauseCode` × `rootCauseTaxonomyVersion` × `productScope` × `market`, created inside the trailing inclusive **30-day** window `[now − 30d, now]`. When a classification reaches the threshold and the cause is `PRODUCT_DEFECT`, the service upserts ONE `ControlCenterProductDefect` for that group (title = taxonomy label, `status OPEN`, recurrence count/window/createdBy) and links every qualifying ticket through `ControlCenterSupportDefectLink` (`ticketId` unique, `defectId`, code, version, scope, `recurrenceCount`, `windowStart`, `linkedBy`), idempotently (`skipDuplicates`). A new link set writes audit `internal.support_defect_linked` (resource `control-center`, resourceId = defect id) with the recurrence evidence (`recurrenceCount`, `recurrenceThreshold`, `recurrenceWindowDays`, `windowStart`, `recurrenceTicketIds`, `linkedTicketCount`). Below the threshold no defect/link/audit is created; a recurring non-defect cause (e.g. `THIRD_PARTY_OUTAGE`, `DATA_MISMATCH`) is recorded on the tickets and **never** creates or links a product defect. Later classifications of the same group reuse the defect, refresh its recurrence counters and link only newly qualifying tickets. Tickets from another taxonomy version, product scope, market or outside the window are not counted. No new route, no flag change, no weakening of the existing ticket scope/capability gates (`assertControlCenterCapability('adminWrites')`, `ticketScopeFor`/`assertTicketInScope`, free-text and immutable-scope checks unchanged). Migration `20271222200000_support_root_cause_defect_link` is additive (two nullable ticket columns + two new tables + indexes).

Residual (not D-72-complete): no ops UI yet for choosing a root-cause code or viewing product defects / links (API + tests only); the defect record is a minimal deterministic register (no owner, SLA, engineering-tracker sync or manual severity/edit path); classification is only on PATCH (not on create), and a root cause cannot be cleared or corrected through this slice (re-classify by PATCHing another valid code; existing links are not removed); recurrence uses ticket `createdAt` only and counts at most 500 qualifying tickets per group when linking; the defect upsert + link creation are not wrapped in one DB transaction (each step is idempotent, so a retry after a partial failure converges); taxonomy labels are English only. Tests: `apps/api/src/ops/support-root-cause.unit.spec.ts` (version/taxonomy integrity, valid accepted, unknown/empty refused, defect-linkability, threshold/window) and `apps/api/src/ops/control-center-p12-support-root-cause.unit.spec.ts` (valid classification stored + audit, unknown refused before write, below threshold no link, threshold link + audit, idempotent re-classification, non-defect never links, window/scope/version isolation).

**D-73 support workload, reopen, resolution quality, satisfaction and staffing-capacity evidence (BUILT / FIXTURE_TESTED; no new route).** `apps/api/src/ops/support-workload.ts` is the ONE versioned measurement definition, version **`2026-12-19.v1`** (`SUPPORT_WORKLOAD_DEFINITION_VERSION`). Pure, deterministic, no clock reads (`now` is required). **Reopen** = a ticket change from `RESOLVED` or `CLOSED` to `OPEN` or `IN_PROGRESS` (`isSupportTicketReopen`); `PATCH admin/internal/control-center/support-tickets/:id` now persists a cumulative `ControlCenterSupportTicket.reopenCount` (atomic increment; additive migration `20271222210000_support_ticket_reopen_count`), clears `resolvedAt` as before, and records `{ reopened: true, reopenCount }` on the existing `internal.support_ticket_updated` audit. Normal moves, same-status patches and note/assignee-only patches never increment the counter. Existing capability, scope, free-text and immutable-scope gates are unchanged.

**What is measured (actual ticket rows only).** `measureSupportWorkload(tickets, { now, truncated, satisfactionResponses })` returns: `actualWorkload` — tickets that are **actually** `OPEN` + `IN_PROGRESS` only: total, open, in-progress, assigned/unassigned, HIGH priority, per-queue and per-assignee counts (never a forecast or a staffing-derived number); `reopen` — `reopenedTickets` (stored `reopenCount > 0`), `reopenEvents` (sum of counters), `everResolvedTickets` (resolved/closed now or `reopenCount > 0`), `reopenRate = reopenedTickets / everResolvedTickets`, published only with at least **10** ever-resolved tickets (else `INSUFFICIENT_SAMPLE`, `reopenRate: null`); `resolutionQuality` — first-pass resolution rate = `cleanResolvedTickets` (resolved/closed now with `reopenCount = 0`) / `everResolvedTickets`, same 10-ticket minimum, `verifiedByCustomer: false` (a ticket-state measure, not a customer-verified quality score); `customerSatisfaction` — mean of explicit caller-supplied responses on the **1–5** scale only, at least **10** valid responses required (no source is linked to tickets yet, so the wired board returns `UNAVAILABLE`, `value: null` — never 0 or a guess; invalid responses are excluded and counted); `staffingCapacity`, `seasonality`, `deflection` — always frozen `UNPROVEN` blocks with `evidenceRequired: true` and `claim: null` / `signal: null` / `rate: null` plus the required-evidence list; ticket volume, reopen rate or history length never produce a capacity/seasonality/deflection claim. A row read that hits its cap (the board reads at most **1000** scoped tickets) is reported as `truncated: true` / `complete: false`; workload and rates then carry `PARTIAL_SAMPLE` (counts are lower bounds; rates are not presented as complete).

**Wired (additive, no new route, no flag change).** `GET admin/internal/control-center/enterprise-ops/support/queues` (OPS-06 board, existing `supportOps` flag default OFF) keeps `queues`, `byQueue` and `scope` and adds `workload` computed over the same scoped tickets. The route stays read-only and refuses before any read when `CONTROL_CENTER_SUPPORT_OPS_ENABLED` is off. `ops-public.ts` exports the D-73 helpers.

Residual (not D-73-complete): no ops UI renders the new `workload` block yet (API + tests only); **no customer-satisfaction response is captured or linked to a support ticket**, so CSAT is `UNAVAILABLE` in the wired board until a feedback field/source is designed; reopen tracking is **forward-only** from the migration (existing tickets default `reopenCount = 0`; historical reopens that were never recorded are not backfilled from audit logs); the workload read is bounded at 1000 rows per call (reported as partial when hit) and is a point-in-time snapshot (no time-series/rolling windows); seasonality, deflection and staffing-capacity models are **deliberately unimplemented** and marked `UNPROVEN` — no staffing-capacity claim may be made from this slice; resolution quality is not customer-verified. Tests: `apps/api/src/ops/support-workload.unit.spec.ts` (definitions, reopen detection, actual workload counts, reopen/resolution-quality rates, sample minimums, partial sample, CSAT withholding, frozen unproven capacity blocks, determinism), `apps/api/src/ops/control-center-p12-support-workload.unit.spec.ts` (reopen counted on PATCH, accumulation, non-reopen moves, legacy rows, gates unchanged) and `apps/api/src/enterprise-ops/support-queues-workload.unit.spec.ts` (board wire, scope, flag OFF, truncation, no capacity/CSAT claim).

## CMS publishing (ENT-02) + R10-08 / R10-09

Evidence: **BUILT + FIXTURE_TESTED** (API unit + integration + ops UI). Ops hubs: `/control-center/content` (Global governance), `/control-center/content/marketplace`, `/control-center/content/business`. Not ENABLED (flag OFF). Hosted CDN HTML render (CMS-AT06–AT08) remains **UNVERIFIED** — do not claim PASS.

Extends the existing content hub — **not a second CMS**. Reuses `/seo`, `/kiorly-plans`, `/growth/landing-pages`, `/growth/seo` as the editorial entry points; the workflow API stores constrained documents and publishes them into `CmsPublishStaging` for the SEO/static pipeline. Published staging is readable without a bearer token at `/api/v1/public/cms/...` (`@Public()`, route class PUBLIC). Authoring stays authenticated. A missing live document returns `404 CMS_NOT_FOUND`, never `401`. Hosted CDN render remains **UNVERIFIED** until a deployed Test probe returns that public HTML.

| Piece | Location |
|---|---|
| Pure rules | `apps/api/src/ops/control-center-cms-publish.ts`, `control-center-cms-dam.ts` |
| Resource ABAC (R10-03) | `control-center-cms-scope.ts` — assignment-preserving product × market × type × locale × resource; omitted client filters never broaden; one seat covers the whole op, including the CMS surface role. A marketing seat in SA plus a support seat in EG cannot edit marketplace EG content. |
| Service / controller | `control-center-cms-publish.*`, `control-center-cms-dam.*` |
| Models | `CmsContentDocument`, `CmsContentVersion`, `CmsPublishStaging`, `CmsDamAsset`, `CmsDamAssetVersion` (migrations `20270925000000_cms_publish_workflow`, `20271215030000_cms_dam_assets`, `20271215120000_cms_dam_malware_scan`) |
| Flag | `CONTROL_CENTER_CMS_PUBLISH_ENABLED` (default OFF; `403 FEATURE_DISABLED`) |
| Ops | workspace hubs + ops-summary + **visual page builder** + **DAM panel** (EN+AR) |
| Route class | **SHARED** shell (`admin/internal/control-center/cms`); surface ABAC + R10-03 market ABAC in service |

**Workflow states:** `DRAFT` → `VALIDATED` → `PREVIEWED` → `IN_REVIEW` → `APPROVED` → `SCHEDULED` → `PUBLISHED` → `VERIFIED` (+ `REJECTED` / `WITHDRAWN` / `SUPERSEDED`). Maker-checker on approve/reject/publish/verify/rollback. Rollback / `restore` creates a **new** draft version from an older payload (history preserved).

**Surfaces / workspaces (CMS-01..03, CMS-10):** `marketplace` → Marketplace Content Management; `business` → Business Content Management; `shared` → Global Content Governance (legal / break-glass write — product supers are **not** unrestricted). Marketplace editors cannot mutate Business content and vice versa (`403 FORBIDDEN_SURFACE`).

**R10-08 page builder:** constrained blocks `hero|heading|richText|cta|button|link|image|faqList|testimonials|pricing|seo`; ops `add|remove|reorder|duplicate|update` via `POST …/documents/:id/blocks`; bilingual props; no arbitrary JS/unsafe HTML. Staging payloads include `blocks`; public consumer renders them (`cms-public-consumer.ts`). Cognito default unchanged.

**R10-09 DAM + R11-02 ABAC + R11-03 malware + R11-12 public delivery:** **R11-02** assignment-preserving product × market ABAC on catalogue/list/get/upload/download/mutations (`control-center-cms-dam-scope.ts`); omitted client filters never broaden. upload (strict base64 + magic-byte signature + MIME allow-list + 5 MiB + archive refusal + PDF active-content refusal), browse/search/folders/tags/ownership/product+country, alt text, versioning, archive, safe-delete (blocked when referenced by CMS blocks/staging). ObjectStore under `control-center/cms-dam/`. Shared `MalwareScanner` port; **ClamAV Test adapter** (`CMS_DAM_MALWARE_MODE=clamav`, fail-closed when unavailable); `MockMalwareScanner` only when `CMS_DAM_MALWARE_MODE=mock` (isolated tests). Durable `scanStatus` (`UPLOADED`→`SCANNING`→`CLEAN`|`INFECTED`|`SCAN_FAILED`); only **CLEAN ACTIVE** marketing assets mint a version-aware public URL (`/api/v1/public/cms-dam/:id/v/:version`) and origin bytes with `Cache-Control: public, max-age=31536000, immutable`. Public metadata exposes stored alt text. Quarantine / non-CLEAN / archived / clinical never receive a public URL; public GET refuses non-CLEAN. Replacement quarantines immediately and purges prior version paths. CDN invalidation uses `createCdnPurgePort`; real mode without `SITE_CDN_DISTRIBUTION_ID` is `NOT_CONFIGURED` (fail closed, residual audited). GuardDuty Malware Protection for S3 = **NEEDS_HUMAN** (`NH-CMS-DAM-GUARDDUTY`). Hosted CDN PASS remains **UNVERIFIED**. Evidence: **BUILT / FIXTURE_TESTED** (never DEPLOYED_TEST).

**Content types:** `MARKETPLACE_PAGE`, `BUSINESS_PAGE`, `VERTICAL_PAGE`, `COUNTRY_PAGE`, `BANNER`, `FAQ`, `HELP`, `ANNOUNCEMENT`, `LEGAL`, `SEO` — constrained template fields only; HTML allow-list strips scripts, event handlers, tracking hosts, and non-allowlisted tags.

**Routes** (`admin/internal/control-center/cms`): `GET catalogue`, `GET ops-summary`, `POST media/validate`, `POST blocks/validate`, `GET|POST documents`, `PATCH documents/:id`, `POST …/blocks|restore|validate|preview|submit|approve|reject|schedule|publish|verify|withdraw|rollback`, `GET …/history|compare`, `GET staging`, plus `cms/dam/*` (catalogue, assets CRUD/version/archive/content). Admin GET asset returns `publicUrl` when CLEAN ACTIVE. Public marketing bytes: `GET /api/v1/public/cms-dam/:id` (metadata + alt), `GET …/:id/file`, `GET …/:id/v/:version` (CLEAN ACTIVE only; route class **PUBLIC**).

**Acceptance:** CMS-AT01/02/03/04/10 + R10-08/09 unit + integration fixtures. **R10-03** negative fixtures: Egypt editor denied SA get/edit/list/ops-summary (`control-center-cms-scope.unit.spec.ts`, `test/control-center-r10-cms-com-abac.int.spec.ts`). CMS-AT06–AT08 (hosted/CDN) remain open — do not claim PASS.

Follow-ups: GuardDuty S3 (`NH-CMS-DAM-GUARDDUTY`); hosted CDN invalidation + CMS-AT06–AT08 remain **UNVERIFIED** until a Test-host distribution id is attached; founder enablement of the flag; residual — CMS export CSV path if added later must reuse `cmsDocumentScopeWhere` (not invented in this slice).

## Customer Success Center (CC-ENT-CS)

Evidence: **BUILT + FIXTURE_TESTED** (API + ops UI, OPS-01). Not DEPLOYED / ENABLED (flag default OFF).
Evidence: **BUILT + FIXTURE_TESTED** (API). Ops SPA: **partial** (OPS-02 Product Adoption page). Not DEPLOYED / ENABLED (flags OFF).

Kiorly for Business portfolio work surface. It reads the existing systems of record and stores only what Customer Success owns: `CustomerSuccessAccount` (CS owner, CS-recorded renewal / trial-end dates, revision) and `CustomerSuccessTask` (tasks and escalations, status, priority, tier 1–3, reason code, optional Business support ticket link, assignee, due date, revision). Migration `20270924000000_customer_success_center` is additive (two new tables, no existing table touched). No AI, no new DB cluster, no billing SoR: subscription billing stays in each product (`needs_domain_api`).

**Ops UI (OPS-01).** Authenticated Business-workspace pages: `/control-center/customer-success` (portfolio, health rules catalogue, renewals/at-risk, tasks/escalations, reports/CSV) and `/control-center/customer-success/orgs/:orgRef` (org profile, ownership, milestones, subscription summary, support load, tasks). EN + AR. Persists via the CS APIs only. Feature-disabled state is labelled in-page when the env flag is off.

**Switches.** `CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED` — default **OFF**; only `true` / `1` / `on` enables. Also inherits the Control Center shell kill switch; writes honour `CONTROL_CENTER_ADMIN_WRITES_ENABLED`.

**Organisation universe.** An orgRef with a non-terminal `ProviderApplication` (not REJECTED / WITHDRAWN / EXPIRED), a non-REJECTED `PartnerConnection`, or a CS account row. Market = connection market → application country → account market. **FINAL-012 / SEC-03:** scope is assignment **tuples** (`csScopeFor` + `common/assignment-scoped-query`) — one structured `kx_role_assignments` seat (or legacy flat role) must cover business product + market + canonical organization (`IdentityMapping`) + tenant (`orgRef`) together. Never `ownershipIdsFromAssignments` / independent ∪markets ∩ ∪orgs ∩ ∪tenants (Cartesian). Out of scope ⇒ `404` (audited `customer_success.access_denied`). Flag `CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED` stays **OFF** until gates are satisfied.
**Organisation universe.** An orgRef with a non-terminal `ProviderApplication` (not REJECTED / WITHDRAWN / EXPIRED), a non-REJECTED `PartnerConnection`, or a CS account row. Market = connection market → application country → account market. Scope = caller's authorized markets via assignment-preserving `allowedMarketsForAssignmentsEnv(assignments, { product: 'business' })` (**SEC-03; never `allowedMarketsForRoles`**) AND, when Passport sends `kx_role_assignments`, their tenants (orgRef) / organizations (canonical org via `IdentityMapping`). Out of scope ⇒ `404` (audited `customer_success.access_denied`).

**Indicators** (thresholds are `PROPOSED_DEFAULT`, `CS_THRESHOLDS` in `control-center-customer-success.ts`; see NEEDS_HUMAN). The full indicator catalogue is `INDICATOR_CATALOGUE` (source + formula + thresholds per indicator), including `operational_reliability` (failed/dead inbound integration events vs processed events; UNKNOWN without inbound events).

**D-71 canonical customer health (single versioned definition).** `apps/api/src/ops/customer-health.ts` is the one definition, version **`2026-12-19.v1`** (`CUSTOMER_HEALTH_DEFINITION_VERSION`), used by the Customer Success Center (`orgRow`, org detail) and the Provider 360 registry (`provHealthScore`). Pure, deterministic, no AI, no clock reads. Six weighted dimensions over the existing indicators: `adoption` 20 (`onboarding_progress`, `activation_milestones`, `setup_signals`, `listing_status`), `successful_usage` 20 (`adoption_bookings`), `retention` 15 (`renewal_window`, `trial_window`), `billing_health` 15 (`subscription_readiness`), `support_burden` 15 (`support_load`, `escalations`), `operational_reliability` 15 (`operational_reliability`). A dimension takes the worst known indicator status; UNKNOWN / NOT_APPLICABLE never count. Known dimensions score GREEN 100 / AMBER 60 / RED 0 and `aggregateScore = round(Σ(weight × points) / Σ(known weights))` (missing dimensions excluded and known weights renormalised; no known dimension → UNKNOWN). Status: GREEN ≥ 90, AMBER ≥ 60, RED < 60.

**Severe override (binding).** Any active HIGH/CRITICAL Trust & Safety case linked to the organisation (`tenantId` = orgRef or canonical `organizationId`; `OPEN`/`INVESTIGATING`/`ACTION_PROPOSED`) is a severe `SAFETY` event. Any active `SEV1`/`SEV2` platform incident (`DECLARED`/`INVESTIGATING`/`IDENTIFIED`/`MITIGATED`, `productScope` `global` or `business`) whose `markets` include the organisation market is a severe `RELIABILITY` event (SEV1 → CRITICAL, SEV2 → HIGH). Either forces overall health **RED regardless of the weighted aggregate**; a severe `RELIABILITY` event also forces the `operational_reliability` dimension RED. `aggregateStatus` / `aggregateScore` are retained for explainability (`healthOverridden`, `healthOverride` on rows; `healthBreakdown` + `healthDefinition` on org detail; `healthDefinition` + versioned `healthRule` on overview). `overallHealth()` is a compatibility wrapper over the canonical definition. Changing a weight, threshold, mapping or override rule requires a new `CUSTOMER_HEALTH_DEFINITION_VERSION`. Success rate / usage uses `integrationEventsInWindow` = PROCESSED only (failed/dead events are no longer counted as successful usage). Severity overrides fail closed: only active source rows are passed.

| Indicator | Source | Formula | Thresholds |
|---|---|---|---|
| `onboarding_progress` | `ProviderApplication.record` | verified mandatory tasks ÷ mandatory tasks | GREEN ACTIVATED; RED terminal or silent > 7 d; AMBER otherwise |
| `activation_milestones` | OPS-02 vertical milestones when product known; else application + marketplace set | reached ÷ applicable milestones | GREEN all; RED not activated > 30 d after start; AMBER otherwise |
| `setup_signals` | `ProviderSuccessSignal` open (OB-36) | 100 − Σ weights (`healthScore`) | GREEN 100; AMBER 60–99; RED < 60; UNKNOWN before first evaluation |
| `listing_status` | `PartnerConnection.status`, `Provider.status` | connection status / LIVE listings | GREEN LIVE; AMBER onboarding; RED PAUSED |
| `adoption_bookings` | OPS-02 vertical workflow utilization (BookingIntent / VerticalBooking / inbound events — no payloads) | successful workflows in last 30 d | GREEN ≥ 1; RED 0 and LIVE > 30 d; AMBER 0 newly live |
| `subscription_readiness` | `record.facts.subscriptionReady` | fact | GREEN true; RED false after activation; AMBER during onboarding |
| `support_load` | `ControlCenterSupportTicket` business OPEN/IN_PROGRESS | open count, HIGH count | GREEN 0; AMBER 1–2; RED ≥ 3 or any HIGH |
| `escalations` | `CustomerSuccessTask` | open escalations, overdue tasks | GREEN none; AMBER open LOW/NORMAL; RED HIGH/URGENT or overdue |
| `renewal_window` | `CustomerSuccessAccount.renewalDueAt` (CS-recorded) | days to date | GREEN > 90; AMBER 31–90; RED ≤ 30 / past |
| `trial_window` | `CustomerSuccessAccount.trialEndsAt` (CS-recorded) | days to date | GREEN > 14; AMBER 8–14; RED ≤ 7 / past |

### OPS-02 Product Adoption Analytics (Final Directive §30)

Evidence: **BUILT + FIXTURE_TESTED** (pure unit). Not ENABLED (both flags OFF by default). Privacy: **operational metadata / event envelopes only** — no clinical record copies.

| Switch | Default | Behaviour |
|---|---|---|
| `CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED` | OFF | Gates all CS routes including adoption |
| `CONTROL_CENTER_PRODUCT_ADOPTION_ENABLED` | OFF | Gates `GET …/adoption`, `reports/adoption`, and `productAdoption` enrichment on org detail |

**Vertical-specific first successful workflows** (do not use one generic definition):

| Vertical | First successful workflow | Utilization signal |
|---|---|---|
| CLINIC | `FIRST_MARKETPLACE_BOOKING` (`BookingIntent` CONFIRMED/CHECKED_IN/COMPLETED) | marketplace bookings in window |
| NURSE | `FIRST_HOME_VISIT_BOOKING` (`VerticalBooking` CONFIRMED) | vertical bookings in window |
| DENTAL | `FIRST_DENTAL_BOOKING` (`VerticalBooking` CONFIRMED) | vertical bookings in window |
| RADIOLOGY | `FIRST_IMAGING_BOOKING` (`VerticalBooking` CONFIRMED) | vertical bookings in window |
| PHARMACY | `INTEGRATION_GO_LIVE` (LIVE + signed catalogue handshake PASSED) | inbound integration event counts (orgId + eventType only) |
| LAB | `INTEGRATION_GO_LIVE` (LIVE + signed /tests handshake PASSED) | inbound integration event counts (orgId + eventType only) |

Also projected per org: active org, active workforce (readiness counts), branch/facility counts, seat utilization, entitlement readiness, onboarding completion %, feature activation step %, integration registration/handshake. Catalogue + rules are bilingual (EN/AR labels on milestones).

**D-65 canonical active usage (single versioned definition).** `apps/api/src/ops/active-usage.ts`, version **`2026-12-19.v1`** (`ACTIVE_USAGE_DEFINITION_VERSION`). Pure, deterministic, no clock reads. Active usage is a **completed** business transaction of the organisation's own vertical — never a booking, hold, confirmed appointment, paid-only order, processed inbound message or sign-in:

| Vertical | Completion event | Completion status | Active usage means |
|---|---|---|---|
| `CLINIC` | `CLINICAL_ENCOUNTER_COMPLETED` | `COMPLETED` | completed clinical encounter |
| `DENTAL` | `DENTAL_TREATMENT_OR_PROCEDURE_COMPLETED` | `COMPLETED` | completed treatment or procedure |
| `PHARMACY` | `PHARMACY_SALE_COMPLETED` | `DISPENSED` | completed sale |
| `LAB` | `LAB_SERVICE_COMPLETED` | `RESULT_RELEASED` | completed laboratory service |
| `RADIOLOGY` | `RADIOLOGY_EXAMINATION_COMPLETED` | `REPORT_RELEASED` | completed examination |
| `NURSE` | `NURSING_CARE_VISIT_COMPLETED` | `COMPLETED` | completed care visit |

Windows are the trailing **7 / 30 / 90 days** `[now − days, now]` (both ends inclusive; future events excluded). An organisation is active in a window only with at least one countable completion event inside it. Exclusions (fail closed): **synthetic** data (row flag or organisation flag: registry heuristic `createdBy`/`legalName`/`registrationAuthority` + `synth-`/`synthetic:`/`fixture-` orgRef convention), **cancelled** transactions (flag or cancelled/voided/reversed/refunded/rejected/expired/no-show status), **automated/system** events (flag or R10-02 non-meaningful infrastructure kinds such as `TOKEN_REFRESH`, `HEALTH`, `POLL`, `M2M`), **mere authentication** (`LOGIN`, `SESSION_*`, token kinds or auth-only flag), wrong vertical, out-of-window/invalid timestamps, and non-completion event/status proxies. Source adapters emit the canonical completion event; the existing signed partner adoption workflow kinds are accepted as documented aliases. Deterministic helpers: `activeUsageExclusionOf`, `evaluateActiveUsage`, `buildActiveUsageSnapshot`, `evaluateCompletionAggregate`.

Wired into OPS-02 product adoption (`control-center-product-adoption.ts`): the projection carries `activeUsage` (versioned, canonical; only the completion-kind partner aggregate is admissible, for its own vertical and the requested window) and the report summary carries `activeUsageDefinitionVersion`, `activeUsageOrgs` and `byVertical[v].activeUsageOrgs`. For `STANDALONE_WORKFLOWS`, `featureUtilization.inWindow` / `standaloneAdoption.inWindow` are the canonical count and `definitionVersion` is set with `basis: 'COMPLETION'`; the partner-reported window is carried as `facts.standaloneWindowDays` so a 90-day count is never shown as a 30-day count (missing/mismatched window → 0). The older counters (`MARKETPLACE_BOOKINGS`, `VERTICAL_BOOKINGS`, `INTEGRATION_EVENTS`) remain visible as operational proxies, explicitly labelled `basis: 'LEGACY_OPERATIONAL_PROXY'` and `definitionVersion: null`; they never contribute to `activeUsage`/`activeUsageOrgs`.

Residual (not D-65-complete): the Customer Success `adoption_bookings` indicator / `workflowUtilizationOf` still reads those legacy proxies (confirmed bookings, processed inbound events) and is **not** canonical active usage; DB-level completion adapters for the seven source statuses above and the synthetic-organisation flag on every read path are not built; OPS-02 `activeOrg` still means LIVE/ACTIVATED, not usage. Tests: `apps/api/src/ops/active-usage.unit.spec.ts` (version, six-vertical mapping, aliases, window boundaries, exclusions, dedupe, order independence, snapshot, partner aggregate guard) and the D-65 cases in `control-center-product-adoption.unit.spec.ts`.

Ops page: `/control-center/customer-success/adoption` (Business workspace). Pure module: `control-center-product-adoption.ts`.

**Routes** (`admin/internal/control-center/customer-success`): `GET overview`, `GET orgs/:orgRef`, `GET adoption`, `PUT orgs/:orgRef/account`, `GET|POST tasks`, `PATCH tasks/:id`, `GET reports/:kind` (portfolio, renewals, escalations, onboarding, adoption), `GET reports/:kind/export.csv`. Every view, write and report is audited (`customer_success.*`). Task titles pass the support-ticket PHI heuristic (`FREE_TEXT_SENSITIVE`). Assignees / owners must be the caller or ACTIVE staff with a CS task role in the org's market. Escalation default due date from priority SLA (URGENT 4 h, HIGH 24 h, NORMAL 72 h, LOW 168 h — PROPOSED_DEFAULT).

| Seat | Read | Tasks | Owner / dates | Reports | CSV |
|---|---|---|---|---|---|
| `platform_owner`, `super_admin`, `business_super_admin`, `kiorly_admin` | yes | yes | yes | yes | yes |
| `kiorly_ops` | yes | yes | no | yes | no |
| `kiorly_support` | yes | yes | no | no | no |
| `kiorly_sales` | yes | no | no | no | no |
| `marketplace_super_admin`, `support`, `ops_admin`, `finance`, other Marketplace seats | no (`FORBIDDEN_ROLE` / `FORBIDDEN_WORKSPACE`) | | | | |

Tests: `apps/api/src/ops/control-center-customer-success.unit.spec.ts`, `customer-health.unit.spec.ts` (D-71: version, six weights, healthy aggregate, severe SAFETY/RELIABILITY override, missing data, determinism), `control-center-customer-success-sec03.unit.spec.ts`, `control-center-customer-success-final012.unit.spec.ts` (tuple / no Cartesian), `apps/api/test/control-center-customer-success.int.spec.ts` (OFF default, authorized vs denied, scope, lifecycle, kill switch, account, R-10, reports/CSV), `control-center-customer-success-tuple-isolation.int.spec.ts` (FINAL-012 HTTP + persistence OrgA+TenantA vs OrgB+TenantB denial), `apps/ops/src/__tests__/customer-success.test.tsx` (OPS-01 UI: disabled state, portfolio/health, org profile, task create).

Follow-ups: real subscription / renewal dates from product billing APIs; founder sign-off on thresholds and SLA hours; optional scheduled digest via outbox; richer support-history drill-down beyond open/high counts.

## OPS-03 Renewal & Retention (Final Directive §31) — BUILT / FIXTURE_TESTED

Integrates subscription lifecycle into Business CS without inventing billing dates. Reuses FIN-01 billing read contracts. Flag `CONTROL_CENTER_RENEWAL_RETENTION_ENABLED` default **OFF**.

| Piece | Location |
|---|---|
| Contracts | `apps/api/src/ops/renewal-retention-contracts.ts` |
| API | `…/customer-success/renewals/*` (overview, org snapshot, notes, follow-ups, reports/CSV) |
| Ops UI | `/control-center/renewals` (EN + AR; workspace `business`) |
| Docs | [RENEWAL_RETENTION.md](RENEWAL_RETENTION.md) |

**Authorities:** CS-recorded renewal/trial dates + lifecycle notes (`CS_RECORDED`); product `renewalAt`, grace, payment failures, cancel/churn/downgrade events, trial conversion, product-approved retention offers → **UNAVAILABLE** (`null` + `reasonCode`). Executive drilldown hook → `/control-center/renewals`. Assignment markets via `allowedMarketsForAssignmentsEnv` (SEC-03).
Tests: `apps/api/src/ops/control-center-customer-success.unit.spec.ts`, `control-center-product-adoption.unit.spec.ts` (OPS-02), `control-center-customer-success-sec03.unit.spec.ts`, `apps/api/test/control-center-customer-success.int.spec.ts` (OFF default, authorized vs denied, scope, lifecycle, kill switch, account, R-10, reports/CSV).

Follow-ups: full CS portfolio SPA (OPS-01 / ENT-02); real subscription / renewal dates from product billing APIs; founder sign-off on thresholds and SLA hours; optional scheduled digest via outbox; product-emitted staff-seat events for richer workforce utilization.

## Commercial simulation Wave 2 (BUILT / FIXTURE_TESTED)

Workstream D enhances the dry-run beyond simplified MRR×bps math. Pure helpers live in `apps/api/src/ops/control-center-commercial-sim.ts` (re-exported from `control-center-p12`).

| Lane | Inputs | Engine reused | Output |
|---|---|---|---|
| SaaS | plan price, interval, seats / extra seat, add-ons, trial days, tenant count | Integer minor-unit MRR (annual ÷ 12 half-up; trial prorated on a 30-day month) | `saas.grossMrrMinor` / `recognizedMrrMinor` / `deltaMrrMinor` |
| Marketplace | bookings + orders, ATV, COM-2 policy (PERCENT/FLAT + min/max) or marketplace percent+cap | `computeCommissionMinor` / `mxAmountMinor` | GMV + accrued / refund-reversed / **net** commission |
| Ecosystem | both lanes | Sum of labelled parts | `combinedPlatformTakeMinor` = SaaS recognized MRR + marketplace **net** commission (GMV labelled separately) |

Hard rules (enforced in unit tests):

- Response always `mode: SIMULATED`; notes state no live writes.
- Marketplace commission is **never** derived from SaaS MRR (ATV is an explicit input).
- Currency is explicit (ISO 4217); amounts are integer minor units.
- Simulation does **not** mutate prices, commission policies, subscriptions, or ledgers (input freeze + pure function invariant).
- Gate D / live Pay / tax authority remain untouched.

Ops UI: `/control-center/commercial` (EN+AR). Legacy flat body fields (`currentMrrMinor` / `proposedMrrMinor` / `commissionBps` / `bookingsPerMonth`) still map for Scenario E/N; without ATV, marketplace commission stays 0 rather than inventing MRR×volume.

## Account migration dry-run (BUILT / FIXTURE_TESTED) — SEC-04 generalized persistent roles

`GET /api/v1/admin/internal/control-center/migration-preview` (Control Center supers only; audited). Ops UI: `/control-center/migration`.

Per directory / signed-in ops contact:

- **mapping** — `current` / `proposed` / `added` / `removed` / `notes` / `privilegeExpansion` / `requiresFounderDecision` (auto-map never mints product supers; **does not** auto-convert every historical `super_admin` into unrestricted `platform_owner` — founder-named holders only).
- **structuredAssignments** — exact binding per proposed role: `productScope` / `countries` / `verticals` / `organizations` / `tenants` / `resources` / `permissions` / `effectivity` / `env` / `version` (`cc-mig-sec04-v1`).
- **permissionImpact** — finance scopes + dashboards + workspace loss on `NX-CC-LEGACY-BROAD-WORKSPACE` retirement.
- **workspaceAccess** — workspaces with the legacy-broad exception ON vs OFF.
- Payload also includes **inventory** (role families), **legacyBroadRetirement** (owner, kill env, removal condition, rollback), **breakGlass** constraints, and **rollback** compensating notes.

Helpers (pure, Nest-free) in `control-center-migration.ts`: inventory, dry-run enrich, privilege-expansion detection, `validateMigrationApplyRequest` (reuses Account **#59** trusted `MigrationApproval` / `MAPR-` path — do not rebuild), `protectLastPlatformOwner`, `invokeMigrationSessionRevocation` (reuses `endMarketplaceAccess`), `verifyMigratedAccount`.

Does **not** write Passport. Does **not** flip `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` (founder activation). Founder applies seats via Passport trusted approval after review.

### FINAL-013 marketplace durable seat apply (BUILT / FIXTURE_TESTED)

`POST /api/v1/admin/internal/control-center/seat-assignments/apply` (CLOSE-001 / CLOSE-002: Control Center supers + `@StepUp`; elevation kill-switch). Client sends `approvalId` + structured payload digest only; authoritative `MigrationApproval` is fetched server-to-server from Passport; `deploymentEnv` is server-derived. Materialises durable structured rows under a Passport-**executed** MAPR. Single consumption / idempotent replay on `approvalId` + digest. Outbox-backed session + JIT revoke. Never trusts inline `maprApproval`.

`GET /api/v1/admin/internal/control-center/seat-assignments?passportSub=` lists ACTIVE rows for one subject (audited).

Does **not** write Passport `accounts.roles`. Does **not** touch IdP persistence (`idp_*`). Does **not** flip `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE`. Helpers: `control-center-seat-assignment-apply.ts` + service.

### FINAL-GAP-04 Passport assignment authority (BUILT / FIXTURE_TESTED)

Passport `workforce_role_assignments` is the SoR for structured seats. Marketplace durable rows are a **projection only** (`authority: PASSPORT`, `authorizationAuthority: PASSPORT_JWT_CLAIMS`). When Passport returns `structuredAssignments` on the MAPR record, apply projects those seats — it does **not** invent authority by re-deriving every seat from flat `toRoles`. `reconcileSeatProjectionAgainstPassport` fails closed on sync unavailable / projection expansion / version-ahead local mutation. JWT authz paths must not read `ControlCenterSeatAssignment` (fitness in `control-center-seat-projection-authority.unit.spec.ts`).

## Founder holders (APPLIED in Passport seed)

See [CONTROL_CENTER_HOLDERS.md](CONTROL_CENTER_HOLDERS.md). MFA required; first login forces authenticator enrolment. Seats are transferable.

## Break Glass vs standing platform governance (Wave 1, Workstream B)

Code: `apps/api/src/auth/break-glass.ts` (pure policy) + `break-glass.unit.spec.ts`; enforcement hooks in `apps/api/src/auth/jwt-auth.guard.ts`. Builds on the existing `ControlCenterJitGrant` (no schema change, no migration) and stays compatible with the PAM lifecycle in [#139](https://github.com/mshall/kiorly-marketplace/pull/139).

| Privilege | What it is | Controls | Evidence |
|---|---|---|---|
| **Standing governance** (`platform_owner`, legacy alias `super_admin`) | Permanent seat of the founder-named holders ([CONTROL_CENTER_HOLDERS.md](CONTROL_CENTER_HOLDERS.md)); the only role crossing Global / Marketplace / Business. Not for day-to-day work (product supers and department roles do that). | Every authorized use on an administrative surface (`admin/*`, `identity/*` steward routes) writes `internal.break_glass_used` (route key, method, `legacyAlias`, `stepUpFresh`) and logs `CONTROL_CENTER_BREAK_GLASS_USED` for a metric-filter alarm. Writes are always audited; reads once per session per 15 min per instance. Opt-in `CONTROL_CENTER_BREAK_GLASS_STEP_UP=true` makes every break-glass write need a fresh MFA step-up (default off, see blockers). | BUILT / FIXTURE_TESTED |
| **Emergency elevation** (JIT grant) | Time-boxed allow-listed **product-super** roles (`marketplace_super_admin`, `business_super_admin`) added to an existing workforce member. Never mints `platform_owner` / `super_admin`, patient, clinical, or legacy broad roles (`ops_admin` / `finance` / `support` / `growth_admin` → `ROLE_INVALID`). | Write path (today `POST …/control-center/jit`; PAM request → approve → activate in #139): platform owner only, `SELF_JIT` refused, reason required, TTL 5 min–24 h (#139: 8 h), scrubbed allow-list, `@StepUp` on grant and revoke, audited `internal.jit_granted` / `internal.jit_revoked`. **Use time (guard, every request):** a grant elevates only if it is live (not expired / revoked), granted by someone other than the grantee, has a written justification, and only for elevatable internal roles (`elevatingRolesOf`; refusals logged `CONTROL_CENTER_JIT_GRANT_REFUSED`). Each use on an administrative surface writes `internal.jit_elevation_used` with the grant ids. `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` not flipped. | BUILT / FIXTURE_TESTED |
| **Lookup cost** | — | The guard reads `ControlCenterJitGrant` only for tokens that already hold an internal Control Center role (`mayCarryElevation`); patient, clinician and partner traffic never queries it. | BUILT / FIXTURE_TESTED |

Not covered here (owned elsewhere): scoped JIT (market / workspace / org) and the per-sub cache are in #139's `resolveJitRoles` handoff. Expiry notification (R-09) is BUILT as mock outbox-only (`ControlCenterJitExpired` / T-15m `ControlCenterJitExpiringSoon`) — see [`CONTROL_CENTER_JIT_PAM.md`](CONTROL_CENTER_JIT_PAM.md); periodic JIT review remains open.

**EXTERNAL blockers (not closable by code):**
- Cognito staff pool: holder MFA enrolment and `passport:apply-cc-holders` on the real pool are **UNVERIFIED** / **BLOCKED_FOUNDER** (needs founder AWS credentials; never from an agent host). Until each holder has a signed-in TOTP enrolment (`SIGNED_IN_VERIFIED`), `CONTROL_CENTER_BREAK_GLASS_STEP_UP` stays off.
- Alarm wiring: a CloudWatch metric filter + alarm on `CONTROL_CENTER_BREAK_GLASS_USED` is an infra change (OpenTofu, founder apply). Not done.
- Retiring the legacy `super_admin` alias from day-to-day seats (R-03 / MP-P0-11) needs the founder-reviewed migration; the audit marks alias use with `legacyAlias: true` so it can be measured first.

## SEC-05 — Final privileged MFA / JIT / Break Glass (provider-independent)

Code: `apps/api/src/auth/privileged-access.ts` (+ `break-glass.ts`, JIT PAM, `mfa-claims.ts`, `jwt-auth.guard.ts`). Suite: `privileged-access.unit.spec.ts` (**FIXTURE_TESTED**).

| Concern | Scaffolding | Evidence |
|---|---|---|
| Trusted MFA / fresh step-up | `trustedMfaAssurance`, `@StepUp` + opt-in `CONTROL_CENTER_BREAK_GLASS_STEP_UP` | FIXTURE_TESTED (synthetic claims). Live Cognito holder UAT → **BLOCKED_FOUNDER** |
| Provider switch ≠ MFA bypass | `mfaClaimsForIssuer` / privileged-issuer-only `kiorex:acr` | FIXTURE_TESTED (`mfa-claims.unit.spec.ts` + SEC-05 suite) |
| Session idle / max-age / revocation / offboard | `privilegedSessionPolicy` + `AuthSessionService.privilegedLiveness`; enforce via `CONTROL_CENTER_PRIVILEGED_SESSION_ENFORCE=true` (default off); offboard still revokes sessions + JIT | FIXTURE_TESTED synthetic; live enforce → **BLOCKED_FOUNDER** until Cognito UAT |
| JIT lifecycle + approvals inbox | Unchanged PAM (`ControlCenterJitService`) + inbox (#204); scope via `grantAppliesTo`; use-time `elevatingRolesOf`; obsolete P12 `grantJit` writers stay removed | FIXTURE_TESTED |
| Break Glass completeness | Checklist: justification, exact scope, fresh MFA, approval, expiration, usage audit, security notification, revocation, post-use review | FIXTURE_TESTED (`breakGlassLifecycleStatus` / `planPostUseReview`) |
| Security notification | Always: `AuditLog` + structured `CONTROL_CENTER_BREAK_GLASS_USED` / `CONTROL_CENTER_JIT_ELEVATION_USED` log. Record-only outbox builders (`ControlCenterBreakGlassUsed` / `ControlCenterJitElevationUsed` / post-use review) are FIXTURE_TESTED; live emit gated by `CONTROL_CENTER_BREAK_GLASS_NOTIFY_OUTBOX=true` (default off so SIMULATED / growth “no outbox” contracts stay clean) | FIXTURE_TESTED; live outbox emit → **BLOCKED_FOUNDER** until founder enables |
| Standing Platform Owner ≠ unrestricted emergency | `standingOwnerLimits()` — `unrestrictedEmergency: false`, cannot bypass residency/tenant/clinical/contractual | FIXTURE_TESTED |

**Not flipped:** `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE`, Gate D / live Pay, `CONTROL_CENTER_BREAK_GLASS_STEP_UP` (default), `CONTROL_CENTER_PRIVILEGED_SESSION_ENFORCE` (default), `CONTROL_CENTER_BREAK_GLASS_NOTIFY_OUTBOX` (default).

## Still separately gated (not flipped by Control Center enablement)

- Live Pay / Gate D / PSP sandboxes
- AI catalogue flags
- Launch-locked money/messaging flags
- `kiorly.insurance_control_center` (launch-locked)

## A–O acceptance harness (BUILT / FIXTURE_TESTED; LOCAL_E2E when stack is up)

Codified founder scenarios A–O: `apps/api/src/ops/control-center-ao.ts` + unit suite; ops Playwright `apps/ops/e2e/control-center-ao.spec.ts`. Workspace doc: `_docs/control-center/ACCEPTANCE_SCENARIOS_AO.md`.

## Programme feature flags — effective defaults (R10-25)

Distinguish **built** (code shipped), **deployed** (present on a host image/config), and **enabled** (runtime env actually turns the surface on). Missing env must not accidentally activate sensitive Control Center workflows.

| Env key | Helper (ops) | Code default when env absent | Risk if default-ON | Evidence (built / deployed / enabled) |
|---|---|---|---|---|
| `CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED` | `commercialManagementEnabled` | **OFF** (R10-25; was ON) | COM panel + commercial propose paths activate without founder GO | BUILT / FIXTURE_TESTED; **not ENABLED** until explicit `true` |
| `CONTROL_CENTER_CMS_PUBLISH_ENABLED` | `cmsPublishEnabled` | **OFF** | Publish → `CmsPublishStaging` / public content | BUILT / FIXTURE_TESTED; kx-test template `false`; **not ENABLED** |
| `CONTROL_CENTER_PROVIDER_360_ENABLED` | `provider360Enabled` | **OFF** | Provider registry + bulk / CRM-ish ops | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED` | `customerSuccessEnabled` | **OFF** | CS org graph + writes/reports | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_PRODUCT_ADOPTION_ENABLED` | `productAdoptionEnabled` | **OFF** | Adoption analytics enrichment | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_RENEWAL_RETENTION_ENABLED` | `renewalRetentionEnabled` | **OFF** | Renewal/retention workflows | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_REPORTING_ENABLED` | `reportingEnabled` | **OFF** | Unified reporting + export create/download | BUILT / FIXTURE_TESTED; kx-test template `false`; **not ENABLED** |
| `CONTROL_CENTER_BUSINESS_CALENDAR_ENABLED` | `businessCalendarEnabled` | **OFF** | Unified Business Calendar live aggregation | BUILT / FIXTURE_TESTED; kx-test template `false`; **not ENABLED** |
| `CONTROL_CENTER_IDENTITY_PROVIDERS_ENABLED` | `identityProviderOpsEnabled` | **OFF** | IdP / migration management | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_EXEC_INTELLIGENCE_ENABLED` | `execIntelligenceEnabled` | **OFF** | Extra executive KPI materialisation | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_EXEC_BILLING_PROJECTION_ENABLED` | `execBillingProjectionEnabled` | **OFF** | Pharmacy/Lab estimated contracted MRR | BUILT / FIXTURE_TESTED; **not ENABLED** |
| `CONTROL_CENTER_UNIT_ECONOMICS_ENABLED` | `unitEconomicsEnabled` | **OFF** | Manual cost lines + contribution view (platform-wide cost figures) | BUILT / WIRED / FIXTURE_TESTED (M-9); kx-test template `false`; **not ENABLED** |
| `CONTROL_CENTER_PROVIDER_REVENUE_ENABLED` | `providerRevenueEnabled` | **OFF** | `revenue` block on Provider 360 (needs `CONTROL_CENTER_PROVIDER_360_ENABLED` and `BUSINESS_FINANCE` read) | BUILT / WIRED / FIXTURE_TESTED (M-9); kx-test template `false`; **not ENABLED** |
| catalogue flag `control_center.exception_feed_v1` | `FlagsService` (LAUNCH_LOCKED, GLOBAL) | **OFF** (no gate evidence) | Exception feed on the Operations queues page | BUILT / WIRED / FIXTURE_TESTED (M-9); **not ENABLED** |

**Preserved intentional default-ON (emergency kill switches — unset means “allow”; set `false` to freeze):** `CONTROL_CENTER_ENABLED`, `CONTROL_CENTER_ADMIN_WRITES_ENABLED`, `CONTROL_CENTER_ELEVATION_ENABLED`, `CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED` — see below. These are deny-on-explicit-off freezes, not programme rollout flags.

**Do not** invent runtime ENABLE for COM/CMS/PROV/reporting on kx-test from this change — templates may document `=false`; founder GO remains required for ENABLED.

## Emergency kill switches

All **emergency** switches default **ON** (allow). Unset / empty / `true` = capability available. Explicit `false` / `0` / `off` = emergency freeze. This is opposite to programme feature flags above.

Helpers (extend, do not invent parallel infra):
- Pure flags / payload: `apps/api/src/ops/control-center-enablement.ts`
- Nest assert (`403 FEATURE_DISABLED`): `control-center-enablement-guard.ts`
- **High-risk mutation inventory (CC-SUP-007):** `apps/api/src/ops/control-center-emergency-gates.ts` — one route-keyed table (`CONTROL_CENTER_EMERGENCY_GATES`) of gated routes + `CONTROL_CENTER_EMERGENCY_UNGATED` (high-risk routes deliberately left up, with reasons)
- Boundary enforcement: `ControlCenterEmergencyGuard` (`control-center-emergency.guard.ts`), global `APP_GUARD` in `OpsModule`, runs after `JwtAuthGuard` + `FinanceScopeGuard`. A listed route whose switch is off answers `403 FEATURE_DISABLED` `{ key, capability, category, route }` before the handler runs, writes `internal.emergency_gate_refused` to `AuditLog` and logs `CONTROL_CENTER_EMERGENCY_REFUSED`. Fails closed without a user. Unlisted routes are untouched
- Service-entry asserts kept as defence in depth: `control-center-p12.service.ts` (tickets, `commercial/apply`); `ControlCenterJitService` (request / approve / activate); `PlanPriceProposalService` (approve / reject)
- Migration apply hook: `validateMigrationApplyRequest` (`control-center-migration.ts`) returns `FEATURE_DISABLED` while elevation is frozen; marketplace FINAL-013 `POST …/seat-assignments/apply` is also elevation-gated (route inventory + service preflight)
- Path / action classifiers + Scenario J: `control-center-ao.ts` (read the same inventory)

`GET admin/internal/me` → `controlCenter` reports `enabled` / `shell` / `adminWrites` / `elevation` / `financialMutations` and `killSwitches`.

| Switch | Env | Intended scope | What stays up |
|---|---|---|---|
| **Shell** | `CONTROL_CENTER_ENABLED` | Programme APIs under `admin/internal/*` except `GET …/me` (`403 FEATURE_DISABLED` via jwt kill-switch path) + hide CC shell nav in ops. Includes dashboards, staff, access-reviews, support lookup, legal seal, and `control-center/*`. **Not** product `admin/bookings` / `admin/providers` / Pay (those stay on the finer emergency capabilities). | `GET …/me`; patient bookings; standalone Business clinical ops; Gate D / live Pay; marketplace ops modules outside `admin/internal` |
| **Admin writes** | `CONTROL_CENTER_ADMIN_WRITES_ENABLED` | CC admin writers, provider/org suspension, migration apply, sensitive export generation/download, high-risk bulk ops (table below) | Reads / lists (other than the listed exports); shell nav; elevation revoke; commercial **simulate** |
| **Privileged elevation** | `CONTROL_CENTER_ELEVATION_ENABLED` | New privilege grants: JIT request / approve / activate, legacy break-glass request, internal staff role grants (onboard / seat reassign), migration apply hook | JIT list + **reject / cancel / revoke**; staff **offboard** (ending access must stay possible); shell |
| **Financial mutations** | `CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED` | Pricing + commission publication, refund execution, settlement initiation, financial adjustments, `commercial/apply` stub (table below). Not Gate D / live PSP | `POST …/commercial-simulate` (SIMULATED only); plan / commission **propose / draft / withdraw** (maker steps); Pay control-plane kill switches; payment void; reconciliation imports; patient bookings; Gate D |

### Gated routes (BUILT / FIXTURE_TESTED; real-HTTP cases LOCAL_E2E_TESTED)

| Capability | Category | Route |
|---|---|---|
| `elevation` | role_change | `POST admin/internal/staff` |
| `elevation` | role_change | `POST admin/internal/staff/:id/reassign` |
| `elevation` | break_glass (+ service assert) | `POST admin/internal/control-center/jit` |
| `elevation` | jit_elevation (+ service assert) | `POST admin/internal/control-center/jit/requests` |
| `elevation` | jit_elevation (+ service assert) | `POST admin/internal/control-center/jit/:id/approve` |
| `elevation` | jit_elevation (+ service assert) | `POST admin/internal/control-center/jit/:id/activate` |
| `elevation` | migration_apply (+ service assert) | `POST admin/internal/control-center/seat-assignments/apply` |
| `financialMutations` | commercial_writer (+ service assert) | `POST admin/internal/control-center/commercial/apply` |
| `financialMutations` | pricing_publication (+ service assert) | `POST admin/kiorly-plans/proposals/:id/approve` |
| `financialMutations` | pricing_publication (+ service assert) | `POST admin/kiorly-plans/proposals/:id/reject` |
| `financialMutations` | pricing_publication (+ service assert) | `POST admin/internal/control-center/commercial-management/proposals/:id/approve` |
| `financialMutations` | pricing_publication (+ service assert) | `POST admin/internal/control-center/commercial-management/proposals/:id/reject` |
| `financialMutations` | pricing_publication (+ service assert) | `POST admin/internal/control-center/commercial-management/offers/:id/approve` |
| `financialMutations` | pricing_publication (+ service assert) | `POST admin/internal/control-center/commercial-management/offers/:id/pause` |
| `financialMutations` | commission_publication | `POST admin/commissions/config/:id/decide` |
| `financialMutations` | commission_publication | `POST admin/commissions/policy/versions/:id/decide` |
| `financialMutations` | commission_publication | `POST admin/commissions/rates/:id/decide` |
| `financialMutations` | commission_publication | `POST admin/commissions/marketplace/:id/decide` |
| `financialMutations` | refund_execution | `POST admin/payments/refund` |
| `financialMutations` | refund_execution | `POST admin/payments/:paymentId/review/refund` |
| `financialMutations` | refund_execution | `POST admin/payments/refunds/:refundId/retry` |
| `financialMutations` | settlement_initiation | `POST admin/payments/:paymentId/review/release` |
| `financialMutations` | settlement_initiation | `POST admin/payouts/run` |
| `financialMutations` | settlement_initiation | `POST admin/payments/payouts/:id/approve` |
| `financialMutations` | settlement_initiation | `POST admin/payments/payouts/batches` |
| `financialMutations` | settlement_initiation | `POST admin/commissions/runs/trigger` |
| `financialMutations` | settlement_initiation | `POST admin/commissions/runs/:id/retry` |
| `financialMutations` | financial_adjustment | `POST revenue-assurance/fees/:id/adjustments/approve` |
| `financialMutations` | financial_adjustment | `POST admin/payments/disputes/:id/liability` |
| `financialMutations` | financial_adjustment | `POST admin/growth/rewards/manual-issue` |
| `financialMutations` | financial_adjustment | `POST admin/growth/rewards/approvals/:id/decide` |
| `financialMutations` | financial_adjustment | `POST admin/growth/credit/goodwill` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/support-tickets` |
| `adminWrites` | cc_admin_write (+ service assert) | `PATCH admin/internal/control-center/support-tickets/:id` |
| `adminWrites` | suspension | `POST identity/records/:type/:id/status` |
| `adminWrites` | suspension | `POST admin/onboarding/partners/:id/pause` |
| `adminWrites` | suspension | `POST admin/onboarding/partners/:id/resume` |
| `adminWrites` | migration_apply | `POST identity/migration/proposals/:id/approve` |
| `adminWrites` | migration_apply | `POST admin/empi/migration/apply` |
| `adminWrites` | migration_apply | `POST admin/empi/migration/:runId/rollback` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/lifecycle/transition` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/cohorts/synthetic` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs/:id/preview` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs/:id/execute` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs/:id/resume` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs/:id/retry` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs/:id/reconcile` |
| `adminWrites` | migration_apply | `POST admin/internal/control-center/identity-providers/migration/jobs/:id/rollback` |
| `adminWrites` | sensitive_export | `GET admin/internal/control-center/identity-providers/migration/jobs/:id/evidence` |
| `adminWrites` | sensitive_export | `GET admin/leads/export.csv` |
| `adminWrites` | sensitive_export | `GET admin/leads/exports/download` |
| `adminWrites` | sensitive_export | `GET admin/commissions/export/:view` |
| `adminWrites` | sensitive_export | `GET admin/commissions/settlement-statement/:orgRef/export` |
| `adminWrites` | sensitive_export | `GET admin/payments/reconciliation/:runId/mismatches.csv` |
| `adminWrites` | sensitive_export | `POST admin/internal/control-center/reporting/exports` |
| `adminWrites` | sensitive_export | `GET admin/internal/control-center/reporting/exports/:id/download` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/reporting/saved` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/reporting/schedules` |
| `adminWrites` | bulk_operation | `POST admin/onboarding/imports/:id/commit` |
| `adminWrites` | bulk_operation | `POST admin/onboarding/imports/:id/rollback` |
| `adminWrites` | bulk_operation | `POST admin/onboarding/imports/:id/purge-staging` |
| `adminWrites` | bulk_operation | `POST admin/onboarding/imports/:id/tasks/resolve-many` |
| `adminWrites` | bulk_operation | `POST admin/leads/test/remove` |
| `adminWrites` | bulk_operation | `POST identity/governance/proposals/:id/approve` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/governed-actions` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/governed-actions/:id/approve` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/governed-actions/:id/retry` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/support/tickets/:id/route` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/support/tickets/:id/escalate` |
| `adminWrites` | suspension (+ service assert) | `POST admin/internal/control-center/enterprise-ops/trust-safety/cases` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/compliance/items` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/compliance/sync-signals` |
| `adminWrites` | cc_admin_write (+ service assert) | `POST admin/internal/control-center/enterprise-ops/incidents` |
| `elevation` | role_change (+ service assert) | `POST admin/internal/control-center/enterprise-ops/access/custom-roles` |
| `elevation` | role_change (+ service assert) | `POST admin/internal/control-center/enterprise-ops/access/custom-roles/:id/submit` |
| `elevation` | role_change (+ service assert) | `POST admin/internal/control-center/enterprise-ops/access/delegations` |

### High-risk routes NOT frozen by the finer switches (honest gap list)

These are either "end exposure" actions that must stay available during a freeze, maker steps with no effect until a checker decides, or surfaces not yet CC-governed (own gate / founder decision). Gate D / live PSP stays independent of every switch.

| Route | Why it stays up |
|---|---|
| `POST admin/internal/control-center/jit/:id/reject` | ends a pending elevation |
| `POST admin/internal/control-center/jit/:id/cancel` | ends a pending elevation |
| `POST admin/internal/control-center/jit/:id/revoke` | ends an open elevation |
| `POST admin/internal/staff/:id/offboard` | ends access (session + JIT revoke) |
| `POST admin/internal/control-center/commercial-simulate` | SIMULATED only, no write |
| `POST admin/payments/control-plane/kill-switches` | Pay emergency stop; its own two-person lift |
| `POST admin/payments/control-plane/proposals/:versionId/approve` | Pay control plane maker-checker; not CC-governed |
| `PUT admin/payments/settings/:psp` | PSP enable/disable is an outage lever; Pay control plane owns it |
| `POST admin/payments/:paymentId/void` | releases an authorisation hold |
| `POST admin/payments/:paymentId/capture` | not yet CC-governed (manual capture mode only) |
| `POST admin/payments/matching/:id/confirm` | reconciliation of facts already at the bank |
| `POST admin/payments/settlement/import` | reconciliation import of vendor files |
| `POST admin/payments/payouts/:id/confirm` | records the bank outcome of a submitted payout |
| `POST admin/growth/rewards/lots/:id/reverse` | reduces exposure (fraud reversal) |
| `POST admin/provider-adapters/:family/flip` | own PROVIDERS_FLIP_ENABLED gate; prod only to simulated |
| `POST admin/onboarding/partners/:id/go-live` | not yet CC-governed (two-person approve upstream) |
| `POST admin/reliability/conduct/:id/decide` | patient Trust & Safety, not an admin-governance write |
| `POST admin/empi/masters/:kupid/suspend` | patient identity safety action; not a provider/org suspension |
| `PUT admin/flags/:key/values` | legacy admin freeze is a founder decision (Scenario J); flag OFF is itself a kill switch |

Not-yet-CC-governed beyond the table: standing break-glass **use** by `platform_owner` (audited per use in `jwt-auth.guard`; freezing it would lock out the emergency operator), flag/gate mutations (founder decision, Scenario J), growth campaign approvals, partner onboarding approve, revenue-assurance invoice/collection records, Pay matching reject / payout returned / failed / reconciled / dispute evidence (bookkeeping of facts).

**Tests:** `control-center-emergency-gates.unit.spec.ts` (CC-SUP-SEC-021..030: per-capability refusals, independence, ungated stay up, Scenario J, migration hook, guard on real handlers, drift vs live controllers + this doc); `test/control-center-emergency-gates.int.spec.ts` (real HTTP: elevation OFF refuses real JIT approve while reject works; financialMutations OFF refuses commission decide / refunds / payouts while commercial-simulate stays 200; adminWrites OFF refuses export / suspension / bulk commit; Scenario J booking with all three switches off); `plan-price-proposals.int.spec.ts` (financialMutations OFF refuses real plan approve / reject).

**Do not use shell OFF to freeze only money or only elevation** — prefer the finer switch so operators keep read/search/approvals visibility.  
**Do not expect any of these to stop patient bookings or Clinic/Business clinical SoR** — every inventory route is an `admin/*`, `identity/*` or `revenue-assurance/*` staff route; a unit test pins that (Scenario J).  
**Auth:** shell remains the only kill gate inside `jwt-auth.guard` (fail-closed auth / denial audit / PR #141 stay untouched). Finer switches are enforced by `ControlCenterEmergencyGuard` + service asserts (not by expanding the shell path matcher).  
**Legacy admin freeze** (flags/bookings/providers outside the CC prefix) remains a **founder** decision — expanding the shell kill to those routes would break Scenario J product independence.

`CONTROL_CENTER_ENABLED=false` **enforces** the shell kill switch on `admin/internal/*` except `GET …/me` (`403 FEATURE_DISABLED`) and hides CC shell nav in ops (`/control-center/*`, `/executive`, `/queues`, `/staff`, `/access-review`, `/support-lookup`); `me` stays up so the shell can show disabled. Product ops (`admin/bookings`, Pay, providers, flags) are not this switch.

### Real-API business acceptance (master prompt §38)

The pure predicates above are the FIXTURE_TESTED layer. The business acceptance layer drives each scenario over HTTP through the full `AppModule` (guard, workspace and country ABAC, controllers, services) on a private per-run Postgres with synthetic tenants: `apps/api/test/control-center-ao-{access,product,money}.int.spec.ts`. Money runs only on the sandbox (`PSP_MODE=sandbox-fake`, synthetic orchestration adapter). The machine-readable map is `AO_API_EVIDENCE` in `control-center-ao.ts`, and a unit drift test checks that every referenced suite exists.

| Scenario | Status | Real-API tests | Open gap |
|---|---|---|---|
| A Standalone Clinic | LOCAL_E2E_TESTED | access A1, A2 | — |
| B Dual-product Pharmacy | PARTIAL | money B1/O2; `pharmacy.int.spec.ts` | one combined order→settlement walk-through |
| C Marketplace suspension | LOCAL_E2E_TESTED | product C1, C2 | — |
| D Scoped ops (EG) | LOCAL_E2E_TESTED | access D1–D4, D4b | Kill-switch proven: `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=false` refuses `ops_admin` Business console reads with `FORBIDDEN_WORKSPACE`. Product default still leaves the exception ON until Passport seat migration |
| E Pricing config | LOCAL_E2E_TESTED | money E1/N1; `plan-price-proposals.int.spec.ts` | — |
| F Financial refund | LOCAL_E2E_TESTED (sandbox) | money F1, F2 | live PSP refund **BLOCKED** on Gate D (unchanged). F2 asserts `401 STEP_UP_REQUIRED` without/stale MFA on `POST admin/payments/refund`, then sandbox refund after fresh step-up (#158) |
| G Executive view | LOCAL_E2E_TESTED | money G1 | — |
| H Clinical data access | LOCAL_E2E_TESTED | access H1, H2 | no purpose-of-use route exists (denial is structural) |
| I Regional isolation | LOCAL_E2E_TESTED | access I1–I3 | non-governance seats are Egypt-only until scoped country assignments exist |
| J CC outage | LOCAL_E2E_TESTED | product J1 | — |
| K Licence expiry | LOCAL_E2E_TESTED | `qualification/q-surgical.int.spec.ts` [S-010] | historical surgical case + booking request retained after expiry processing |
| L Multi-role admin | LOCAL_E2E_TESTED | access L1, L2 | — |
| M Legacy migration | LOCAL_E2E_TESTED | access M1, M2 | — |
| N Config rollback | LOCAL_E2E_TESTED | money E1/N1, N2 | approved commission-rate rollback restores live terms; historical confirmed claims keep original `rateSnapshot` |
| O Provider data export | LOCAL_E2E_TESTED | money O1, B1/O2 | — |

LOCAL_E2E_TESTED here means API-level: real HTTP and Postgres on a private local stack, not the ops SPA. GitHub Actions remains the CI of record.

## Healthcare data protection (BUILT / FIXTURE_TESTED)

**Control Plane ≠ Data Plane** (MP-P0-07 / Scenario H). Global / platform admins must not obtain unrestricted clinical healthcare data through Control Center admin APIs. No clinical 360 dashboard.

| Control | Evidence |
|---|---|
| Response allow-list | `apps/api/src/ops/control-center-clinical-deny.ts` — account status, masked contact, booking/order refs OK; clinical notes / results / attachments / raw phone·email DENIED by default |
| Support lookup stays masked | `GET admin/internal/support/lookup` runs through `stripClinicalFieldsFromAdminResponse` (REUSE + defense in depth) |
| Explicit clinical deny paths | `GET admin/internal/control-center/clinical/{encounters|prescriptions|lab-results|radiology-reports|attachments}/:id` → always `403 FORBIDDEN_CLINICAL_DATA` (audited `internal.clinical_deny`; no chart content) |
| Inventory | No encounter / prescription content / lab-result payload / radiology-report routes under `admin/internal` on main tip (clinical Data Plane stays in product SoRs + patient vault) |
| Scenario H harness | `aoH_noClinicalInControlCenterApis` + `control-center-clinical-deny.unit.spec.ts` (FIXTURE_TESTED) |
| Overlap with #150 | Patient-account admin (`cursor/cc-patient-admin-1a69`) already ships masked cards (`masked: true`, `clinical: false`). This change is additive helpers + deny routes; does not rebuild patient admin |

Out of scope (unchanged): AI, secrets, Gate D / live Pay, PHI in logs.

## Offboarding (BUILT / FIXTURE_TESTED)

Marketplace PAM offboard path (`POST /api/v1/admin/internal/staff/:id/offboard`) and seat reassign (`POST …/staff/:id/reassign`):

| Action | Evidence |
|---|---|
| Directory status → `OFFBOARDED` (or seat `passportSub` / displayName update) | BUILT |
| Marketplace `AuthSession` revoke via `AuthSessionService.revokeAllForSub` | BUILT / FIXTURE_TESTED (unit: fail-closed) |
| Active JIT revoke via `ControlCenterJitService.revokeAllForGrantee` (#139 PAM) | BUILT / FIXTURE_TESTED |
| Idempotent residual revoke when already `OFFBOARDED` | BUILT |
| Passport Cognito refresh / global sign-out | **EXTERNAL** — not called from marketplace; needs Passport/Cognito admin API (founder AWS). Account PR #53 covers Passport seat offboard separately. |

Operators must still run Passport seat reassign / IdP revoke for Cognito refresh tokens. Marketplace revoke alone is not IdP-wide.

## Resource-level + country/product scope filters (MP-P0-02)

**BUILT / FIXTURE_TESTED** (additive helpers; does not edit JWT guard — see #139 for PAM).

| Surface | Filter |
|---|---|
| `GET admin/bookings` (+ timeline) | Provider.market ∈ `allowedMarketsForRoles`; Marketplace product family only |
| `GET admin/liquidity` | Provider + analytics market scope |
| `GET admin/providers` | `Provider.market` ∈ allow-list; Business product family |
| `GET admin/onboarding/partners` (+ get) | `PartnerConnection.market`; out-of-scope id → 404 |
| `GET admin/leads` (+ summary / export / detail) | `Lead.market`; client `?market=` may only narrow |
| Approvals inbox partner + lead counts | Same market allow-list; workspace product filter unchanged |

Helpers: `apps/api/src/ops/control-center-resource-scope.ts` (`resolveResourceMarkets`, `resourceScopeTuplesFor`, `marketScopeWhere`, `RESOURCE_PRODUCT` + `canAccessWorkspace` + `assignmentCoversProduct`). Missing/invalid country ⇒ empty result (fail closed), never expands to all markets. **FINAL-GAP-03:** structured seats must cover the family product (not merely pass the LEGACY_BROAD role workspace gate). Ticket row ABAC remains #136; country header always-on remains #138. Does **not** edit `jwt-auth.guard.ts` (#139).

## Export download TTL + download auditing (P0 §24 / §38-O residual)

**BUILT / FIXTURE_TESTED** (extends existing leads CSV export; no new search cluster or warehouse).

| Rule | Detail |
|---|---|
| TTL | `CONTROL_CENTER_EXPORT_TTL_HOURS = 4` (hours, not days). Response headers: `X-Export-Expires-At`, `X-Export-Ttl-Hours`, `X-Export-Id`, `X-Export-Size-Class`, `X-Export-Download-Token`. |
| Artifact | L1 process Map + **durable encrypted bodies** under `STORAGE_LOCAL_DIR/control-center/exports/` (same object-store root as vault uploads; AES-256-GCM via `encryptBytes`). Survives API restart; `STORAGE_MODE=s3` remains NEEDS_HUMAN (memory-only until S3 adapter is configured). |
| Signed re-download | `GET admin/leads/exports/download?token=…` — HMAC token bound to actor + export id + expiry; every attempt audited. |
| Audit | Generation → `lead.exported` (`outcome: GENERATED`); each download attempt → `lead.export_download` (`DOWNLOADED` / `EXPIRED` / `DENIED` / `BAD_TOKEN`). Metadata: actor (AuditLog.actor), scope, rows, sizeClass, byteLength, markets, expiresAt — **never** PHI/CSV payload. |
| ABAC | Unchanged: workspace + `#157` market scope still gate generation; unauthorized callers do not receive bodies. |
| Revoke | `revokeExportArtifact` / `revokeExportArtifactsForActor` drop L1 + durable files (assignment revoke / offboard). |

Helpers/tests: `apps/api/src/ops/control-center-export-ttl.ts`, `control-center-export-durable.ts` + unit specs. ENT-03/04 (#222) rebases request metadata tables onto this shared storage for bodies.

## Security regression matrix (BUILT / FIXTURE_TESTED)

Workstream H pins OWASP-style Control Center auth denials without mocking the permission system:

| Case family | IDs | Coverage |
|---|---|---|
| Vertical escalation | `CC-SEC-V*` | Department / product-super cannot satisfy Global `super_admin` needs |
| Horizontal / cross-product | `CC-SEC-H*` | Marketplace ↔ Business isolation, mixed families, cross-console flags |
| Cross-country / org shell | `CC-SEC-C*` / `CC-SEC-T*` | Egypt-only seats, out-of-market deny, scoped brand dashboards |
| Fail-closed routes | `CC-SEC-F*` | Unclassified `admin/*` / `identity/*` → null classification |
| Unauthorized search/export | `CC-SEC-S*` | `/control-center/search` + finance paths stay Global-gated |
| JIT self-grant / self-approval / legacy broad scrub | `CC-SEC-J*` | `SELF_JIT`, second-person approval, no clinical/`platform_owner` mint; legacy `ops_admin`/`finance`/`support`/`growth_admin` → `ROLE_INVALID` (R-01×R-09) |
| Missing MFA | `CC-SEC-M1` | Fresh step-up requires MFA acr/amr + recent `auth_time` |
| Privileged MFA / standing owner / provider switch (SEC-05) | `CC-SEC-P1` / `CC-SEC-P2` | Standing owner ≠ unrestricted emergency; step-up flag default BLOCKED_FOUNDER; `kiorex:*` on non-privileged issuer cannot mint step-up (`privileged-access.unit.spec.ts`) |
| Legacy broad kill | `CC-SEC-L1` | `NX-CC-LEGACY-BROAD-WORKSPACE` / `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE=false` |
| Emergency gates at mutation boundaries | `CC-SUP-SEC-021`..`030` | elevation / financialMutations / adminWrites refuse the [gated routes](#gated-routes-built--fixture_tested-real-http-cases-local_e2e_tested) with `403 FEATURE_DISABLED`; end-exposure actions + commercial-simulate stay up; Scenario J booking unaffected; inventory pinned to live controllers (`control-center-emergency-gates.unit.spec.ts`, `test/control-center-emergency-gates.int.spec.ts`) |

Suite: `apps/api/src/auth/control-center-security-regression.unit.spec.ts` (+ JIT helpers in `control-center-p12.ts` / service). No Gate D / live PSP.

### Supplementary regression suite CC-SUP-SEC-001..025 (CC-SUP-009 — FIXTURE_TESTED)

Unit: `apps/api/src/auth/control-center-sup-sec-regression.unit.spec.ts` (real helpers + real `ControlCenterP12Service` over an in-memory Prisma stand-in). HTTP: `apps/api/test/control-center-sup-sec.int.spec.ts` (real guard + controller, private Postgres). `it.failing` = required property tip does not meet yet; CI stays green and the case must be flipped to `it` together with the fix. No case is `it.failing` today.

| IDs | Area | Status on tip |
|---|---|---|
| 001–004, 007 | R-11 free-text block (#182): phone / email / English clinical words refused on create + patch; warnings and audit never echo the value | GREEN |
| 005 | Arabic clinical words (`تشخيص`, `روشته`/`روشتة`, `وصفة طبية`, `نتيجة تحليل`, `أشعة`) matched as substrings (clitics like `ال`/`ب` allowed), tatweel and harakat stripped first | GREEN (fixed in CC-SUP-SEC reds) |
| 006 | Grouped / dashed / bracketed / `+20`-grouped phones and Arabic-Indic (U+0660/U+06F0) digits blocked; grouped dates and amounts stay allowed | GREEN (fixed in CC-SUP-SEC reds) |
| 008–012 | R-10 ticket ownership (#187): ACTIVE-only assignments, row ABAC, server-side where, `ORG_UNKNOWN` / `TENANT_UNKNOWN` / `FORBIDDEN_ORGANIZATION` / `FORBIDDEN_TENANT` / `TENANT_SCOPE`, 404 + audit on out-of-scope patch, `SCOPE_IMMUTABLE` | GREEN |
| 013 | Create checks org/tenant scope before the registry: an out-of-scope id answers 403 `FORBIDDEN_ORGANIZATION` / `FORBIDDEN_TENANT` whether or not it exists; `ORG_UNKNOWN` / `TENANT_UNKNOWN` only for ids inside the seat's own scope (or unrestricted seats) | GREEN (unit + HTTP) |
| 014 | `ownershipIdsFromAssignments` uses `isAssignmentEffective` (ACTIVE + inside `effectiveFrom`/`effectiveUntil`); a claim whose seats are all ineffective gets no ticket product scope (fail closed, not "unrestricted") | GREEN (unit + HTTP) |
| 015–018 | JIT scrub / PAM (#184): legacy broad → `ROLE_INVALID`, `MIXED_ROLES`, `SCOPE_ROLE_MISMATCH`, `FORBIDDEN_COUNTRY`, maker-checker, fail-closed grant scope + load errors, 8 h cap, PHI-free expiry outbox | GREEN |
| 019–020 | R-17 migration digest (#185): canonical + tamper-evident, `PRIVILEGE_EXPANSION`, `MAPPING_MISMATCH`, `MAPPINGS_TOO_LARGE`, `FOUNDER_APPROVAL_REQUIRED` | GREEN |
| 021 | Trusted server-held founder approval record (the `FOUNDER-<digest16>` ref is body-derivable) | TODO — not on tip |
| 022–025 | Export token forgery / expiry / TTL, audit-center redaction + cross-scope hiding, clinical deny (even `platform_owner`), raw-identifier lookup / search refusal, elevation kill switch | GREEN |

## FIN-01 billing read contracts (BUILT / FIXTURE_TESTED)

Authoritative cross-vertical Business SaaS **read contracts** — see [`BILLING_READ_CONTRACTS.md`](BILLING_READ_CONTRACTS.md).

| Surface | Detail |
|---|---|
| API | `GET /api/v1/admin/internal/control-center/billing-subscriptions?market=EG` — vertical SoT registry, KPI definitions, Pharmacy/Lab **estimated** aggregates only when `CONTROL_CENTER_EXEC_BILLING_PROJECTION_ENABLED` is ON; per-org rows stay empty with UNAVAILABLE slots (null, never fabricated zeros) |
| Pure contracts | `billing-read-contracts.ts` (+ unit spec) — schemas `kiorly.billing-subscription-projection.v1` / `kiorly.billing-estimated-aggregate.v1` / `kiorly.billing-read-snapshot.v1` |
| Guard | Org-count × catalogue is **never** labelled authoritative contracted MRR; no competing Marketplace ledger; Business products keep their own billing SoT |

**Vertical SoT vs Marketplace read:** Clinic + Nursing = real product SoT, Marketplace **UNAVAILABLE**; Pharmacy + Lab = real SoT, Marketplace **estimated aggregate only**; Dental + Radiology = SaaS SoT **not discovered**, **UNAVAILABLE**.

## Executive Intelligence Center (FIN-02 — BUILT / FIXTURE_TESTED)

Privacy-preserving executive aggregates for authorized Global seats. **Never fabricates** missing sources; labels `unavailable` / `forbidden` / `estimated`. Distinguishes **contracted_estimated** vs **recognized** vs **cash** SaaS money (`revenueKind` on metrics). Every KPI in the catalog carries formula, SoT, currency, period, TZ (`Africa/Cairo`), freshness, scope, and limitations.

| Surface | Detail |
|---|---|
| API | `GET /api/v1/admin/internal/control-center/executive?period=7d\|30d\|90d\|mtd&product=marketplace\|business\|all&market=EG` — GLOBAL workspace; product/country from **`AuthUser.assignments`** (R-06 tuples via `allowedMarketsForAssignmentsEnv`) when present, else flat `allowedMarketsForRoles`. Client headers never expand authority. Response includes `definitions[]`, `intelligence`, optional `trends` / `comparisons` |
| CSV | `GET …/executive/export.csv` — same filters/scopes; formula-injection guarded; audited `internal.executive_dashboard_exported` |
| Ops | `/executive` — KPI cards, period / product / country filters, CSV export, definitions table, period trends when intelligence ON, drill-down hooks (EN+AR) |
| Pure rules | `executive-dashboard.ts` + `executive-billing-projection.ts` + `executive-intelligence.ts` (+ unit specs) |
| Service | `executive-dashboard.service.ts` — isolated Prisma + ProductPlansClient; failing source → unavailable, never zero |
| Kill-switch (billing) | `CONTROL_CENTER_EXEC_BILLING_PROJECTION_ENABLED` **defaults OFF (safe)**. When OFF, contracted MRR/ARR stay `BILLING_PROJECTION_DISABLED`. Cash SaaS + marketplace ledgers still measure. Does **not** flip Gate D / Cognito / `LEGACY_BROAD` |
| Kill-switch (intelligence) | `CONTROL_CENTER_EXEC_INTELLIGENCE_ENABLED` **defaults OFF (safe)**. When OFF: core aggregates + UNAVAILABLE stubs + definition catalog still return; chargebacks / pharmacy orders / active·returning patients / onboarding rates / support SLA / integration backlog / incidents / period trends stay gated. Does **not** flip Gate D |

### FIN-02 evidence matrix (catalog)

**BUILT (measured or estimated when flag allows):** `marketplace.gmvMinor`, `marketplace.grossCommissionMinor`, `marketplace.commissionNetMinor`, `marketplace.ledgerFeesNetMinor`, `marketplace.refundsSettledMinor`, `marketplace.chargebacksOpenedMinor` / `Lost` (intel ON), `marketplace.settlementLiabilityPayableMinor`, `subscription.mrrMinor`/`arrMinor` (billing projection ON → estimated), `subscription.cashSaasMinor`, `business.commissionClaimsMinor`, `patients` / `patients.active` / `returning` (intel ON), `providers` / `providers.verified` (intel ON), `orgs.partnerLive` / `identityActive` / onboarding conversion·acceptance (intel ON), `bookings.*`, `orders.pharmacy.*` (intel ON), `support.*` / `ops.integrationHealthDead` / `ops.backlogOpen` / `ops.incidentsOpen` (intel ON), `ops.outboxDead` / `ops.flagRequestsPending`.

**UNAVAILABLE (null + reason — never zero):** `subscription.mrrRecognizedMinor`, `subscription.activePaidCount` / `trialCount` / `trialConversionPct`, expansion·contraction·churned MRR, `nrrPct` / `grrPct`, `financial.arpcMinor`, `financial.marginPct`, `orgs.paying`, `orgs.standaloneVsConnected`, `customer.retentionPct`, `customer.cacMinor`, `customer.ltvMinor`, `ops.complianceExceptions`.

FIN-01 billing-read contracts (`Docs/BILLING_READ_CONTRACTS.md`, PR #215) remain the cross-vertical subscription projection contract — this surface reuses revenue-kind vocabulary and does **not** duplicate per-org billing rows.

### Revenue kinds (do not blend)

| Kind | Meaning | Used for |
|---|---|---|
| `contracted_estimated` | Catalogue price × product-reported org counts (Pharmacy/Lab overview) | `subscription.mrrMinor` / `arrMinor` when projection ON |
| `recognized` | Product billing recognition (Clinic Subscription × PlanPrice / PA-05) | **Out of process** → `subscription.mrrRecognizedMinor` unavailable |
| `cash` | Pay ledger `SAAS:*:SALES` credits − debits in window | `subscription.cashSaasMinor` |
| `unavailable` | Missing SoR / kill-switch / no cohort snapshots | movement KPIs, Clinic recognized MRR |

Ownership: Marketplace money = growth/Pay ledgers; Business SaaS catalogue = product plan APIs; Clinic recognized SaaS = Clinic repo (PA-05). Freshness: request-time aggregates (no warehouse). Period TZ: **Africa/Cairo**. Money: integer **minor units**; default currency **EGP**.

### KPI definitions

| KPI key | Formula / inclusion | Source of truth | Exclusions / limitations | Provenance |
|---|---|---|---|---|
| `patients` | `count(PatientProfile)` where `deletedAt IS NULL` and `market` | Passport `PatientProfile` | Soft-deleted excluded; **not** Clinic charts; no PHI | measured |
| `providers` | `count(Provider)` where `status = LIVE` and `market` | Mirrored Provider catalogue | Non-LIVE excluded | measured |
| `bookings.*` | Bookings with `createdAt` in window whose `providerId` is in market providers; rates = completed/cancelled/no-show ÷ total | `BookingIntent` | Rate KPIs `unavailable` when total = 0 (not 0%) | measured |
| `marketplace.gmvMinor` | `sum(feeMinor)` for `CONFIRMED\|CHECKED_IN\|COMPLETED` in window | `BookingIntent.feeMinor` | **Not revenue**; null fees excluded; deposits/Pay captures separate | measured |
| `marketplace.commissionNetMinor` | CONFIRMED/BILLED charges − reversals | `GrowthRevenueFact` | Pending/disputed/waived excluded; not SaaS MRR | measured |
| `marketplace.commissionPendingMinor` | PENDING charge sum | `GrowthRevenueFact` | Not revenue yet | measured |
| `marketplace.ledgerFeesNetMinor` | credits − debits on `MARKETPLACE_FEES` | Pay `LedgerEntry` | Vertical-order take; not clinic commission; not Gate D | measured |
| `marketplace.refundsSettledMinor` / `…Count` | SETTLED refunds with `settledAt` in window | Pay `Refund` | Patient/deposit refunds; not SaaS credit notes | measured |
| `marketplace.settlementLiabilityPayableMinor` | Open net credits − debits on `PAYABLE:*` | Pay `LedgerEntry` | **Snapshot** liability to clinics/partners; vertical payout cadence NEEDS_HUMAN | measured |
| `marketplace.settlementUnmatchedMinor` / `…Count` | `PspSettlementLine` where `matched=false` | Settlement import | Awaiting reconciliation; not cash balance | measured |
| `orgs.partnerLive` / `orgs.partnerInOnboarding` / `orgs.wentLiveInPeriod` / `orgs.partnerLive.<kind>` | PartnerConnection by status / `liveAt` / kind | `PartnerConnection` | Connectivity ≠ paid subscription | measured |
| `orgs.identityActive` | MasterOrganization not MERGED/CLOSED | Identity registry | May exist without LIVE partner link | measured |
| `business.commissionClaimsMinor` | CONFIRMED/BILLED claims with `confirmedAt` in window | `CommissionClaim` | Do **not** add to GBV or subscription MRR | measured |
| `subscription.cashSaasMinor` | credits − debits on accounts `SAAS:*` containing `:SALES` in window | Pay `LedgerEntry` | Cash collected only; not contracted/recognized MRR; Gate D separate | measured / `cash` |
| `subscription.mrrMinor` / `subscription.arrMinor` | When projection ON: Σ(orgCount × monthly-equivalent active catalogue price) for Pharmacy+Lab in market; ARR = 12×MRR. When OFF: unavailable | `ProductPlansClient` overview (`organisations` × `prices`) | **Estimated contracted** only. Seat overage, add-ons, trials, discounts, credits, Clinic tenants excluded. Kill-switch default OFF | estimated / `contracted_estimated` or unavailable |
| `subscription.mrrByVertical.<product>.<edition>` | Per-line slice of estimated contracted MRR | Same | Same limitations | estimated |
| `subscription.mrrRecognizedMinor` | — | Clinic PA-05 / `Subscription`×`PlanPrice` (out of process) | `CLINIC_BILLING_SOR_OUT_OF_PROCESS` until signed partner billing-projection read API | unavailable |
| `subscription.activePaidCount` / `trialCount` | — | Product billing status | Overview has org counts by edition only — no paid/trial breakdown | unavailable |
| `subscription.expansionMrrMinor` / `contractionMrrMinor` / `churnedMrrMinor` / `nrrPct` / `grrPct` | — | Cohort snapshots | No subscription warehouse in marketplace — not defensible | unavailable |
| `ops.outboxDead` / `ops.flagRequestsPending` | Shared ops health counts | Outbox / flag requests | Not money | measured |

### Double-counting rule

Marketplace GBV / commission / ledger fees / refunds / settlement liabilities and Business commission claims / subscription MRR (estimated or cash) are **separate product families**. The API never emits a blended `totalRevenue` / `combinedCommerceMinor`. `doubleCountGuard.moneyCrossProductForbidden` stays true; unit tests lock the guard.

## Audit Center (BUILT / FIXTURE_TESTED)

Unified Audit Center over the **existing** `AuditLog` (no second store; integrity seal path unchanged).

| Item | Evidence |
|---|---|
| Scoped search API | `GET /api/v1/admin/internal/control-center/audit-events` — filters `action` / `actor` / `from` / `to`; caller workspace + `allowedMarkets` deny cross-scope |
| Redaction | Allow-list metadata only (`control-center-audit-center.ts`); strips clinical / free-text keys; response fields: actor, action, outcome, route/resource ids, correlation |
| Action naming | Reads `auth.denied.*` (denial audit), `internal.*`, `audit.*`; search itself audited as `internal.audit_center_searched` |
| Classification | Route classified **SHARED** (longest-prefix before GLOBAL `control-center`); lint mirror synced |
| Ops UI | `/control-center/audit` — filters + table; EN+AR i18n |

Helpers/tests: `apps/api/src/ops/control-center-audit-center.ts` + `.unit.spec.ts`. Does **not** flip Gate D, AI, secrets, or live Pay.

## Wave 2 C — patient account administration (BUILT / FIXTURE_TESTED)

Governed expansion of masked support lookup — **no clinical 360**, **no unrestricted PHI**, no AI, no Gate D:

| Surface | Evidence |
|---|---|
| API | `GET admin/internal/control-center/patient-accounts/lookup?ref=` — booking (`kx_bk_`), pharmacy order (`kx_ph_`), payment (`pay_`) or opaque `PatientProfile.id`; rejects phone/email/name/national id |
| Masking | Status, contact presence + masked phone/email, restriction summaries (kind/status/id only), recovery flags, booking/order ref summaries, support-ticket refs; `masked: true`, `clinical: false` |
| Suspension / restore | Documented `needs_domain_api` — case-based reliability conduct / appeal-decision remains the domain path; no direct CC suspend/restore write |
| Ops UI | `/control-center/patient-accounts` (EN+AR); **Marketplace workspace** |
| Authz | `support`, `ops_admin`, `marketplace_super_admin`, `platform_owner` / legacy `super_admin` (break-glass). **Not** `kiorly_support` / `business_super_admin` — Business patient admin is `needs_product_api` |
| Tests | `apps/api/src/ops/control-center-patient-admin.unit.spec.ts` (masking + unauthorized / Business denial) |

Audit action: `internal.patient_account_lookup`.

## Unified Business Calendar (R11-21 — BUILT / FIXTURE_TESTED)

Orchestration read model over existing SoRs. **No second calendar table.** Flag `CONTROL_CENTER_BUSINESS_CALENDAR_ENABLED` defaults **OFF** (`403 FEATURE_DISABLED`). Window is bounded (day/week/month/agenda in a requested IANA timezone). Invalid or omitted filters never expand past the assignment allow-list. Unavailable or disabled sources report `UNAVAILABLE` / `DISABLED` with `eventCount: null` (never empty-as-zero).

| Source | Read |
|---|---|
| Sales demos / provider follow-ups | `GrowthProviderProspect.demoAt` / `followUpAt` when CRM flag is on |
| Onboarding | CS `ONBOARDING` tasks when CS is on; ProviderOpsCase SLA due |
| Migration milestones | Migration Hub `listJobs` current stage at `updatedAt`. Unconfigured or unreachable hub ⇒ **UNAVAILABLE**. Jobs with no resolvable organisation market are omitted. IdP migration jobs are a different SoR. |
| Trial / renewal | CS-recorded dates plus signed product billing `trialEndsAt` / `renewalAt` |
| Contract expiry | `RaAgreement.effectiveTo`, travel supplier `validTo` (operational only) |
| Package / price / discount windows | Plan price proposal `effectiveFrom`; sponsored promotions and campaigns |
| CMS publication | `scheduledPublishAt` / `expiresAt` when CMS publish is on |
| Credential expiry | `IdentityCredential.expiresAt` |
| Support SLA | Derived `supportDueAt` (tickets have no stored deadline) |
| Scheduled reports | Reporting Center schedules when reporting is on |
| Access reviews | Open campaign `dueAt` |
| Privileged assignment expiry | JIT `expiresAt` and seat `effectiveUntil` |

Classification: **SHARED** (`admin/internal/control-center/calendar`). Ops UI `/control-center/calendar` (EN+AR). Residual: Migration Hub is UNAVAILABLE until `KX_MIGRATION_HUB_BASE_URL` and `KX_MIGRATION_HUB_SERVICE_TOKEN` are set; any source whose programme flag is OFF stays DISABLED rather than OK/zero. Hub is not deployed on kx-test.

## Unified Reporting Center + Secure Export (ENT-03 / ENT-04 — BUILT / FIXTURE_TESTED)

Reusable administrative reporting and hardened secure exports over **existing** SoRs — **no warehouse**. Flag `CONTROL_CENTER_REPORTING_ENABLED` defaults **OFF** (`403 FEATURE_DISABLED`).

### ENT-03 — Reporting Center

| Item | Evidence |
|---|---|
| Domains | `executive`, `marketplace`, `business`, `finance`, `subscription`, `cs`, `provider_registry`, `adoption`, `retention`, `marketing`, `support`, `compliance`, `ops`, `identity_security`, `audit`, `country`, `vertical`. `provider_registry` is the dedicated Provider 360 export policy; reporting request, approval, revoke, and download refuse that domain (`PROVIDER_EXPORT_ROUTE_REQUIRED`) so organisation-scope and offboarding rechecks cannot be skipped |
| Filtering / grouping | `GET …/reporting/run?domain=&market=&product=&vertical=&groupBy=&period=` |
| Saved views | `GET\|POST …/reporting/saved` (filters + authorized columns; optional share) |
| Scheduled reports | `GET\|POST …/reporting/schedules`; `POST …/schedules/run-due` (async). Auth revalidated on run and before delivery |
| Generation status | `IDLE` / `QUEUED` / `RUNNING` / `READY` / `FAILED` / `REVOKED` / `EXPIRED` on schedule rows |
| Authorized sharing | `ControlCenterReportShare`; revoked on offboard / assignment revoke |
| Auth revalidation | `revalidateReportAuth` at run, scheduled delivery, and download. When structured assignments are attached, one effective assignment must carry the domain role and workspace; markets come only from those authorizing assignments. A finance seat in EG plus a support seat in SA cannot read or export the SA subscription report. |
| Market scope | An omitted market queries every market authorized for that report domain by the assignments that independently allow the domain. It does not default to EG and does not union countries from unrelated seats. Rows with a missing or out-of-scope market are dropped. An empty authorized set returns no rows. |
| Assignment revoke | Offboard / seat end calls `revokeDisclosureForPrincipal` — schedules + shares + ready exports stop disclosing |
| Classification | Route **SHARED** (`admin/internal/control-center/reporting`); per-domain workspace checked in service |
| Ops UI | `/control-center/reporting` (EN+AR) |

### ENT-04 — Secure Export framework depth

Extends `control-center-export-ttl.ts` (4h TTL, signed download, size-class audit):

| Capability | Detail |
|---|---|
| Request | `POST …/reporting/exports` — authorized rows/columns, resource scope snapshot, sensitivity |
| Approval | FINANCIAL / SENSITIVE domains → `PENDING_APPROVAL` (second person; self-approve refused) |
| Async gen | In-process queue → `GENERATING` → `READY`; body in process-local artifact registry |
| Download auth | `GET …/exports/:id/download?token=` — token + fresh `revalidateReportAuth` + market subset check |
| Expiry / revoke / retention | TTL hours; `POST …/exports/:id/revoke` drops artifact; retention metadata 24h; offboard revokes actor artifacts |
| Leakage guards | Cross-tenant/country/product via scope + reauth; clinical columns denylist; formula-injection `csvCell`; post-offboard deny |
| Audit | `internal.export_requested` / `_approved` / `_generated` / `_download` / `_revoked` / `internal.reporting_*` — never CSV/PHI payload |

Helpers/tests: `control-center-reporting.ts`, `control-center-secure-export.ts`, `control-center-reporting.unit.spec.ts`. Migration `20270925010000_control_center_reporting_exports` (additive). Does **not** flip Gate D, AI, secrets, or live Pay.

## Control Center intelligence wire (M-9, 16 Dec 2026) - BUILT / WIRED / FIXTURE_TESTED, all flags OFF

One serial PR connected three already-merged slices (#303, #304, #305). No new app, engine, table or infrastructure, no runtime AI, no money movement. HOSTED UNVERIFIED: every flag is OFF on kx-test and nothing was exercised on a host.

| Slice | API | Ops console | Flag (default OFF) |
|---|---|---|---|
| Executive exception feed (M-2 adapter, `control-center-exception-map.ts`) | `GET admin/internal/control-center/exceptions/feed?feed=&limit=&market=` (`ControlCenterExceptionFeedController`). Classified SHARED (policy stated; leadership seats reach their own feed), domain `reporting`. | Top-N list at the top of `/queues` (`ExceptionTopList`); hidden when OFF, when the role holds no feed, or on error. No nav item of its own. | catalogue flag `control_center.exception_feed_v1`, launch-locked in the flag catalogue (OFF without gate evidence). OFF answers `status: DISABLED` with no items and never reads the board. |
| Unit economics + manual cost lines (`control-center-unit-economics.ts`, `-cost-lines.ts`, `-contribution.ts`) | `admin/internal/control-center/unit-economics/*`: `GET contribution`, `GET cost-lines`, `POST cost-lines`, `PATCH cost-lines/:id`, `POST cost-lines/:id/decision` (`ControlCenterUnitEconomicsController`). Finance route prefix `GLOBAL_FINANCIAL_GOVERNANCE`, classified GLOBAL, domain `finance`. | `/control-center/unit-economics` (Money group, Global workspace). | `CONTROL_CENTER_UNIT_ECONOMICS_ENABLED`; OFF answers 404 before any database access. |
| Provider 360 revenue block (`control-center-provider-revenue.ts`) | No new route: optional `revenue` key on `GET .../providers/:orgRef` (already in the Provider 360 service). | Block under the Provider 360 `commercial` tab (`ProviderRevenueBlock`). | `CONTROL_CENTER_PROVIDER_REVENUE_ENABLED`, on top of `CONTROL_CENTER_PROVIDER_360_ENABLED`. |

**Access (assignment-preserving, fail closed).**
- Exception feed: `@Roles` is the union of the feed roles and the route is SHARED because the feeds are role-scoped by design (a Global classification would lock out the marketplace and business leadership feeds); `buildFeed` then applies the feed role, the regional market check against the caller's seats, and `canSeeQueue` per queue, so counts, ranking and chart labels never reveal a queue the caller cannot open. The facts come from the server-side queue board only (a client body is never a fact source). Read-only and stateless: no lifecycle record, owner, suppression or notification is created; every item states `automaticAction: false`. The lifecycle mutation methods in the adapter are deliberately NOT routed until a durable store exists.
- Unit economics: `@Roles` platform_owner, super_admin, ops_admin, finance for reads and writes. The route is GLOBAL (platform-wide cost), so product supers and Business finance seats (`kiorly_finance`) are refused by the workspace gate, like the Pay rails; they are not offered the page in the console. `FinanceScopeGuard` (route prefix) and the service both require `GLOBAL_FINANCIAL_GOVERNANCE` (read for reads, write for writes). The slice already uses the governance scope (platform-wide money); `BUSINESS_FINANCE` is not used here. Maker and checker must differ; approved lines are immutable and corrected by dated lines; compensation and person-level data are refused.
- Provider 360 revenue: unchanged gate from #305 (Provider 360 scope first, then `BUSINESS_FINANCE` read through one seat covering organisation, tenant, country and vertical; denial omits the key and is audited).
- Ops console mirrors: `OPS_PATH_WORKSPACE`, `roleAccess`, `financeScopes` (`/control-center/unit-economics` needs governance read), `opsNavAudit`. The API stays the authority.

**Honest limits.**
- The contribution view needs measured revenue lines. The revenue feed (signed billing reads and the Pay ledger) is NOT connected in this PR, and a client body is never trusted as revenue, so revenue, contribution and margin are `UNAVAILABLE (REVENUE_FEED_NOT_CONNECTED)` (never zero, never a negative margin). Approved cost totals per currency are shown. Labelled contribution margin, never net profit; currencies are never added or converted (no approved conversion policy).
- NEEDS_FOUNDER: (1) whether PAST_DUE, GRACE and READ_ONLY count as paid MRR (conservative: ACTIVE only; see [CONTROL_CENTER_PROVIDER_REVENUE.md](CONTROL_CENTER_PROVIDER_REVENUE.md)); (2) the exception rule thresholds and feed ownership before `control_center.exception_feed_v1` is enabled; (3) which signed revenue source feeds the contribution view.
- Cost-line writes are not behind an emergency capability gate or step-up: they record accounting inputs and move no money. Revisit when the revenue feed is connected.
- Tests: `control-center-exception-feed.unit.spec.ts`, `control-center-unit-economics-wire.unit.spec.ts`, `control-center-provider-revenue-locales.unit.spec.ts` (API copy equals ops locale, EN and AR), `apps/ops/src/__tests__/control-center-intel-wire.test.tsx`; the three slice specs from #303-#305 are unchanged.

## Follow-ups

- Founder UAT walkthrough with live Cognito holders (pilot/prod pool apply still needs AWS).
- Gate D / live Pay (Scenario F money path) — not flipped by Control Center.
- Drive docs refresh when OAuth available.
- Remaining aggregates (finance dashboards, growth list paths) may still need market filters beyond the P0 surfaces above.
- Commercial simulate (`simulateCommercial`, `control-center-p12.ts`) still estimates commission as `bookings × proposed MRR × bps` — MRR is subscription revenue, not a commission basis. Replace with the existing helpers: take an eligible service amount per booking and the active rule (`calculateMarketplaceCommission` / `mxAmountMinor` with cap for marketplace rules; `computeCommissionMinor` + `resolveRate` for COM-2 org rates) via `commissions-public`, keep `mode: SIMULATED`, and update the A–O harness and the ops page. Tracked in PR #144 (not part of workstream D).
- Finance scopes: when Passport seats migrate off `ops_admin`, drop its `BUSINESS_FINANCE` / `MARKETPLACE_FINANCE` grants together with `LEGACY_BROAD_WORKSPACE_EXCEPTION`; consider a dedicated `marketplace_finance` seat (`admin/commissions/marketplace` is now tagged MARKETPLACE, so it only needs the role and its grant).
- Clinic recognized SaaS MRR/ARR partner read API (signed marketplace route) — see NEEDS_HUMAN CC-EXEC-BILLING-1; until then `subscription.mrrRecognizedMinor` stays unavailable.
- Founder enable `CONTROL_CENTER_EXEC_BILLING_PROJECTION_ENABLED=true` on kx-test after reviewing Pharmacy/Lab estimated contracted figures.
- Founder enable `CONTROL_CENTER_EXEC_INTELLIGENCE_ENABLED=true` on kx-test after reviewing chargeback / pharmacy fulfillment / support SLA / trend figures (FIN-02).
- OpenAPI + admin route inventory include `executive` and `executive/export.csv` (regenerated with this change).
- Dedicated patient-account suspend/restore domain API (today: `needs_domain_api`).
- Business-scoped patient account admin for `kiorly_support` / Business workspace (`needs_product_api`).

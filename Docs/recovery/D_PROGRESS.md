# Workstream D progress (Security, authorization matrix, session qualification, flag governance)

Branch `recovery/ws-d-security`. Local, isolated tests only (private Docker Postgres, removed after). No deploy, no merge, no gate or flag value written, no founder credentials.

## Deliverables and status
| # | Deliverable | Status | Where |
|---|---|---|---|
| 1 | Role / permission / workspace matrix, generated from the LIVE route table | DONE (guard layer) | `apps/api/test/recovery-authz/authz-matrix.int.spec.ts`; published `D_AUTHZ_MATRIX.csv` / `.md` |
| 2 | Security regression tests, VERIFIED separated from code review | DONE | `security-regression.int.spec.ts`; `defects/D.md` |
| 3 | Effective flag inventory (computed) | DONE (code scenarios; real env values UNVERIFIED) | `tools/flag-inventory/generate.mjs`; `D_FLAG_INVENTORY.{md,csv,json}`, `D_ENV_FLAGS.csv` |
| 4 | Auth / session qualification plan + local tests | DONE (API side); live IdP UNVERIFIED | `session-qualification.int.spec.ts`; `D_SESSION_QUALIFICATION_PLAN.md` |
| 5 | Synthetic accounts only | yes | all tokens signed by the test harness JWKS |

## Matrix size (actual, not claimed exhaustive)
**1608 non-public route handlers x 44 identities = 70,752 guard decisions** (real `JwtAuthGuard` + `FinanceScopeGuard`, no handler run). 103 routes were found to demand a fresh MFA step-up for at least one identity (stale-token second pass). 13 generated invariants (INV-1..13) assert the contract; 68 tests in total across the four spec files.

Identities (44): anonymous, patient; all 24 real `INTERNAL_ROLES` as flat roles; structured-seat identities (support EG, support SA-only asking EG and SA, sales EG, multi-assignment sales-EG + support-SA asking EG and SA, business super EG, marketplace super SA-only asking EG, vertical-restricted, org-restricted, unknown custom role, expired/offboarded, revoked, empty claim with flat owner, invalid claim with flat owner, flat owner overridden by a structured support seat); two mixed-family tokens.

### Requested role -> what exists (no production role was invented)
Platform Owner = `platform_owner` (and legacy `super_admin`); Global Admin = no distinct role (`platform_owner`); Marketplace Super Admin = `marketplace_super_admin`; Business Super Admin = `business_super_admin`; Security Admin = none (break-glass/JIT of `platform_owner`; no JWT role); Identity Admin = `identity_provider_steward`, `identity_org_steward`, `identity_workforce_steward`; Finance Manager/Reviewer = `finance`, `kiorly_finance` (finance scopes are per-route in `finance-scopes.ts`); Marketplace/Business Ops = `ops_admin`, `kiorly_ops`, `kiorly_admin`; Marketing / Content Editor = `marketing`, `kiorly_marketing`, `growth_admin`; Content Publisher = `legal`/`kiorly_legal` (CMS approve/publish); Commercial Manager/Approver = `pricing_publisher`, `kiorly_marketing`, `kiorly_admin`; Sales Manager/Employee = `sales`, `kiorly_sales`; Customer Success Manager/Employee = `support`/`kiorly_support` + `sales`/`kiorly_sales` (capability checked inside the CS service, no own role); Support = `support`, `kiorly_support`; Compliance = `legal`, `kiorly_legal`; Auditor = none (audit reads sit with `legal`/supers); restricted country/product/vertical/org employees = structured seats of the roles above (`kx_role_assignments`); multiple-assignment employee = seat identity above; custom role = unknown role in a seat (gets nothing) and the governed custom-role flow (enterprise-ops access, not exercised); offboarded / expired JIT = expired or revoked seat, expired/revoked JIT grant rows.

## Coverage against the brief (what was and was not tested)
| Dimension | Tested here | Not tested here |
|---|---|---|
| Routes (authorized / unauthorized role, workspace, country) | all 1608 handlers x 44 identities at the guard | handler-internal checks |
| Country, product, organization, resource | country + workspace at the guard for every route; resource-id manipulation on support tickets (cross-product, cross-country by id and list) | organization / facility / vertical row filters inside services (guard matrix shows seats of those shapes gain nothing extra; the row filters themselves are covered by the existing `control-center-*abac*` and `*tuple-isolation*` suites, re-run green) |
| Search, counts, filters, aggregates | support-ticket list and by-id isolation; executive overview observation (`hr`/`legal` see 54/54 metrics, D-06) | other search / aggregate endpoints |
| Exports / downloads | executive CSV (stewards fixed), reporting download refusals, unknown-id download | export contents for a populated export (no fixture; reporting is OFF by default) |
| Mutations / approvals | mutating routes in the matrix (e.g. marketing 25, sales 0 allowed mutations); flag writes, step-up, two-console isolation; approval replay and two-person rule referenced from the existing plan-price suite | maker-checker for every approval family |
| MFA / step-up | decorated routes (103 found), freshness window boundaries | live IdP MFA |
| Scheduled jobs | NOT TESTED (jobs run without a principal; `JOBS_ENABLED=false` locally) | needs a job-level audit |
| Upload | DAM refused with the feature off | upload content tests with the feature on and ClamAV: UNVERIFIED (CMS_PUBLISH_ENABLED default off; fail-closed malware mode is in the code) |
| Cache leakage | header observation only (D-09) | CDN policy |

## Fixes shipped (4, with red-then-green proof)
D-01 and D-02 guard (assignment-preserving country and workspace), D-03 logout-token confusion, D-04 identity stewards and executive routes. See `defects/D.md`.

## Verification run
- New: `recovery-authz/*` 68/68 pass (private Postgres 17 container, separate databases).
- Reverted the three source files: 6 of the new tests fail; restored: all pass.
- Existing suites touching the guard, role tables and flags re-run green after the changes (unit `src/auth` 199/199; integration batches listed in the PR).
- Flag inventory generator is read-only and reproducible: `node tools/flag-inventory/generate.mjs` (Node >= 22.18).

## Unverified / blocked (summary)
Real effective flag values per environment (need `GET admin/flags`); live Cognito/Keycloak/Passport behavior; CDN caching; scheduled-job authorization; DAM upload with the feature on; per-export content ABAC with data; founder decisions D-05, D-06, D-11.

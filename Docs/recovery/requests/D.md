# Requests from workstream D to other workstreams / the founder

No request blocks D. These need an owner.

## To the founder (decisions, not applied)
1. **Dead allow-list entries (D-05, 78 entries, `D_DEAD_ALLOWLIST_ENTRIES.json`).** Decide per role whether to widen the route's workspace (e.g. make `executive`, `markets`, SEO settings, staff directory SHARED or Business-visible) or to drop the entry. Until then `marketing`, `kiorly_marketing`, `sales`, `kiorly_hr` and the Business department roles see modules that always answer 403.
2. **Executive Intelligence audience (D-06).** Should `hr` and `legal` (global seats) receive marketplace and business money KPIs and the CSV export? Today they do. Options: restrict EXEC slices by department, or keep and record the decision.
3. **Migration Hub flag ownership (D-11).** Move `kiorly-migration-hub` to the Business console?
4. **Money-path flags default ON (D-10).** Confirm, per environment, that OFF rows exist for `instapay`, `fawry`, `card_payments`, deposits, sponsored listings, commission settlement (run `GET /api/v1/admin/flags` on kx-test and attach the output).
5. **i18n fr/es launch gate.** Left LAUNCH_LOCKED. Needs a founder-recorded gate (MFA step-up) before any value; not touched here.
6. Live IdP qualification (see `D_SESSION_QUALIFICATION_PLAN.md`): Cognito privileged pool MFA UAT remains BLOCKED_FOUNDER.

## To workstream A / C (functional)
- The role console modules for `marketing`, `kiorly_marketing`, `kiorly_hr`, `sales` return 403 on routes the role table lists (D-05). If the UI hides modules from the role table, those modules appear but fail; prefer hiding by the matrix result (`D_AUTHZ_MATRIX.csv`).

## To the owner of the route inventory
- Regenerate `CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json`: 24 live `admin/`/`identity/` handlers have no row, and 60 `ops/*` handlers sit outside the administrative classification (D-07, D-08).

## To platform / infra
- Confirm the CloudFront / proxy policy never caches `/api/v1/admin/*` and `/api/v1/identity/*` (D-09); consider `Cache-Control: no-store` + `Vary: Authorization` globally for authenticated surfaces.

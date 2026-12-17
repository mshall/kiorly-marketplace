# Workstream F defects and honest limits (17 Dec 2026)

Evidence labels: BUILT, FIXTURE_TESTED, UNVERIFIED, UNAVAILABLE.

| Id | Finding | Evidence | Owner |
|---|---|---|---|
| F-01 | `/control-center/permissions` is tagged workspace `global` in `apps/ops/src/lib/workspaces.ts`, so a Marketplace-only seat such as Marketing sees "No access" for the page that is documented as open to every console role (`roleAccess` ALL, API `admin/internal/me` shared). Found while capturing screenshots. The Help article keeps workspace `any`. | observed in the console, FIXTURE_TESTED capture | E / D |
| F-02 | Provider 360: every tab except Overview and Activity renders the API payload as formatted JSON, not a designed screen. The article says so. | read from `ControlCenterProvider360Page.tsx` | E |
| F-03 | Discounts and offers have an API (`admin/kiorly-offers`, maker-checker) but no console screen. The commercial article says so and `Discounts` in the hub only links. | read from code | product |
| F-04 | Custom roles: help visibility for a custom role is FIXTURE_TESTED with synthetic seats (narrowing, suspended, multiple seats). Passport issuing custom-role assignments in real tokens is UNVERIFIED. | `help.unit.spec.ts` | D / Passport |
| F-05 | Contextual help link matches the article's exact route pattern. Sub-tabs of `/pay-control/*` have no link; the payment article is bound to `/payments-connection`. | read from `HelpService.context` | F follow-up |
| F-06 | Coverage is 12 of 78 user-facing features (15.4%). 66 features are listed as `planned` in `Docs/help/feature-map.json` and counted against coverage. | `Docs/help/COVERAGE.md` | F next wave |
| F-07 | ar, fr and es are MACHINE_DRAFT for all 25 articles, none reviewed by a person. Financial, security and legal topics carry `humanReviewRequired`. | article metas | native reviewers (not engaged) |
| F-08 | Help is served under `admin/internal/*`, so the Control Center shell kill switch (`CONTROL_CENTER_ENABLED=false`) also hides Help. | read from `control-center-shell-paths.ts` | by design, noted |
| F-09 | The payment connection screen shows the API's own public base URL as the webhook origin. In the capture it is `http://localhost:4000` (local stack). Workstream A reports a legacy host on the Test deployment (their R1/R2). The article tells readers to copy what the screen shows and compare it with what the provider has registered. | screenshot, A requests | A |
| F-10 | Hosted screenshot capture and hosted acceptance runs are not done (UNAVAILABLE here). Six scenarios are skeletons: HELP-CMS-001, COM-001, IDP-001, FLG-001, RPT-001, PROV-002. | `Docs/help/scenarios` | later wave |
| F-11 | Environment, not product: `node_modules` here predates `vendor/kiorly-contracts-1.91.0.tgz` (missing `i18n` export), so existing content-i18n unit specs cannot run in this checkout; integration specs ran with a jest `moduleNameMapper` to the extracted vendored package. | local runs | maintainers (`npm ci`) |

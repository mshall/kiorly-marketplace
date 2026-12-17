# Release gates

Generated from `tools/qualify/gates.json` by `score.mjs --write`. Every gate is mandatory. A gate is MET only with evidence bound to the deployed build; absent evidence is UNVERIFIED and counts as not met. Averages never override a failed gate.

> **Preserved 60 gates:** the previously preserved set of 60 release gates was **not found** in kiorly-marketplace, kiorly-workspace or sibling worktrees (searched 17 Dec 2026). The 42 gates below are a Workstream G replacement set; merge with the originals when the source is located. Nothing was dropped on purpose.

> **Evidence labels:** NOT_STARTED, IN_PROGRESS, BUILT, FIXTURE_TESTED, INTEGRATION_TESTED, LOCAL_E2E_TESTED, CI_VERIFIED, DEPLOYED_TEST, ENABLED_TEST, SIGNED_IN_VERIFIED, BUSINESS_JOURNEY_VERIFIED, PILOT_VERIFIED, PRODUCTION_QUALIFIED, BLOCKED_FOUNDER, BLOCKED_EXTERNAL.

**Current verdict: NOT_QUALIFIED** (4/42 met).

| Gate | Dimension | Requirement | Check | Now | Detail |
|---|---|---|---|---|---|
| RG-01 | operational_readiness | The deployed Test build equals the release commit under test (no newer-release claim against an older deployment). | deployment-match | NOT MET | DEPLOYMENT_OLDER_THAN_RELEASE; deployed 148a63fb vs release 60bce35c |
| RG-02 | operational_readiness | Deployed build identity is verifiable (build id marker) and recorded in a deployment record before every run. | deployment-recorded | MET | record dep-148a63fbb0c9-20261216T2348 |
| RG-03 | operational_readiness | API commit, image digest and migration state are recorded for the deployment (authenticated or ops endpoint). | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-04 | branding | Canonical API host for the environment resolves, has valid TLS and answers health. | case:BRAND-AT01 | NOT MET | BRAND-AT01: NOT_STARTED |
| RG-05 | branding | No legacy hostname or brand string in any rendered admin route (authenticated crawl, all workspaces). | case:BRAND-AT04 | NOT MET | BRAND-AT04: DEPLOYED_TEST |
| RG-06 | operational_readiness | TLS certificate valid for at least 14 days on every canonical host. | tls-valid | NOT MET | not valid/absent: canonical-api |
| RG-07 | security | OIDC discovery, JWKS and redirect URIs use canonical hosts and PKCE S256. | case:BRAND-AT10 | NOT MET | BRAND-AT10: DEPLOYED_TEST |
| RG-08 | architecture | All 150 canonical case definitions are present with unmodified definition hashes. | manifest-integrity | MET | 150 canonical, 0 hash mismatches |
| RG-09 | production_qualification | No case is counted PASS without a ledger entry bound to the tested build. | ledger-integrity | MET | 6 entries, 0 unbound PASS |
| RG-10 | functional | Canonical A-Z (26): all PASS. | suite:AZ | NOT MET | 0/26 PASS |
| RG-11 | security | Identity Provider IDP-A..L (12): all PASS. | suite:IDP | NOT MET | 0/12 PASS |
| RG-12 | security | Keycloak K01-K20 (20): all PASS. | suite:K | NOT MET | 0/20 PASS |
| RG-13 | functional | CMS-AT (12): all PASS. | suite:CMS-AT | NOT MET | 0/12 PASS |
| RG-14 | functional | COM-AT commercial (18): all PASS. | suite:COM-AT | NOT MET | 0/18 PASS |
| RG-15 | integration | PROV-AT provider registry (16): all PASS. | suite:PROV-AT | NOT MET | 0/16 PASS |
| RG-16 | business_value | BIZ-AT business integration (30): all PASS. | suite:BIZ-AT | NOT MET | 0/30 PASS |
| RG-17 | business_value | VALUE-AT business value (16): all PASS. | suite:VALUE-AT | NOT MET | 0/16 PASS |
| RG-18 | branding | Branding acceptance BRAND-AT (10): all PASS. | suite:BRAND-AT | NOT MET | 0/10 PASS |
| RG-19 | documentation | User Guide acceptance GUIDE-AT (25): all PASS. | suite:GUIDE-AT | NOT MET | 0/25 PASS |
| RG-20 | functional | 43 supplementary strategic scenarios loaded from source and all PASS. | strategic | NOT MET | 0/43 loaded (NOT_FOUND_IN_REPOS) |
| RG-21 | functional | The 7 preserved regression cases still hold on the release build. | regressions | NOT MET | 0/7 PASS (historic fixture evidence is not release evidence) |
| RG-22 | security | Runtime flag state in Test matches the approved flag register; nothing enabled outside it. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-23 | financial_integrity | Live money (Gate D) and live PSP are OFF; sandbox only, proven by effective flags and provider mode. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-24 | financial_integrity | Ledger, settlement and refund reconciliation show zero unexplained variance on synthetic data. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-25 | security | Authorization negative matrix passes: every role denied on every out-of-scope route, resource and asset; no cross-tenant or cross-country read. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-26 | security | No real credential, secret or PHI in the repo, Test data, guide, screenshots or logs. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-27 | security | Audit log records every privileged action and denial exercised in qualification. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-28 | localization | ar, en, fr and es coverage is 100% on all mandatory screens; no untranslated key. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-29 | localization | Arabic RTL workflows have functional parity with English (VALUE-AT12). | case:VALUE-AT12 | NOT MET | VALUE-AT12: NOT_STARTED |
| RG-30 | accessibility | WCAG 2.2 AA: zero critical or serious findings on mandatory screens in all four languages. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-31 | performance | Declared performance and concurrency budgets met on the deployed build. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-32 | reliability | Core patient and healthcare operations survive an isolated Control Center outage (VALUE-AT15) and downstream failure (VALUE-AT14). | cases:VALUE-AT14,VALUE-AT15 | NOT MET | VALUE-AT14: NOT_STARTED; VALUE-AT15: NOT_STARTED |
| RG-33 | operational_readiness | Rollback and restore rehearsed on Test with recorded result. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-34 | operational_readiness | Monitoring and alerting exist for the Control Center and integrations, with a tested alert. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-35 | operational_readiness | CI is green on the release commit for all required checks. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-36 | production_qualification | No open P0 or P1 defect in Docs/recovery/defects/*.md. | defects-clear | NOT MET | 2 open P0/P1 lines in defects/*.md |
| RG-37 | functional | Feature inventory coverage: every inventoried feature has a qualification row and none is NOT_STARTED. | matrix-coverage | NOT MET | feature inventory not available |
| RG-38 | documentation | Help Center coverage is 100% of inventoried workspaces, routes and actions, or documented exemptions. | manual | NOT MET | UNVERIFIED: no evidence recorded |
| RG-39 | production_qualification | No case or gate is BLOCKED_FOUNDER or BLOCKED_EXTERNAL. | no-blocked | MET | 0 blocked cases |
| RG-40 | production_qualification | Pilot evidence exists (PILOT_VERIFIED) before any PRODUCTION_QUALIFIED claim. | pilot | NOT MET | 0/192 at PILOT_VERIFIED or above |
| RG-41 | data | Data correctness: dashboards reconcile to source records on synthetic data (VALUE-AT10, AZ-G). | cases:VALUE-AT10,G | NOT MET | VALUE-AT10: NOT_STARTED; G: NOT_STARTED |
| RG-42 | ui | UI quality review passed on every mandatory screen at desktop and mobile widths with no overflow, clipping or dead controls. | manual | NOT MET | UNVERIFIED: no evidence recorded |

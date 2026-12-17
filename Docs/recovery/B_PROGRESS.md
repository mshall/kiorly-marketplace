# Workstream B progress (feature inventory, crawl, defect discovery)

Status: DONE for the local wave. Hosted authenticated crawl waits for synthetic accounts (requests/B.md B-R1).

| Task | State | Where |
|---|---|---|
| Feature inventory generator (static, from real source) | BUILT, re-runnable: `node tools/feature-inventory/generate.mjs` | `tools/feature-inventory/`, output `Docs/recovery/feature-inventory.json` |
| Authenticated crawl harness | BUILT, FIXTURE_TESTED locally, 24 roles run | `apps/ops/e2e/recovery/`, `tools/feature-inventory/local/` (stack.sh, synthetic loopback issuer) |
| Crawl analysis | BUILT | `node tools/feature-inventory/analyze-crawl.mjs`, `Docs/recovery/evidence/B/crawl-summary.json` |
| Hosted unauthenticated probe + bundle grep | RUN once | `tools/feature-inventory/probe-hosted.mjs`, `evidence/B/hosted-unauth-probe.json` |
| Defect register | 21 entries | `Docs/recovery/defects/B.md` |

Re-run: `KXB_RUN_DIR=<dir> tools/feature-inventory/local/stack.sh up`, then `cd apps/ops && npx playwright test -c e2e/recovery/playwright.recovery.config.ts` (RECOVERY_ROLES, RECOVERY_MAX_ROUTES, RECOVERY_WORKERS optional), then analyze-crawl. The harness refuses non-loopback targets.

Unverified: hosted flag state and data, Passport/MFA flows, Clinic/Pharmacy/Lab upstream panels (not running locally), mutations (the crawl is read-only: tab and nav clicks only), fr/es locales (flags off), RTL, mobile viewport.

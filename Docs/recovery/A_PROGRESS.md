# Workstream A progress (naming, canonical URLs, payment integrations)

Branch `recovery/ws-a-naming`. Evidence labels: BUILT, FIXTURE_TESTED, UNVERIFIED, BLOCKED.

| Task | State | Evidence |
|---|---|---|
| 1 Reproduce and root-cause the legacy webhook URL | Done: UI `PaymentsConnectionPage` <- `GET /admin/payments/connection-check` <- `PayConnectionService.check` <- `cfg().publicBaseUrl` <- env `PUBLIC_BASE_URL` <- `@registry` placeholder in `kx-test.env.template` <- registry service `kiorex.api`. Fixed in the API (canonical display). Registry source and DNS are requests R1/R2 | FIXTURE_TESTED |
| 1b Canonical host reachability | `api.test.kiorly.com` does not resolve (no DNS/cert/ingress); `api.test.kiorex.com` and `admin.test.kiorly.com/api` answer 200. Exact infra change written (R1) | OBSERVED 17 Dec 2026; fix BLOCKED on infra |
| 2 All adapters, central URL registry | paymob, fawry, stripe, card/instapay/kiorex_pay (HTTP gateway), bank_ipn (no URLs), fake sandbox, Kashier (orchestration), synthetic: all build webhook / return / success / cancel from `pay-url-registry.ts`; Kashier config URLs validated; redirect allow-list includes registered hosts | FIXTURE_TESTED (unit, per environment x provider) |
| 3 Safe webhook migration | Route is host-independent: same handler on both hosts, no redirect, signature unchanged. Tests: valid signed sandbox fixture, invalid / missing signature on both hosts, replay and cross-host dedupe, idempotent capture, wrong amount; wrong merchant / order / currency covered by existing `pay-real-psp.int.spec.ts` (67 pay integration tests green); additive `kiorly_pay` alias | FIXTURE_TESTED (integration, private Postgres, removed) |
| 4 Integration UX states | API `state` + `stateEvidence`, ops badge, evidence, routing status, legacy aliases, copy action (en, ar, fr, es) | FIXTURE_TESTED (vitest, axe) |
| 5 Naming inventory | `scripts/naming-inventory.mjs` -> `Docs/recovery/naming-inventory.json` + `NAMING_INVENTORY.md`; user-visible and canonical-URL occurrences fixed | BUILT |
| 6 Branding gate | `scripts/naming-gate.mjs`, `scripts/naming-allowlist.json`, `apps/api/src/naming-gate.unit.spec.ts`, `npm run lint:naming` in root lint | FIXTURE_TESTED |
| 7 Defects / requests | `defects/A.md`, `requests/A.md` | done |

Not verified: any real PSP sandbox call (no credentials by rule), the deployed environment after this change, ops screen on admin.test.kiorly.com, DNS for the canonical host.

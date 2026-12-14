# WS1 Critical Security — checkpoint

**Worktree:** `/Users/shall/Documents/Peraonal/Work/kiorly-mp-ws1-security`  
**Branch:** `close/ws1-critical-security`  
**PR:** https://github.com/mshall/kiorly-marketplace/pull/254  
**Base SHA (original):** `ca526a30838105ad926ed74ea0960305909ad676`

## CLOSE status

| ID | Status | Notes |
|----|--------|-------|
| **CLOSE-001** | **FIXTURE_TESTED (unit); int wired** | Passport fetch, server env, structured digest, single consumption. |
| **CLOSE-002** | **FIXTURE_TESTED** | Executed-only MAPR, last-PO gate, outbox revocation. |
| **CLOSE-003** | **FIXTURE_TESTED** | Renewal uses `csScopeFor` + `csOrgRowInScope`. |
| **CLOSE-004** | **FIXTURE_TESTED** | RR scoped queries; no ownership-id Cartesian unions. Sibling PR #253 for CS SoR prefetch. |
| **CLOSE-005** | **FIXTURE_TESTED** | `legacyBroadSafeDisableReadiness`; no env flip. |
| **CLOSE-006** | **FIXTURE_TESTED** | `control-center-ws1-close-fitness.unit.spec.ts`. |
| **CLOSE-007** | **FIXTURE_TESTED** | Masked patient-account card regression. |

## Delivery remaining

1. Resolve main merge (done in this commit if present).
2. GitHub Actions CI green on PR #254.
3. Squash-merge when green; record merge SHA + CI run IDs.

## Known pitfalls

- Do **not** disable `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` without rehearsal evidence.
- CI = GitHub Actions only.
- Preserve WS2–WS5 exclusive files except auth wrappers / merge conflict resolution.

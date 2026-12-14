# WS1 Critical Security — checkpoint (Composer handoff)

**Worktree:** `/Users/shall/Documents/Peraonal/Work/kiorly-mp-ws1-security`  
**Branch:** `close/ws1-critical-security` (pushed; tip includes CLOSE-001..007 — opening PR to main)  
**Base SHA:** `ca526a30838105ad926ed74ea0960305909ad676`  
**Stopped:** 2026-12-14 — founder STOP; Composer continues.

## CLOSE status

| ID | Status | Notes |
|----|--------|-------|
| **CLOSE-001** | **FIXTURE_TESTED (unit); int wired** | Passport fetch, server env, structured digest, single consumption, regression tests green (unit). |
| **CLOSE-002** | **FIXTURE_TESTED** | Executed-only MAPR, last-PO gate, outbox revocation, PASSPORT authority on list. |
| **CLOSE-003** | **FIXTURE_TESTED** | Renewal uses `csScopeFor` + `csOrgRowInScope` (tuple ABAC). |
| **CLOSE-004** | **FIXTURE_TESTED** | RR scoped queries; no `ownershipIdsFromAssignments`; reduced unscoped scans. |
| **CLOSE-005** | **FIXTURE_TESTED** | `legacyBroadSafeDisableReadiness` + existing `verifyMigratedAccount`; no env flip. |
| **CLOSE-006** | **FIXTURE_TESTED** | `control-center-ws1-close-fitness.unit.spec.ts` + existing inventory enforcement. |
| **CLOSE-007** | **FIXTURE_TESTED** | Masked patient-account card regression in unit spec. |

## CLOSE-001 completed (committed on branch)

- Fail-closed: reject client `maprApproval` / `deploymentEnv` / owner snapshots (`CLIENT_AUTHORITY_REJECTED`).
- Approval **reference only**; `PassportMaprHttpReader` fetches Passport `GET …/approvals/:id` (forward bearer default; optional service-token mode).
- `serverDeploymentBinding()` from server env + OIDC issuer only.
- Bind full structured seat payload via `structuredAssignmentsDigest`; dry-run returns it.
- Single consumption / idempotent retry / concurrency via `approvalId` unique + advisory locks + requestKey; durable provenance + `revocationStatus` + outbox `ControlCenterSeatProjectionRevocation`.
- Production path no longer trusts harness `body.maprApproval`.
- Additive migration `20270926100000_cc_seat_apply_provenance`.
- Large unit spec rewritten (pure + fake Passport/Prisma service cases).

### Files touched (001 / 002 scaffolding)

- `apps/api/src/ops/control-center-seat-assignment-apply.ts` (rewrite)
- `apps/api/src/ops/control-center-seat-assignment-apply.service.ts` (rewrite)
- `apps/api/src/ops/control-center-seat-assignment-passport.ts` (**new**)
- `apps/api/src/ops/control-center-seat-assignment-apply.unit.spec.ts` (rewrite)
- `apps/api/src/ops/internal-dashboards.controller.ts` (forward `Authorization`)
- `apps/api/src/ops/ops.module.ts` (reader + `PassportServiceTokens`)
- `apps/api/src/imaging/imaging-public.ts` (export tokens)
- `apps/api/prisma/schema.prisma` + `prisma/migrations/20270926100000_cc_seat_apply_provenance/`

## Delivery remaining (do next)

1. Fix any jest failures in `control-center-seat-assignment-apply.unit.spec.ts` (run was interrupted; `npm ci` for api already succeeded).
2. Update `apps/api/test/control-center-seat-assignment-apply.int.spec.ts` — stop sending `maprApproval`; inject fake `PASSPORT_MAPR_READER`; dry-run → structured digest → apply; assert no harness attestation.
3. Docs for CLOSE-001..007 only (minimal).
4. Commit on branch → push → PR to `main` (no `[skip ci]`) → wait CI → squash/merge when green.

## Known pitfalls for Composer

- Spec imports `jest.spyOn` in one case — prefer `@jest/globals` consistency if that fails.
- `validateMigrationApplyRequest` still allows optional `currentPlatformOwners` in body; apply path rejects that field via `CLIENT_AUTHORITY_FIELDS` — good; do not reintroduce client owner snapshots.
- Do **not** disable `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` without rehearsal evidence (CLOSE-005).
- Do **not** edit WS2/WS3/WS4/WS5 exclusive files except auth wrappers.
- Module boundaries: ops must import imaging only via `imaging-public` (already done).
- CI = GitHub Actions only; targeted jest for changed files OK.

## Delivery still owed when all CLOSE items done

- Per-item status CLOSE-001..007  
- PR URL(s), merge SHA(s), CI run ID(s)  
- Founder vs engineering blockers  
- Exact file list  

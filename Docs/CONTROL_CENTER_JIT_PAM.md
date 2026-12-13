# Control Center JIT → governed PAM (13 Dec 2026)

**Evidence:** BUILT + FIXTURE_TESTED (`apps/api/src/ops/control-center-jit.unit.spec.ts`, in-memory Prisma fake). Migration `20270923000000_control_center_jit_pam` is additive (new nullable columns + `status` default `ACTIVE` so pre-PAM rows keep working). NOT DEPLOYED. Guard wiring of the scoped resolver is UNVERIFIED (auth-owner handoff below).

Code: `apps/api/src/ops/control-center-jit.ts` (pure rules), `control-center-jit.service.ts` (lifecycle), routes in `internal-dashboards.controller.ts`.

## Lifecycle

| Step | Route (`/api/v1/admin/internal/...`) | Who | Step-up |
|---|---|---|---|
| Request | `POST control-center/jit/requests` (legacy `POST control-center/jit` now files a request too) | any internal role for themselves; platform owner for a verified workforce member | legacy path only |
| Approve | `POST control-center/jit/:id/approve` | platform owner / legacy super_admin; **never the requester, never the grantee** | yes |
| Reject | `POST control-center/jit/:id/reject` `{ note }` | platform owner (not the requester) | yes |
| Cancel | `POST control-center/jit/:id/cancel` | requester or grantee (pending / approved only) | no |
| Activate | `POST control-center/jit/:id/activate` | **grantee only**; TTL starts now | yes |
| Revoke | `POST control-center/jit/:id/revoke` `{ reason }` | platform owner, or the grantee giving it up | yes |
| List | `GET control-center/jit[?status=]` | platform owner: all; others: own rows | no |

Statuses: `PENDING_APPROVAL → APPROVED → ACTIVE → EXPIRED`, plus `REJECTED`, `CANCELLED`, `REVOKED`. A request must be decided within 24 h and an approval activated within 24 h; an active grant lasts 5 min to 8 h (default 60 min). Expiry is server-side: the guard ignores rows past `expiresAt`, the list sweeps open rows to `EXPIRED` (audited `internal.jit_expired`).

**Nothing elevates before activation:** `grantedRoles` stays empty until `ACTIVE`; the requested roles live in `requestedRoles`. This keeps the current guard (which merges `grantedRoles` of any non-revoked, unexpired row) safe without touching it.

## Rules

- **Workforce first:** the grantee must be an `ACTIVE` `InternalStaffMember` with `passportSub = granteeSub` in the brand that owns the roles (`kiorex` for Marketplace roles, `kiorly` for `business_super_admin`). Re-checked at approval and activation.
- **Allow-list only:** `marketplace_super_admin`, `business_super_admin`, `ops_admin`, `finance`, `support`, `growth_admin`. Never `platform_owner` / `super_admin`, patient or clinical roles. A request never mixes Marketplace and Business roles.
- **Scope:** `scope.product` (`marketplace` | `business` | `global`, role-checked), `scope.market` (must be in `allowedMarketsForRoles` — EG for every JIT role today), optional `scope.vertical` and `scope.orgId`. Reason 10–300 chars, optional masked `ticketRef`.
- **Duplicates:** one open request/grant per person per role (`409 JIT_DUPLICATE`).
- **Audit:** `internal.jit_requested|approved|rejected|cancelled|activated|revoked|revoked_all|expired` on `AuditLog` (sealed chain).

## Offboarding

`POST staff/:id/offboard` and `POST staff/:id/reassign` (previous holder) now call `ControlCenterJitService.revokeAllForGrantee` and `AuthSessionService.revokeAllForSub` for the directory row's `passportSub`; counts land in the audit metadata and the response (`jitRevoked`, `sessionsRevoked`). Passport-side seat roles / TOTP / sessions: kiorly-account `POST /api/ops/control-center-seats/{reassign,offboard}`.

## Per-request lookup: admin principals only (auth-owner handoff)

`ControlCenterJitService.resolveJitRoles(sub, tokenRoles, ctx)`:

1. Returns `[]` without a query unless the token already holds an internal Control Center role (`mayCarryJit`) — patient, clinician and partner JWTs never touch the table.
2. Reads `status = 'ACTIVE'` rows only, filters by scope (`grantAppliesTo`: market, workspace, vertical, org — fail closed).
3. Caches per sub in-process for `CONTROL_CENTER_JIT_CACHE_MS` (default 15 s, hard cap 30 s, never past the earliest expiry). The writing instance invalidates immediately; **other instances may keep a revoked grant for up to the cache TTL** — keep the cap low.
4. Fails closed (no JIT) if the table is unreachable.

`jwt-auth.guard.ts` is owned by the fail-closed auth workstream and was **not** changed here. Today it still queries `ControlCenterJitGrant` on every bearer token and merges roles unscoped. Proposed guard change for the owner (replace the inline `findMany` block):

```ts
// inject ControlCenterJitService (exported by OpsModule) instead of reading the table directly
const jitRoles = await this.jit.resolveJitRoles(String(payload.sub), roles, {
  market: marketHdr ?? 'EG',
  workspace: workspaceForApiRoute(routePath) ?? null,
});
if (jitRoles.length) roles = [...new Set([...roles, ...jitRoles])];
```

(`routePath` / `marketHdr` must be computed before the merge; vertical / org context is passed only by services that check org-scoped grants.) Until then: requests and approvals still cannot elevate (empty `grantedRoles`), but active grants apply across workspaces/markets and patient tokens still cost one indexed query.

## Known gaps / follow-ups

- Guard wiring above (auth owner).
- Kiorly-only roles (`kiorly_*`) are deny-by-default in the guard (ADR-062), so a Business staff member cannot reach `jit/:id/activate` until the auth owner adds the JIT routes to the Kiorly allow-list.
- `ControlCenterP12Service.grantJit/revokeJit/listJit/activeJitRoles` are no longer routed; delete them after #136 lands (left in place to avoid a merge conflict).
- Ops UI (`apps/ops/src/pages/ControlCenterJitPage.tsx`) still shows the old grant form; it now files requests. Approve / activate buttons are a UI follow-up.

# Control Center JIT → governed PAM (13 Dec 2026)

**Evidence:** BUILT + FIXTURE_TESTED (`apps/api/src/ops/control-center-jit.unit.spec.ts`, in-memory Prisma fake). Migration `20270923000000_control_center_jit_pam` is additive (new nullable columns + `status` default `ACTIVE` so pre-PAM rows keep working). NOT DEPLOYED. Guard wiring (P0 §9.6, 13 Dec 2026): BUILT + FIXTURE_TESTED (`apps/api/src/auth/jwt-auth.guard.unit.spec.ts`).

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

Statuses: `PENDING_APPROVAL → APPROVED → ACTIVE → EXPIRED`, plus `REJECTED`, `CANCELLED`, `REVOKED`. A request must be decided within 24 h and an approval activated within 24 h; an active grant lasts 5 min to 8 h (default 60 min). Expiry is server-side: the guard reads only `ACTIVE` rows before `expiresAt`, the list sweeps open rows to `EXPIRED` (audited `internal.jit_expired`).

**Expiry notify (R-09, mock path):** the same sweep writes a record-only `OutboxEvent` per grant — type `ControlCenterJitExpired` (and a T-15m stub `ControlCenterJitExpiringSoon` for still-`ACTIVE` grants inside the warning window). Payload is refs + roles only (`delivery: "mock"`); MessagingHub is not called (no live WhatsApp/email). Deduped on `cc:jit:expired|expiring:<grantId>`; registered in `RECORD_ONLY_EVENTS` so the dispatcher no-ops. BUILT + FIXTURE_TESTED (`control-center-jit.unit.spec.ts`).

**Nothing elevates before activation:** `grantedRoles` stays empty until `ACTIVE`; the requested roles live in `requestedRoles`. Defence in depth: the guard also reads only `status = 'ACTIVE'` rows.

## Rules

- **Workforce first:** the grantee must be an `ACTIVE` `InternalStaffMember` with `passportSub = granteeSub` in the brand that owns the roles (`kiorex` for Marketplace roles, `kiorly` for `business_super_admin`). Re-checked at approval and activation.
- **Allow-list only:** `marketplace_super_admin`, `business_super_admin`. Never `platform_owner` / `super_admin`, patient, clinical, or **legacy broad** roles (`ops_admin`, `finance`, `support`, `growth_admin`) — refused at plan time with `ROLE_INVALID` (Wave 1 R-01×R-09 residual: JIT must not recreate all-workspace elevation while `NX-CC-LEGACY-BROAD-WORKSPACE` / `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` still exists). A request never mixes Marketplace and Business roles. **Do not** flip `CONTROL_CENTER_LEGACY_BROAD_WORKSPACE` in this change.
- **Scope:** `scope.product` (`marketplace` | `business` | `global`, role-checked), `scope.market` (must be in `allowedMarketsForRoles` — EG for every JIT role today), optional `scope.vertical` and `scope.orgId`. Reason 10–300 chars, optional masked `ticketRef`.
- **Duplicates:** one open request/grant per person per role (`409 JIT_DUPLICATE`).
- **Audit:** `internal.jit_requested|approved|rejected|cancelled|activated|revoked|revoked_all|expired` on `AuditLog` (sealed chain).

## Offboarding

`POST staff/:id/offboard` and `POST staff/:id/reassign` (previous holder) now call `ControlCenterJitService.revokeAllForGrantee` and `AuthSessionService.revokeAllForSub` for the directory row's `passportSub`; counts land in the audit metadata and the response (`jitRevoked`, `sessionsRevoked`). Passport-side seat roles / TOTP / sessions: kiorly-account `POST /api/ops/control-center-seats/{reassign,offboard}`.

## Per-request lookup: admin principals only (P0 §9.6)

`jwt-auth.guard.ts` and `ControlCenterJitService.resolveJitRoles` share one resolver, `resolveActiveJitRoles` (`control-center-jit.ts`, exported via `ops-public`):

1. Returns `[]` **without a query** unless the token already holds an internal Control Center role (`internalRole`, i.e. platform owner, supers, departments, identity stewards, `kiorly_*`). Patient, clinician, provider and partner JWTs never touch the table.
2. Reads `status = 'ACTIVE'`, `revokedAt = null`, `expiresAt > now` rows only (`jitActiveGrantQuery`), filtered by scope (`grantAppliesTo`): market = `x-kiorly-market` / `x-kiorly-market` header (EG when absent), workspace = the route's Control Center workspace. Vertical / org-scoped grants apply only where a caller supplies that context; the guard does not, so they never widen a request (fail closed).
3. Caches per sub in one per-process cache (`jitGrantCache`, shared by the guard and the service) for `CONTROL_CENTER_JIT_CACHE_MS` (default 15 s, hard cap 30 s, `0` disables, never past the earliest expiry). Approve / activate / revoke / offboarding invalidate the entry on the writing instance immediately; **other instances may keep a revoked grant for up to the cache TTL** — keep the cap low.
4. Fails closed: a lookup error adds no role and is not cached; the request continues with the token's own roles.

## Known gaps / follow-ups

- Kiorly-only roles (`kiorly_*`) are deny-by-default in the guard (ADR-062), so a Business staff member cannot reach `jit/:id/activate` until the auth owner adds the JIT routes to the Kiorly allow-list.
- `ControlCenterP12Service.grantJit/revokeJit/listJit/activeJitRoles` deleted — PAM path is `ControlCenterJitService` only (request → approve → activate → revoke).
- Ops UI (`ControlCenterJitPage.tsx`) files requests via `POST …/jit/requests`, lists `effectiveStatus`, and exposes approve / reject / cancel / activate / revoke (maker-checker + grantee activate).
- Approvals inbox surfaces `PENDING_APPROVAL` JIT rows for break-glass principals (approve/reject/withdraw bind to existing JIT routes; activate stays on the JIT page).
- Live WhatsApp/email delivery for JIT expiry (R-09 mock outbox is BUILT); periodic JIT access review remains open.

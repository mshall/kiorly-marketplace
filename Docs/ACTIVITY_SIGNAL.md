# R10-02 — Org activity signal contract

Evidence: **BUILT / FIXTURE_TESTED** (Marketplace port + classification). Live Passport org-auth read: **BLOCKED_FOUNDER (FA-18)**. Hosted PASS **not** claimed.

## Goal

Stop treating hard-coded `loginOpts()` forever-null as the final design. Provider 360 consumes an injectable **`ActivitySignalPort`** that returns a privacy-minimized DTO — or **UNAVAILABLE**, which maps to **`ACTIVITY_UNKNOWN`** (never invent timestamps).

## DTO (`kiorly.activity-signal.v1`)

| Field | Meaning |
|---|---|
| `lastSuccessfulAuthAt` | Last successful human auth for the org (ISO), or null |
| `lastInteractiveSessionAt` | Last interactive session (not M2M), or null |
| `lastMeaningfulUsageAt` | Last meaningful product usage, or null |
| `source` | `PASSPORT_ORG_AUTH` / `PASSPORT_INTERACTIVE_SESSION` / `MARKETPLACE_OPS_TIMESTAMPS` / `SYNTHETIC_FIXTURE` / `UNAVAILABLE` |
| `freshness` | `LIVE` / `CACHED` / `STALE` / `UNAVAILABLE` |
| `coverage` | `NEVER_OBSERVED` / `NEVER_USED` / `UNKNOWN` |
| `orgRef` | Marketplace org reference |
| `productKey` | Product key when known |

No PHI: no email, phone, IP, device fingerprint, clinical ids, or free text.

### Coverage

- **NEVER_OBSERVED** — SoR queried; no auth/session rows for this org
- **NEVER_USED** — auth/session may exist; no meaningful usage markers
- **UNKNOWN** — source unavailable, or both sides observed (no `NEVER_*` residual)

## Meaningful usage exclusions

Once session/auth signals exist, these event kinds **must not** count as meaningful usage (infra liveness ≠ partner work):

`TOKEN_REFRESH`, `REFRESH`, `HEALTH` / `HEALTH_CHECK` / `READINESS` / `LIVENESS`, `POLL` / `POLLING` / `HEARTBEAT`, `M2M` / `MACHINE_TO_MACHINE` / `CLIENT_CREDENTIALS` / `SERVICE_ACCOUNT`, `PROBE`

Implemented in `apps/api/src/ops/activity-signal-contract.ts` (`isMeaningfulUsageEventKind` / `filterMeaningfulUsageCandidates`) and applied in Provider 360 `activityOf`.

## Port wiring

| Piece | Location |
|---|---|
| Contract + classification | `apps/api/src/ops/activity-signal-contract.ts` |
| Port token | `ACTIVITY_SIGNAL_PORT` in `activity-signal.port.ts` |
| Default adapter | `UnavailableActivitySignalAdapter` → UNAVAILABLE |
| Passport seam (fail-closed) | `PassportActivitySignalAdapter` — flag OFF / FA-18 cutover OFF / no live API |
| Provider 360 consumer | `ControlCenterProvider360Service` (registry, profile, analytics, bulk export) |

Default Nest factory selects the unavailable adapter unless **both** `PASSPORT_ACTIVITY_SIGNAL_ENABLED` and `PASSPORT_ACTIVITY_SIGNAL_LIVE_CUTOVER` are on — and even then the Passport adapter **fails closed** (no invented timestamps; live read not shipped without FA-18).

## Honesty rules

1. Port **UNAVAILABLE** → `lastLogin.status = ACTIVITY_UNKNOWN`, `coverage = UNKNOWN`
2. Never invent historical backfill
3. Cognito remains default IdP; cutover OFF
4. Do not claim hosted PASS

## Residual

| Residual | Evidence |
|---|---|
| Live Passport signed org activity API + FA-18 | **BLOCKED_FOUNDER** |
| Historical backfill | Out of scope (`NO_HISTORICAL_BACKFILL`) |

Passport tip did **not** need a minimal signed endpoint in this slice: the Marketplace integration point is real; live signal enablement waits on FA-18.

## Tests

- `activity-signal-contract.unit.spec.ts` — coverage + meaningful-kind exclusions + fail-closed adapters
- `control-center-provider-360.unit.spec.ts` — ACTIVITY_UNKNOWN + non-meaningful exclusion
- `test/control-center-provider-360.int.spec.ts` — PROV-AT14 still proves UNKNOWN when port unavailable

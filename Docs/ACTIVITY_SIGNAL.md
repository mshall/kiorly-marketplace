# R10-02 / R11-04 — Org activity signal contract

Evidence: **BUILT / FIXTURE_TESTED** (Marketplace port + signed Passport client + classification).  
Production activation of **real customer** Passport activity: **BLOCKED_FOUNDER (FA-18)**. Hosted PASS **not** claimed. Cognito default; Keycloak cutover OFF.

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
| Passport signed client | `PassportActivityClient` → Passport `/api/v1/internal/activity/*` |
| Passport adapter | `PassportActivitySignalAdapter` — real HMAC calls; fail closed |
| Provider 360 consumer | `ControlCenterProvider360Service` |

Nest factory selects the Passport adapter when `PASSPORT_ACTIVITY_SIGNAL_ENABLED` is on. Inside the adapter:

1. Non-synthetic org + `PASSPORT_ACTIVITY_SIGNAL_LIVE_CUTOVER` OFF → **FA-18 UNAVAILABLE** (no call)
2. Missing HMAC credentials → **NOT_CONFIGURED**
3. Signed batch read; transport/auth failure → **UNAVAILABLE** (`PASSPORT_ACTIVITY_SIGNAL_UNAVAILABLE`) — never fake zeros as inactive
4. Org-context attribution: login/session for org A never attributed to org B

### Env

| Variable | Default | Meaning |
|---|---|---|
| `PASSPORT_ACTIVITY_SIGNAL_ENABLED` | OFF | Select Passport adapter |
| `PASSPORT_ACTIVITY_SIGNAL_LIVE_CUTOVER` | OFF | FA-18: allow non-synthetic production orgs |
| `PASSPORT_ACTIVITY_API_BASE` | `OIDC_ISSUER` | Passport issuer origin |
| `PASSPORT_ACTIVITY_SERVICE_NAME` | `kiorly-marketplace` | HMAC service id |
| `PASSPORT_ACTIVITY_SERVICE_KEY_REF` | `env:KX_SECRET_PASSPORT_ACTIVITY_MARKETPLACE_SERVICE` | Shared HMAC secret ref |

kx-test deploy does not invent these credentials. The API template lists the `PASSPORT_ACTIVITY_*` names with the signal and live-cutover flags **OFF**. The HMAC value, when an operator enables a synthetic drill, comes from the existing `/kx/test/platform` bag key `KX_SECRET_PASSPORT_ACTIVITY_MARKETPLACE_SERVICE`. Passport must have the matching map on `/kx/test/passport`. FA-18 live cutover stays OFF.

## Honesty rules

1. Port **UNAVAILABLE** → `lastLogin.status = ACTIVITY_UNKNOWN`, `coverage = UNKNOWN`
2. Never invent historical backfill
3. Cognito remains default IdP; cutover OFF
4. Do not claim hosted PASS or FA-18 production closed

## Residuals

| Residual | Evidence |
|---|---|
| FA-18 production cutover for real customer activity | **BLOCKED_FOUNDER** |
| Historical backfill | Out of scope (`NO_HISTORICAL_BACKFILL`) |
| Full R11-10 activity-policy integration depth | **BUILT / FIXTURE_TESTED** for Provider 360 registry/profile (effective ACTIVE policy or `PROPOSED_DEFAULT`) and follow-up `PAYING_INACTIVE` when a rule omits `inactiveDays`. Simulation-before-activation is not on the R10-19 API. `ACTIVITY_UNKNOWN` still when ActivitySignalPort is UNAVAILABLE. |

Passport implements the authoritative signed Activity API (R11-04). Marketplace consumes it via this adapter.

## Tests

- `activity-signal-contract.unit.spec.ts` — coverage + meaningful-kind exclusions + fail-closed gates
- `passport-activity-signal.adapter.unit.spec.ts` — signed path, org A≠B attribution, unavailable → ACTIVITY_UNKNOWN
- `control-center-provider-360.unit.spec.ts` — ACTIVITY_UNKNOWN + non-meaningful exclusion

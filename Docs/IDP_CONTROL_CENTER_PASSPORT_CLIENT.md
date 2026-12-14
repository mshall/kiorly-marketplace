# Marketplace IdP Control Center → Passport client (CLOSE-009 / CLOSE-015)

Evidence: **BUILT** (API client + Ops UI reads). **FIXTURE_TESTED** (unit tests). **Not** production IdP cutover.

## Authority

Passport (`mshall/kiorly-account` PR **#72** @ `23aad33`) is the **system of record** for provider config revisions, operating modes, IdP change approvals (`IDPAPR-*`), and synthetic migration jobs.

Marketplace `apps/api/src/ops/idp-provider-ops.service.ts` **must not** keep a process-local lifecycle `Map`. It forwards the operator's Passport access token to:

- Base: `PASSPORT_IDP_API_BASE` or `{OIDC_ISSUER}/api/v1/idp`
- Optional S2S: `PASSPORT_IDP_SERVICE_NAME` + secret ref `PASSPORT_IDP_SERVICE_KEY_REF` → headers `X-Kiorly-Idp-Service` / `X-Kiorly-Idp-Service-Key` (when Passport `KX_IDP_SERVICE_KEYS` is configured)

See Account: `Docs/IDP_CONTROL_PLANE_API.md`.

## Residual gaps

| ID | Gap |
|---|---|
| CLOSE-013 | **CLOSED (engineering):** `verifyCoexistenceToken` is wired into live Passport API bearer validation (`kiorly-account` `apps/dev-idp` `authenticate()` → coexistence path). Evidence: **BUILT** / **FIXTURE_TESTED**. Cognito remains default; Keycloak cutover still **OFF**. Coexistence must not be treated as production-ready until operator mode enablement + IDP-A..L acceptance. |
| CLOSE-012 / FINAL-GAP-09 | **CLOSED (engineering):** Control Center Migration Center wizard + job operations proxy Passport `/api/v1/idp/migration/*` and `/provider-management` (list/get/preview/execute/resume/retry/reconcile/rollback/history/evidence). Evidence: **BUILT** / **FIXTURE_TESTED** (ops UI + Passport client unit tests). Real-user migration / live cutover remain **BLOCKED_FOUNDER**. No process-local lifecycle Maps. |
| CLOSE-014 / FINAL-GAP-07 | **CLOSED (engineering):** Administrative lockout prevention / recovery (IDP-10 / IDP-L). Passport SoR: `@kiorly/idp-provider` recovery module + `/api/v1/idp/recovery/*` and preflight-gated mode transitions. Control Center reads `GET …/identity-providers/recovery` (permission `identity.provider.recovery`). Evidence: **BUILT** / **FIXTURE_TESTED** in Account. Cognito default; cutover OFF; isolated synthetic drills only; no live real-user migration; out-of-band boundary = authorized infrastructure management (not a permanent IdP backdoor). |
| IDP-08 | Engine remains Passport-native; Control Center is the operator console over those APIs (FINAL-GAP-09). Live cutover still **BLOCKED_FOUNDER**. |

## Permissions

`identity.provider.*` keys are enforced in Marketplace **and** re-checked in Passport from DB roles. `marketplace_super_admin` / `business_super_admin` do **not** auto-receive IdP configure authority.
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
| CLOSE-012 | Full synthetic migration execute/rollback UX in Control Center (partial: approvals list only). |
| IDP-08 | Bidirectional migration operator console beyond Passport-native APIs. |

## Permissions

`identity.provider.*` keys are enforced in Marketplace **and** re-checked in Passport from DB roles. `marketplace_super_admin` / `business_super_admin` do **not** auto-receive IdP configure authority.
# Recovery D: authentication / session qualification plan

Scope: Cognito (privileged staff pool) / Keycloak / Passport abstraction, workspace routing, MFA, fresh step-up, refresh, logout, revocation, assignment reduction, offboarding, JIT expiry, token confusion, environment isolation.
Rule: synthetic accounts only. No founder credentials. Hosted authenticated use is a later wave and is NOT claimed here.

## What the API side guarantees (LOCAL_TESTED: `apps/api/test/recovery-authz/session-qualification.int.spec.ts`, `security-regression.int.spec.ts`)
The API depends on a `TokenVerifier` (`auth/token-verifier.ts`): RS256/ES256 signature against the issuer JWKS, `iss` and `aud` pinned, privileged issuer chosen by the unverified `iss` only among two configured values. It is IdP-neutral, so the same contract holds for Passport, the Cognito privileged pool or Keycloak if they issue the same claims (`kx_roles`, `kx_role_assignments`, `sid`, `acr`/`amr` or `kiorex:acr`/`kiorex:amr` for the privileged pool, `auth_time`).

| Area | Local proof | Result |
|---|---|---|
| Token confusion | wrong audience, wrong issuer, trailing-slash issuer, expired, unsigned (`alg none`), foreign key, logout token as bearer (fixed D-03), access token as logout token | all 401/400 |
| Environment isolation | tokens for another issuer or audience refused on admin surfaces | 401 |
| Authorization header shape | lowercase scheme ok; empty, Basic, double bearer, malformed, query-string token refused | ok |
| MFA step-up | acr + `mfa` in amr + `auth_time` in epoch seconds within 300 s (60 s forward skew): 299 s ok, 301 s refused, ms / 0 / negative / string / missing refused; `kiorex:*` claim names ignored from non-privileged issuers; not remembered across requests | ok |
| Refresh / assignment reduction | a refreshed token with a REVOKED seat or narrowed country loses access immediately; the previously issued token keeps working until expiry or session revocation (stateless JWT, by design) | documented |
| Logout / revocation | back-channel logout by `sid` kills that session only; by subject kills all existing sessions; logout before first use leaves a tombstone | ok |
| Offboarding (API side) | seat REVOKED/EXPIRED or empty/invalid claim fails closed on every admin route even with a flat `platform_owner` role (matrix INV-3) | ok |
| JIT expiry | expired, revoked, self-granted grants add nothing; active grant limited to its workspace and market | ok |
| Workspace routing (API side) | product supers see only their own workspace; `admin/internal/me` of the Business super does not list marketplace roles | ok |

## What needs a live IdP (UNVERIFIED, blocked on founder / later wave; do not attempt with real accounts)
1. Cognito privileged pool: TOTP enrolment, MFA required on every sign-in, `kiorex:acr` / `kiorex:amr` and `auth_time` emitted by the pre-token Lambda, refresh-token rotation and reuse detection, access-token lifetime (the length of the stale-token window above).
2. Hosted sign-in redirect URIs per environment (no open redirect, exact-match allow-list), `state` / PKCE, logout redirect, session cookie flags and SameSite on `*.kiorly.com` hosts.
3. Back-channel logout delivery from the IdP to `POST /api/v1/auth/backchannel-logout` (reachability from the IdP, `sid` present in every token including refreshed ones: tokens without `sid` cannot be revoked, D-12).
4. Offboarding end to end: Passport staff offboard disables the IdP account and emits logout; confirm a NEW sign-in is impossible (the API alone cannot block it).
5. Idle / max-age enforcement for privileged sessions (`CONTROL_CENTER_PRIVILEGED_SESSION_ENFORCE`, default off, BLOCKED_FOUNDER) and break-glass step-up (`CONTROL_CENTER_BREAK_GLASS_STEP_UP`, default off).
6. Workspace routing in the browser: host family (marketplace vs business) and post-login landing; only the backend decision is proven here.
7. Keycloak: only if it replaces the privileged pool; run this same suite with its JWKS and claim mapper before use.

## Suggested order for the hosted wave (synthetic accounts, kx-test only)
a) create one synthetic staff account per matrix identity family in the privileged pool, none shared with a human; b) run `session-qualification` assertions as black-box HTTP against kx-test with real tokens; c) record step-up age at the IdP vs 300 s; d) execute offboarding and revocation drills; e) only then request founder UAT (BLOCKED_FOUNDER items above).

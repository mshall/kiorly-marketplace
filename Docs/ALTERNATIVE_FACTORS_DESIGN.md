# Alternative sign-in and step-up factors (passkey, authenticator app)

Status: design plus a first slice in Kiorly Passport (`kiorly-account`). Founder request 19 Dec 2026: wherever a step asks for a code sent by SMS, e-mail or WhatsApp, a returning person should also be able to finish it with an authenticator app (TOTP) or a passkey, so they do not wait for a code each time. Nothing here is switched on: every surface is behind a launch-locked flag that is OFF by default, and the founder records the gate.

## Where the decision lives
- Kiorly Passport (`kiorly-account`) is the identity provider and the only place that generates, sends and checks sign-in codes. It already supports TOTP and passkeys (WebAuthn via `@simplewebauthn/server`; flag `account.passkeys`). The marketplace and the six products are relying parties: they read `acr`, `amr` and `auth_time` from the token and enforce step-up from claims only.
- So the marketplace needs no new verifier. A passkey with user verification or TOTP already yields the MFA `acr` value and an `amr` containing `mfa`; the existing `@StepUp()` guard, the privileged-issuer-only rule for the namespaced MFA claims and the fresh `auth_time` window (300 s) are unchanged. Privileged staff and the Control Center keep their required MFA; the in-page MFA modal (`claude/cc-mfa-modal`) is UI only and is not touched.
- Cognito or Keycloak behind Passport: use the provider's native WebAuthn and TOTP (Cognito WebAuthn needs a plan tier that supports it and the USER_AUTH flow; Keycloak has both). Passport stays the single place that stamps the claims.

## Rules (all enforced in code or tests in the first slice, or listed below as not yet built)
1. A code proves control of a phone number or address. A passkey proves a key, not the contact. First-time phone or e-mail proof, account linking, recovery, and codes sent to people without an account keep the code.
2. For a returning person, sign-in and step-up may be completed with a registered passkey (user verification required) or TOTP, as an equal-or-stronger alternative. The code path always stays available.
3. Adding a factor needs a fresh sign-in; once the person has a second factor, adding another needs that factor (fresh step-up). Removing a factor needs a fresh sign-in. Every add, remove and suspension notifies the person on every channel the account has and writes an audit row.
4. Recovery is never weaker than the code today, and an alternative never becomes the only way back in.
5. Privileged roles keep the required MFA exactly as the policy says; nothing here lowers it.
6. No biometric data leaves the device: the server stores a public key, a credential id and a counter only.
7. Rate limits and audit rows on every use.

## Surface table
| Surface | Purpose | Alternative | State |
|---|---|---|---|
| Sign-in, returning person | authentication | passkey with UV | built in Passport behind `account.passkeys` (OFF); this slice adds lifecycle safety |
| Sign-in, TOTP as first factor | authentication | TOTP | design only: needs an enumeration-safe flow and a decision on the assurance level (single factor) |
| Step-up for sensitive actions | step-up | passkey with UV, TOTP | built in Passport (`POST /api/step-up`) |
| Physician second factor in Clinic | step-up | TOTP exists; passkey via Passport | Clinic keeps WhatsApp code and TOTP as today |
| First phone or e-mail proof, account link, signup | contact proof | none | code stays |
| Recovery | recovery | none | code stays |
| Report link for a patient without an account | authorisation | none | code stays |
| End-of-visit confirmation by patient or family | authorisation | none | code stays (signature already offered) |
| Control Center, privileged sign-in and `@StepUp()` | privileged | TOTP as required today | unchanged |

## What the first slice (kiorly-account) adds
- `apps/dev-idp/src/alt-factor-policy.ts`: the rule table above as pure code (purpose to allowed alternatives, enrolment and revocation gates, signature-counter rollback check) with unit tests that fail if contact proof, recovery, accountless authorisation or privileged use ever list an alternative.
- Passkey lifecycle: adding a passkey needs a fresh sign-in, and a fresh step-up once the person has a second factor; revocation is a soft revoke (the row stays as evidence, the key can never assert again); a signature counter that does not move forward suspends the credential, is audited and notifies the person; failed assertions are counted per credential and refuse the credential for the window after five.
- Notices to the person on every configured channel (WhatsApp on the phone, e-mail on a verified address; mock channels today) for passkey added, removed and suspended. Wording is a placeholder pending legal and brand review.
- Additive migration `20271219950000_passkey_lifecycle` (new columns `status`, `revoked_at`, `revoked_reason`, `last_used_at`, table `passkey_attempts`).
- Tests: stale sign-in, code-only session after a second factor exists (downgrade attempt), revoked key, cloned authenticator counter, replayed challenge, wrong origin, missing user verification, cross-person revoke, rate limit. Fixture and virtual authenticator only; no real credentials, codes or messages.

## Flags (founder records the gate; this work changes no value)
- Passport keeps `account.passkeys` (catalogue class MODULE, whenOff "OTP only"). Decision for the founder: make it LAUNCH_LOCKED and add one key per surface (sign-in, step-up, TOTP first factor) with an MFA gate each. Until then the new routes sit behind the existing flag and answer 404 while it is off.

## Not built, needs decisions
- TOTP as a first factor at sign-in (enumeration-safe design, assurance level, lockout).
- Passport settings page entries (list, add, revoke passkeys) and the Arabic and English copy.
- Real e-mail and SMS notice channels for security notices (today: WhatsApp utility template, mock e-mail).
- Cognito WebAuthn tier and Keycloak authenticator configuration in `infra` (founder-gated).

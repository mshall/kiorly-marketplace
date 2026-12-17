# Passport SDK: integration guide

Audience: a product team adding a vertical to the Kiorly Passport network. Scope: PASSPORT_NETWORK_02 sections 01 and 26. Evidence label for everything below: FIXTURE_TESTED (sandbox, in-memory ports). Nothing here is a hosted result.

## What you get
- `@kiorly/passport-sdk` 1.0.0 (contract `kiorly.passport-sdk/1`): pure TypeScript, no dependencies. Source: `apps/api/src/passport-v2-g1/sdk`. Package it with `node apps/api/scripts/passport-sdk-pack.mjs <outDir>` (compiles, packs, smoke-installs in an empty directory and certifies Pharmacy from the installed copy before reporting a tarball).
- Backend: `PassportSdkServer` (the single request pipeline), `defineProductAdapter` (starter), typed errors, idempotency, pagination, signed webhooks.
- Client for web, mobile and backend: `PassportSdkClient` (one transport function, retries by the error's own guidance, one idempotency key per logical call, `lookupAll` page iterator).
- Accessibility primitives (`a11y.ts`): labelled controls, live regions for pending/denied/empty/error/recovered, 44 px targets, RTL direction, manual QR fallback, shared-device sign-out list. They return attribute sets for web (`aria-*`) and mobile (`accessibility*`); rendering stays yours.
- Four-language guide strings (`guides.ts`): ar, en, fr, es. Arabic, French and Spanish are REVIEW_PENDING until a qualified reviewer signs them.
- Sandbox fixtures and the certification runner (`sandbox/`, `certification/`).

## The fourteen operations
lookupPatient, registerPatient, scanQr, linkPatient, invitePatient, requestConsent, requestDocument, releaseDocument, verifyIdentity, getFamilyContext, recordArrival, requestPayment, launchPortal, resolveIdentityConflict. See `SDK_REFERENCE.md` (generated) and `openapi.passport-sdk.json`. Each wraps an existing capability (ps-02 identity, ps-03 portal, ps-04 consent); the SDK does not fork them.

## Rules the SDK enforces (and why)
1. Server derives authority. `deriveTrustedContext` is the only way to get an actor, organisation, branch and persona; a request that states `orgRef`, `persona`, `branchId`, `role`, `visibleOperations` and the like (at any depth) is `CLIENT_AUTHORITY_REJECTED`. UI visibility (`visibleOperationsHint`) is a convenience: `authorizeOperation` and the consent port decide.
2. Consent is evaluated per call, never cached across a consent epoch. A pending request is not consent. Revocation answers `CONSENT_REVOKED`.
3. Mutations need an `Idempotency-Key` (16 to 128 URL-safe characters). Same key and same body returns the first response with no second effect (and no second event). Same key with a different body is `IDEMPOTENCY_CONFLICT`. Keys are scoped per organisation and operation.
4. A miss and a record in another organisation are the same `NOT_FOUND`. QR failures are one neutral `QR_INVALID`; scanning never redeems.
5. Unsupported operations answer `UNSUPPORTED_BY_PRODUCT` (501). The library never forces a feature into a product.
6. Webhooks are signed (`Kiorly-Signature: t=<ms>,v1=<hmac>`), 5 minute tolerance, rotation with two secrets, replay refused by envelope id. Payloads hold ids and codes only.
7. Previous consumers keep working: additive evolution only; deprecated field names are mapped (`lookupPatient.phone`, `registerPatient.fullName`) by `upgradeLegacy`.

## Add a vertical in six steps
1. Implement `LocalProductPort` over your storage (see `examples/quickstart.ts`, a complete new vertical in about forty lines).
2. `defineProductAdapter({...})`. Documents and payments are the only operations a product may exclude, each with reason, evidence, reviewer and date.
3. Mount `PassportSdkServer.handle` behind your routes using your real session as `AuthenticatedSession`, your real policy as `PolicyPort`, your audit sink and an event publisher.
4. Run certification: `npx ts-node --transpile-only src/passport-v2-g1/examples/quickstart.ts` or `certify(factory)` in a unit test.
5. Fix every FAIL. Do not edit a check to pass.
6. Attach evidence and have the product owner review each exclusion (they are REVIEW_PENDING by default).

## Versioning and migration
- SDK semver. Contract generations are named `kiorly.passport-sdk/<n>`; a server lists every generation it accepts and a consumer sends `X-Kiorly-Contract`.
- Supported now: generation 1. A breaking change opens generation 2; generation 1 stays accepted for at least one full release train after a dated notice here.
- Migration 1.0 to a later 1.x: no change needed (additive). Deprecated field names are listed in `DEPRECATED_REQUEST_FIELDS` with the replacement.

## Not covered (deliberately)
Product repositories do not yet depend on the package. Pharmacy and Lab adopters are proven in the sandbox with product-shaped local ports (sale/receipt for Pharmacy, order/specimen for Lab); wiring the real services behind them is the next step per product (see the progress file, rows P01-V2-R008 and R009).

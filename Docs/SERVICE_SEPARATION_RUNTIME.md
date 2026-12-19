# Service separation runtime: two entry points, signed ports, test deployment, failure drill

Status: 19 Dec 2026, agent E. Companion to `SERVICE_SEPARATION_DESIGN.md` (stage 4). Evidence labels: BUILT, FIXTURE_TESTED, DEPLOYED_TEST, UNVERIFIED. Architecture only: no vulnerability detail (public repo).

## 1. Entry points (BUILT, FIXTURE_TESTED)

One image, one codebase, three entry points chosen by `KIORLY_SERVICE_ROLE` (read by `apps/api/docker-entrypoint.mjs`; unset or `all` is the monolith and `main.ts` is not edited):

| role | entry | loads | other zone |
|---|---|---|---|
| `all` (default) | `dist/main.js` | `AppModule`, unchanged | n/a |
| `marketplace` | `dist/main-marketplace.js` (`npm run start:marketplace`) | MARKETPLACE zone modules + SHARED platform | dependency-only |
| `provider` | `dist/main-provider.js` (`npm run start:provider`) | PROVIDER zone modules + SHARED platform | dependency-only |

How a service is composed (`src/service-profile/`): the roots are the modules `AppModule` imports (read from its metadata, never edited). `module-zones.generated.ts` maps each root to its zone (from `boundaries/classification.json`). `createServiceModule(role)` imports the zone roots and the SHARED roots in AppModule order (APP_GUARD order matters), plus `ServiceHealthModule`.

Dependency-only roots: some kept modules still inject a service of the other zone through Nest DI (a measured hidden coupling that the import linter cannot see). `scripts/gen-service-dependencies.ts` boots the container per role, adds the providing other-zone root whenever Nest reports an unresolved dependency, and writes `service-dependencies.generated.ts`. Those roots are loaded so the service can start, but their controllers answer `404 ROUTE_NOT_SERVED_HERE` (a global `APP_GUARD` placed first, so it runs before auth). The list is the to-do list for stage 1 (move the call behind a port); it only shrinks. Regenerate with `npm run service-profile:gen -w apps/api` (unit spec fails when the zone table is stale; the integration spec fails when a service cannot boot).

Health: `/api/v1/health/live` and `/ready` are the existing endpoints: ready checks only this service's database and flag definitions and never consults the peer. `/api/v1/health/service` reports the role, module counts, `independentReadiness: true`; internal callers see the counts.

Numbers (MEASURED 19 Dec 2026): marketplace = 56 zone + 40 shared roots + 8 dependency-only provider roots; provider = 30 zone + 40 shared + 10 dependency-only marketplace roots (of 126 AppModule roots).

## 2. Signed service ports (BUILT, FIXTURE_TESTED; every flag default OFF)

Code: `apps/api/src/service-ports/` (SHARED zone), handlers of provider-owned ports in `apps/api/src/provider-ports/`. Neither is in `AppModule`: the monolith has no remote ports; the two service entry points add `ServicePortsModule` (and `ProviderPortsModule` for the provider). No schema change.

Caller side: `PortClients.get('<port>').<op>(input, { idempotencyKey })`. With the port's REMOTE flag OFF (default) the call runs in process against the handler registered in this service (`PortRegistry`); ON, it is a signed HTTP call to the callee service. Callee side: `POST /api/v1/internal/ports/:port/:op` answers only while the port's SERVE flag is ON (else 404, indistinguishable from no route).

Security and reliability mechanics (same code for every port):
- Signature: the platform's existing request scheme (`signKiorlyRequest` / `verifyKiorlyRequest` of `@kiorly/contracts`: timestamp, nonce, method, path, body hash, HMAC-SHA256, the secret never sent), key id `svc:<caller>`, allowed skew 60 s. Pair secret `SEPARATION_PORT_SECRET` (at least 32 characters, from the secret store; `SEPARATION_PORT_SECRET_PREVIOUS` is also accepted when verifying, for rotation).
- Replay protection: the callee claims each nonce once (`409 REPLAYED`); stale timestamps are `401 STALE_TIMESTAMP`; a changed body is `401`.
- Idempotency: every state-changing op requires an `idempotency-key` (business-derived, design section 7). Same key and body = stored answer replayed; same key with another body = `409 IDEMPOTENCY_KEY_REUSED`; concurrent duplicate = `409 REQUEST_IN_FLIGHT`; a definitive 4xx is stored, a 5xx releases the key. The same executor serves the in-process adapter, so both behave identically.
- Timeouts and breaker: per-op timeout, up to 2 retries with backoff and the SAME key, a per-port circuit breaker (5 failures, half-open after 15 s). 4xx is definitive and never counted against the breaker; 501 (not wired) is definitive.
- Outbox and inbox: a durable op (`pay.capture|release|refund`, `notify.send`) whose peer is unavailable is written to the existing outbox (`svc.port.<port>.<op>`, dedupe key = idempotency key) and retried with backoff, DEAD after 8 attempts, always with the same key. The inbox is the callee's idempotency record (existing `KvState` table; agent D's `InboxEvent` can replace the store behind `PortStateStore`).

Flags (environment, per port; the control-plane catalogue is not touched, they map 1:1 to ops flags `separation.port.<name>.remote`):

| port | callee | flags (all default false) | ops (read = R, command = C) | wired to a real service in this slice |
|---|---|---|---|---|
| `booking` | PROVIDER | `SEPARATION_PORT_BOOKING_REMOTE`, `_SERVE` | quote R, hold C, confirm C, cancel C, reschedule C, statusByReference R | statusByReference (BookingIntent read) |
| `provider-directory` | PROVIDER | `SEPARATION_PORT_PROVIDER_DIRECTORY_REMOTE`, `_SERVE` | getProvider R, search R, availabilitySummary R | getProvider, search (CatalogService) |
| `patient-identity` | SHARED | `SEPARATION_PORT_PATIENT_IDENTITY_REMOTE`, `_SERVE` | resolveSubject R, consentCheck R, guardianCheck R | resolveSubject |
| `pay` | SHARED | `SEPARATION_PORT_PAY_REMOTE`, `_SERVE` | intentForBooking R, createDeposit C, capture C (durable), release C (durable), refund C (durable) | intentForBooking |
| `notify` | SHARED | `SEPARATION_PORT_NOTIFY_REMOTE`, `_SERVE` | send C (durable) | none |

Not wired means: contract and flag exist, the handler answers `501 PORT_OP_NOT_WIRED`, nothing executes. Deliberately so for all money and booking commands: `booking.service.ts` is held by another change (PR 417) and money movement needs the founder's gate. Callers are NOT migrated onto the ports by this work (that is stage 1, agent C); `service-dependencies.generated.ts` lists what to migrate first.

Peer addresses: `SEPARATION_PEER_PROVIDER_URL`, `SEPARATION_PEER_MARKETPLACE_URL`, `SEPARATION_PEER_SHARED_URL` (platform ports are served by either service, both embed SHARED), caller name `SEPARATION_PORT_CALLER`.

Contract tests: `test/service-ports.contract.int.spec.ts` runs ONE suite against both adapters (read JSON shape, key required, replay once, key reuse conflict, stored 4xx, money-key idempotency, unknown and unwired ops, error message not leaked) and HTTP-only security cases (SERVE off, unsigned, wrong secret, stale, tampered body, replayed nonce, missing key, dead peer + breaker + outbox queue). `test/service-ports.wired.int.spec.ts` calls the wired read handlers over signed HTTP against the real provider service. Unit: `service-ports.unit.spec.ts`.

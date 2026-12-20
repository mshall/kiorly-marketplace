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
| `provider-directory` | PROVIDER | `SEPARATION_PORT_PROVIDER_DIRECTORY_REMOTE`, `_SERVE` | getProvider R, search R, availabilitySummary R | getProvider, search (CatalogService); availabilitySummary returns `AvailabilityService.publicDecision` unchanged (optional `providerId` resolves the market through CatalogService) |
| `patient-identity` | SHARED | `SEPARATION_PORT_PATIENT_IDENTITY_REMOTE`, `_SERVE` | resolveSubject R, consentCheck R, guardianCheck R | resolveSubject; consentCheck (`PatientService.hasConsent`) and guardianCheck (`PatientService.assertGuardian`) answer `{ allowed: false }` for unknown subject, purpose, dependant, expired access or malformed input |
| `pay` | SHARED | `SEPARATION_PORT_PAY_REMOTE`, `_SERVE` | intentForBooking R, createDeposit C, capture C (durable), release C (durable), refund C (durable) | intentForBooking |
| `notify` | SHARED | `SEPARATION_PORT_NOTIFY_REMOTE`, `_SERVE` | send C (durable) | none |

Not wired means: contract and flag exist, the handler answers `501 PORT_OP_NOT_WIRED`, nothing executes. Deliberately so for all money and booking commands: `booking.service.ts` is held by another change (PR 417) and money movement needs the founder's gate. Callers are NOT migrated onto the ports by this work (that is stage 1, agent C); `service-dependencies.generated.ts` lists what to migrate first.

Peer addresses: `SEPARATION_PEER_PROVIDER_URL`, `SEPARATION_PEER_MARKETPLACE_URL`, `SEPARATION_PEER_SHARED_URL` (platform ports are served by either service, both embed SHARED), caller name `SEPARATION_PORT_CALLER`.

Contract tests: `test/service-ports.contract.int.spec.ts` runs ONE suite against both adapters (read JSON shape, key required, replay once, key reuse conflict, stored 4xx, money-key idempotency, unknown and unwired ops, error message not leaked) and HTTP-only security cases (SERVE off, unsigned, wrong secret, stale, tampered body, replayed nonce, missing key, dead peer + breaker + outbox queue). `test/service-ports.wired.int.spec.ts` calls the wired read handlers over signed HTTP against the real provider service. Unit: `service-ports.unit.spec.ts`.

## 3. Deployment on kx-test (BUILT as files, NOT DEPLOYED; AWS TEST only)

Shape of kx-test today (read from `kiorly-workspace` `infra/tofu/deploy`, not changed here): ONE EC2 host (4 GB test sizing), `docker compose`, Caddy edge, `platform-api` (migrates on boot) and `platform-jobs` from the single `platform` image in ECR `kx-test/platform`, released by `Deploy to kx-test` through the reusable `kx-test-release` workflow and `deploy.sh --tag product=tag`.

What this work adds, all additive and inert until used:
- `apps/api/Dockerfile.service`: a thin layer on the platform image per service (role and port baked in). One build, two roll-back units.
- `.github/workflows/deploy-kx-test-services.yml` (`workflow_dispatch` only, never automatic): builds the platform image if this commit has none, then pushes `platform:<sha>-marketplace` (port 4010) and `platform:<sha>-provider` (port 4020) into the EXISTING ECR repository (no new AWS resource). `release: true` additionally calls the existing release workflow with `platform-marketplace=` and `platform-provider=` tags. It shares the concurrency group of `Deploy to kx-test`: one deploy at a time, nothing is cancelled.
- Host side lives in the workspace repo (separate PR, `kiorly-workspace` `infra/tofu/deploy`): two compose services under the profile `services` (enabled by `kx-deploy.sh` only when the release carries both tags, like the dormant Radiology and Dental products), `deploy.sh` tag names, the Caddy snippet kept unwired. The monolith `platform-api` and `platform-jobs` are untouched and keep serving all traffic.
- The services share the one TEST database (stage 4). They never run migrations (`PRISMA_MIGRATE_ON_BOOT=false`; the monolith container migrates) and never run jobs (`JOBS_ENABLED=false`; the single `platform-jobs` stays the only scheduler).

Secrets needed before a release (names only): `SEPARATION_PORT_SECRET` (pair secret, 32+ characters) in the host env; peer URLs are the compose service names. Creating that secret in the TEST secret store is a manual step (about USD 0.40 per month for one Secrets Manager secret, ESTIMATE).

Cost on TEST (ESTIMATE from public on-demand prices recalled for eu-central-1, NOT checked live; nothing was created by this work):

| option | what | monthly | note |
|---|---|---|---|
| A co-host, drill windows only | start profile `services` on the existing 4 GB host while drilling | about 0 | memory: today about 2.9 GB of 4 GB is limited to containers; two more services at 384 MB each is at the edge, do not run for long |
| B resize the host one step | 4 GB to 8 GB instance | about +25 to +30 | simplest permanent co-host, destroyable by resizing back |
| C second small host for the two services | 2 GB arm64 instance + 20 GB volume, stopped between drills | about 15 running all month, about 2 stopped | cleanest isolation for failure drills; needs a tofu change in the workspace repo (not made) |

Rollback: stop the profile (`docker compose --profile services stop platform-marketplace platform-provider`) or release without the two tags; the monolith never stopped. Routing flip back is one Caddy edit (below).

## 4. Gateway and routing plan (BUILT as generated plan, NOT ACTIVE)

`apps/api/boundaries/service-route-map.json` and `infra/kx-test-services/Caddyfile.services.snippet` are generated by `node apps/api/scripts/gen-service-route-map.mjs` (a unit spec fails when stale). Static scan of 2,333 controller routes: 1,128 marketplace, 410 provider, 795 shared. Both services embed SHARED, so only provider routes need a rule: 72 provider path rules (shortest prefix with no marketplace route under it), default to the marketplace service. Every path split is by URL path only: `test.kiorly.com/api/...` stays one host; Caddy picks the upstream. Three paths are owned by both zones and cannot be split by path (`bookings`, `bookings/:id`, `providers/:id`): the snippet sends them to the provider service (the booking core) and the marketplace-zone handlers on those exact paths need new paths in stage 1 (finding for agent C).

Activation (founder decision, not done): in the `@platform` handler of the Caddyfile replace `import upstream platform-api:4000` by `import kx_service_split` and add the snippet. Until then the services have no public route; they are reachable only inside the compose network (drills run from the host).

## 5. Failure drill (FIXTURE_TESTED locally; kx-test run UNVERIFIED)

`node scripts/service-failure-drill.mjs` (local mode: starts both built services against a PRIVATE migrated database, flags for the provider-directory port ON; remote mode: you pass the stop and start commands for the kx-test host; refuses non-TEST hosts). Steps: baseline; stop marketplace, assert provider ready, directory search, specialties, widget route, booking core answering over its signed port; restart; stop provider, assert marketplace ready, search served from the last-known-good copy marked `degraded` and stale, an unseen query answered empty and marked, role endpoint; restart, assert recovery and live search again.

Result 19 Dec 2026, local, two real processes (`dist/main-marketplace.js`, `dist/main-provider.js`), private Postgres, synthetic only: 22 checks passed, 0 failed, 25 s.

## 6. Not verified or not done (honest list)

- UNVERIFIED: kx-test deployment of the services and a drill on kx-test (nothing deployed; the workflow and the workspace PR are unrun). The image layer build was checked with a stand-in base image only; the full platform image build was not run locally.
- NOT WIRED (501): no operation of the five core ports is contract-only any more (booking, pay and notify wired by DS-3; provider-directory.availabilitySummary and patient-identity consentCheck/guardianCheck wired by DS-5e). No caller was moved onto a port.
- The full CLINIC_LINK booking write journey and provider-site rendering are not part of the drill (they need login, a Clinic and site data); the drill proves the booking core and provider directory answer without the marketplace service. Existing integration suites cover those journeys in process.
- Services share one database (stage 4). Separate databases are agent D (stage 5).
- The Caddy snippet passed `caddy validate` (caddy:2-alpine) inside a stand-in Caddyfile that defines the same `upstream` snippet; routing itself was not exercised through Caddy.

## 7. DS-5f owner access call sites: HTTP clients and the non-transaction-bound flow (BUILT, FIXTURE_TESTED; default OFF)

**Wiring (BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS, PROVIDER_INDEX_WRITES).** The DS-5c clients are bound by `OwnerClientsModule.register(env)` to the three tokens when the token's REMOTE flag is ON (or `KIORLY_PORT_TRANSPORT=http` on the marketplace role). `serviceExtras()` puts that global module before the AppModule roots, so it wins over the owner's local global `BookingModule` bindings for an injected token (Nest global import order). The remaining call sites are the consumer services listed below; every one injects the token with `@Inject(...)` and never a Prisma delegate for the owner table. `owner-callsites.unit.spec.ts` scans every non-owner source file for each token and checks this, and checks the flag-to-token binding matrix. Flags OFF: no `OwnerClientsModule`, the local `readOnlyView` / `readView` / `updateMany` bindings stay in force, no HTTP call. A consumer module that directly imports the owner module (not just injects the token) would resolve its own import first; no consumer does today and the static test guards that the tokens stay injected.

**Non-transaction-bound flow for the typed owner access ports (PROVIDER_OWNED_ACCESS / MARKETPLACE_OWNED_ACCESS).** `remoteAccess()` no longer throws `501 TX_NOT_SUPPORTED_REMOTE` when the caller passes its local transaction client (`db`). A caller transaction cannot span two services, so:
- reads (`findMany`, `findUnique`, …) with a `db` argument are ordinary remote reads against the owner's root binding (they do not join the caller's transaction);
- writes with a `db` argument run as **idempotent intents** against the owner write port with ONE idempotency key per logical write: `owner-intent:<flowId>:<seq>:<delegate>.<op>`. The transport retries a timed-out call with the same key and the owner replays the stored answer; two writes of one flow get different keys. Without a tracked flow scope the key is `access:<uuid>` (the old root behaviour) and the call logs that no compensation is available;
- `OwnerAccessFlow` (`OWNER_ACCESS_FLOW`, bound by `OwnerClientsModule` only when a port is remote) wraps the local `prisma.$transaction`: before an `update`/`updateMany`/`delete`/`deleteMany` the port reads the rows it will change through the owner read port and registers their inverse (`update`/`updateMany` restoring only the fields the write named, through whichever of the two the owner's access allow-list permits). If the local transaction rejects — a later local write fails or the second remote write fails — the flow runs the compensations in reverse. Compensation is **best-effort and logged**: a failing compensation is logged and never hides the original error. A `create` (and `upsert`) has no port-level inverse on the current allow-list for `labOrder`, `patientAddress`, `registryBranch`, `masterOrganization`, `identityRegistration` (no `delete`/`deleteMany` op in `ACCESS_OPS`); rollback logs `no port-level compensation` and the created row stays applied;
- call sites changed to the optional flow (each keeps its original `prisma.$transaction(...)` when the flow is absent, i.e. flags OFF): `address.service.ts`, `diagnostics/lab-orders.service.ts`, `leads/lead-onboarding.service.ts`, `leads/lead-reveal.service.ts`, `organization-registry/organization-registry.service.ts`, `organization-registry/identity-governance.service.ts` (approve), `passport-v2-g4/provider-identity.service.ts`, `passport-v2-g4/provider-transition.service.ts` (takeEffect), `provider-registry/provider-registry.service.ts` (endAffiliation), `relationships/credentials.service.ts` (setStatus), `relationships/lifecycle.service.ts` (decideDispute, close). Read-only tx-bound uses (`surgical-care` → `credentials.assertCredentialsAllow`, `identity-support` helpers) need no flow and work over the remote read port.
- This is not a durable saga: there is no local intent outbox; a process crash between a committed remote write and the local commit/rollback loses the compensation, and restoring prior values can overwrite a concurrent change made after the snapshot. Default OFF; flags OFF leaves the single in-process transaction exactly as before.

**Open questions for the coordinator.** (1) durable intent/outbox + compensation worker (and reconcile query) vs. the in-process best-effort compensation above; (2) whether to add a narrow compensation-only delete/soft-delete to the owner access allow-list, or make tx-bound `create` fail closed until then; (3) the isolation weakening of tx-bound reads is accepted only while both services share the TEST database and flags are off by default.

Tests: `owner-access-flow.unit.spec.ts` (contract over signed HTTP: no 501 for `tx`, one intent key per write, replay with the same key executes once, compensation after a failing local step and after a failing second remote write, `updateMany` multi-row restore, compensation failure logged without hiding the original error, `create` without inverse logged, unscoped write warning, flags-OFF path unchanged one-argument `$transaction`), `owner-callsites.unit.spec.ts` (every consumer injects the token; flag matrix), updated `owner-ports.unit.spec.ts` (accepted `tx` instead of the old 501).

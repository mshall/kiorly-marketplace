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

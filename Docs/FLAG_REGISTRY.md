# Feature flag registry: how a flag reaches the Control Center

**Rule: adding a flag = add it to the catalogue (and to `@kiorly/contracts` if a product reads it). Nothing else.** No seed run, no definition migration.

## Where the truth lives
- **Code catalogue** (`apps/api/src/control-plane/flag-catalogue.ts`, `FLAG_CATALOGUE`): what a flag is (product, class, scopes, dependencies, whenOff, launch lock, gate ids, money path, edition). Keys that `@kiorly/contracts` publishes and this file does not define itself are derived from the contracts catalogue automatically.
- **Database** (`FlagDefinition`): one row per key. The Control Center list (`GET /admin/flags`) reads these rows, filtered by `ownsFlagProduct` for the caller's console.
- **Values and gates** (`FlagValue`, `FlagGateEvidence`): decisions by people. Never written by any sync.

## The sync (`FlagDefinitionSyncService`)
- Runs on API boot (not awaited, so boot never waits on it or fails because of it) and re-checks every 10 minutes; a failed run is logged and retried after 60 s.
- Upserts a `FlagDefinition` for every catalogue key (legacy `kiorex.*` aliases and `<pattern>` keys excluded), compares only the definition fields, and updates a row only when it differs.
- One transaction under `pg_try_advisory_xact_lock`: several tasks starting together take turns; a task that cannot get the lock skips.
- Moves the control-state version (and tells products once) **only when a definition actually changed**.
- Never writes `FlagValue`, gate evidence, value audit rows or product keys. Launch-locked keys stay OFF until a human records the gate (MFA step-up).
- `FLAG_DEFINITION_SYNC=off` disables it; it is off under `NODE_ENV=test` unless `on` (specs call `syncNow()`).

## Drift guard
- `GET /admin/flags/definition-drift` (super admin, read-only): keys in code with no row, rows that differ, rows with no catalogue entry (run-time registered). `drift` is 0 when healthy.
- `GET /health/ready` (internal callers) carries `flagDefinitions`: last run, last error, created/updated counts, drift.
- CI: `flag-definition-sync.unit.spec.ts` (empty-database plan = one row per catalogue key; every `@kiorly/contracts` flag key and every `flag-rename.baseline.json` flag has a catalogue entry; idempotence) and `test/flag-definition-sync.int.spec.ts` (real database: definitions only, concurrent runs, repair, failure recovery, admin list shows the keys). A catalogue/contracts/sync disagreement fails CI.
- `flag-rename.baseline.json` records class/scope/lock of the renamed flags; a new flag does not need an entry unless it is a rename.

## Contributor checklist
1. Add the key to `FLAG_CATALOGUE` (or to the contracts `flags/catalogue.json`, bump the contracts version, vendor the tarball).
2. Launch-locked and default OFF for anything with a gate; add the gate text.
3. Run `npm run test:unit -w apps/api -- flag-` .
4. Do not add a `FlagDefinition` migration; do not run the dev seed against a deployed environment.

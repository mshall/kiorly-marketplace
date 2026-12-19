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

## Launch-gate registry (founder rule, 18 Dec 2026)

Every launch-locked flag (`launchLocked`, class `LAUNCH_LOCKED` or a gated `AI` flag) names at least one gate id, and every gate id is a first-class record in
`apps/api/src/control-plane/gate-catalogue.ts` (table `LaunchGate`, seeded by migration `20271220600000_launch_gate_registry`).

A gate record has: `id`, `nameEn`/`nameAr`, `descriptionEn`/`descriptionAr` (what it is), `whyEn`/`whyAr` (the risk or rule it protects), `approver` (founder super-admin with MFA step-up, plus the review that must precede it: counsel, clinical, technical) and `requirementEn`/`requirementAr`. The flags a gate unlocks are derived from the flags that list it, never typed.

- Flags with their own `gateIds` in `flag-catalogue.ts` keep them (GDN1 for dental, GHV1+GHV2, GKN1, ...). Flags that listed none receive their gate from `ASSIGNMENT` in `gate-catalogue.ts` (for example `PASSPORT_SCALE_01` for the clinic, pharmacy, lab and radiology Passport flags); `dental.passport_portal` stays on GDN1; `nursing.passport_portal` (product `kiorly-nurse`, its own Passport product, not part of Clinic) has its own gate `NURSING-PASSPORT`.
- `GET /admin/gates` serves the records; the Gate dialog lists only the flag's own gates (missing first, so its own gate is preselected) with name, and an info button opens a popup (id, name, what, why, unlocked flags, approver and step-up). The Launch gates tab shows id, name, description, unlocked flags and the same info button.
- Recording evidence is unchanged and human-only (super admin, MFA step-up). Evidence for an id the flag does not list is refused (`GATE_ID_NOT_REQUIRED`); evidence for the flag's own gate makes it effective on the next read.
- CI rule: `gate-catalogue.unit.spec.ts` fails when a launch-locked flag has no gate id, a gate id is not defined, a gate lacks name, description, why or approver text in both languages, a gate unlocks no flag, or the seeding migration misses a gate id. To add a gated flag: add it to the flag catalogue with `gateIds` (or an `ASSIGNMENT` entry), define a new gate in `GATE_CATALOGUE` if none fits, and add its row to a new additive migration.
- Changing the gate of a flag that already has evidence under another gate id leaves that flag awaiting its new gate until a human records it (fail closed); nothing is re-labelled by code.

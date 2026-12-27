# Generated baseline pair for the new per-service databases

Additive. Does not replace `prisma/migrations` (the 234-migration history) or any live ledger, and never touches an existing database.

| Path | What |
|---|---|
| `<db>/migrations/00000000000000_baseline` | `prisma migrate diff --from-empty` of the derived per-database schema |
| `<db>/migrations/…_baseline_supplement` | frozen raw-SQL objects Prisma does not model (extensions, trigger functions, CHECK, raw indexes, triggers) |
| `platform/migrations/00000000000001_empi_unmanaged` | the raw-SQL kernel tables (EMPI) as their own ledger entry, before the supplement |
| `<db>.manifest.json` | SHA-256 of each file, expected object counts of a fresh install, schema fingerprint |
| `<db>.check-constraints.json` | criterion 7 golden: every CHECK of a fresh install (table, name, definition, validated); a NOT VALID entry carries `expires` + `reason`; judged exactly by the shared judge (backend-components, pinned in `libs.lock.json` `checkConstraintJudge`), no allowlist |
| `<db>.drift-allowlist.json` | reviewed known differences: installed database to derived schema, and history to generated database |

Databases: `marketplace`, `platform`. The Provider repository keeps its own pair.

```
node scripts/data-split-baseline.mjs verify <db>     offline: baseline regenerates byte-identical, manifest equals files
node scripts/data-split-baseline.mjs generate <db>   scratch Docker (127.0.0.1, removed on exit): rewrite the pair and manifest from the 234 history migrations
node scripts/data-split-baseline.mjs scratch <db>    scratch Docker: determinism, fresh install, ledger, counts, drift allowlists, mutants
node scripts/data-split-baseline.mjs checks <db>     scratch Docker: rewrite <db>.check-constraints.json from a fresh install (a NEW NOT VALID entry needs expires + reason added by hand)
node --test scripts/data-split-baseline.test.mjs     pure tests (+ W657_SCRATCH=1 for the scratch run)
```

Never hand-edit the migration files or the manifest: change the model, then regenerate and review the diff. A new raw-SQL object enters through an incremental migration (`data-split.mjs migration-new`), not through the supplement.

# Flag-key rename: `kiorex.*` becomes `kiorly.*`

Founder rule, 12 Dec 2026 ("no kiorex anywhere"), name map N10. 60 flag keys. Additive and compatible; evidence labels: BUILT, FIXTURE_TESTED (see the bottom).

## What changed

| Layer | Behaviour |
|---|---|
| Catalogue (`flag-catalogue.ts`) | Stores `kiorly.<name>`. `RENAMED_FLAG_SUFFIXES` (60) pins the set; `FLAG_ALIASES` maps `kiorex.<name>` to `kiorly.<name>`. Class, scopes, lock, money-path, gate ids, product and dependencies are unchanged (baseline test). |
| Reads and writes | `canonicalFlagKey()` runs before every evaluate, set-value, gate record/revoke, request and audit query. The old key is accepted on the admin API, in code and in the public `flags/effective` map for one release. |
| Admin list, gate board, requests, dashboards | Show `kiorly.*` only. Legacy rows are hidden, never deleted. |
| Migration `20271216090000_flag_keys_kiorly_additive` | Inserts the new definitions, values, gate evidence, audit rows and change requests (ids prefixed `kl_`), `ON CONFLICT DO NOTHING`. No UPDATE, DELETE or DROP of data. Idempotent. Copies gate evidence that humans recorded; never creates any. |
| Mid-deploy safety | The evaluator reads legacy value rows for a key the new name has no row for, and counts legacy gate evidence. A new-key row (even an explicit ON) always wins. A new pod before the migration, or an old pod after it, therefore never loses an OFF and never opens a locked flag. Locked flags still need gate evidence. |
| Product snapshots and pushes | Still carry the legacy names on the wire (`wireFlagKey`, default `legacy`). The products (live Clinic pilot, Pharmacy, Lab, Radiology, Dental) ship the contracts catalogue with `kiorex.*` and resolve dependencies by them. Set `FLAG_WIRE_KEY_NAMES=kiorly` only after every consumer accepts the new names. |
| Public `flags/effective` | Serves both names with the same decision. `FLAG_EFFECTIVE_LEGACY_KEYS=off` drops the old names. |

## Rollout order

1. Deploy this build (the migration runs on boot, `migrate deploy`).
2. Verify on kx-test: admin flag list shows `kiorly.*`, ON/OFF unchanged against `_docs/flags/FLAG_INVENTORY.json` in the workspace (163 ON / 112 KEEP_OFF).
3. Contracts release adds `aliases` per flag (follow-up), then each product adopts the alias, then flip `FLAG_WIRE_KEY_NAMES=kiorly`.
4. Next release: drop the aliases and the legacy rows.

## Not renamed (listed, on purpose)

- Flag **product** value `kiorex` (FlagDefinition.product, ProductRegistration.product, `ff_kiorex_dev`, `BUSINESS_FLAG_PRODUCTS` / `flagOwner` logic): a registration and signing identity, not a key prefix. Follow-up with the contracts release.
- Legacy `Brand` wire value `'kiorex'` in `auth/internal-roles.ts`, communications product `kiorex`, pay product `kiorex`.
- Postgres setting `kiorex.ledger_demo_purge` (a GUC, not a flag).
- `@kiorly/contracts` (vendored 1.88.0) still publishes `FLAGS.KIOREX_*` and `kiorex.*` keys; the platform resolves them through the alias. Contracts rename is a versioned release in its own repo.

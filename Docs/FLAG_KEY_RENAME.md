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
3. Done (libs hard cutover, `@kiorly/contracts` 2.0.0): the wire keys are `kiorly.*`, `canonicalFlagKey` and the shim file are deleted, `FLAGS.KIORLY_*` is used directly. Every product must bump in the same window (marketplace first on kx-test); there is no alias on the wire.
4. Next release: an additive migration drops the legacy `kiorex.*` flag rows once all products are on 2.0.0 and the mid-deploy fallback has been removed.

## Not renamed (listed, on purpose)

- Flag **product** value `kiorex` (FlagDefinition.product, ProductRegistration.product, `ff_kiorex_dev`, `BUSINESS_FLAG_PRODUCTS` / `flagOwner` logic): a registration and signing identity, not a key prefix. Follow-up with the contracts release.
- Legacy `Brand` wire value `'kiorex'` in `auth/internal-roles.ts`, communications product `kiorex`, pay product `kiorex`.
- Postgres setting `kiorly.ledger_demo_purge` (a GUC, not a flag).
- `@kiorly/contracts` 2.0.0 publishes `FLAGS.KIORLY_*` and `kiorly.*` keys only (the previous bullets about legacy wire names describe the state before the libs hard cutover).

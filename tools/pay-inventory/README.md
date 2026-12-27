# Pay-ledger reach inventory and count ratchet (AH-C2 P12-16 PR-1)

Read-only, offline static inventory of how the Marketplace and the pinned `@kiorly/platform` source reach the **19 Pay-ledger money tables** (`apps/api/boundaries/table-database-map.json` → `payLedger.models`: `PaymentIntent` and the other 18). It is the reproducible successor of the static inventory in Clinic `_docs/separation/AH_C2_P12_16_PAY_OWNER_INVENTORY_2026-12-27.md` (W799, appendix A) and the CI ratchet PR-1 of its PR split: **the count may not grow**.

Nothing here changes product code, a database, a flag, a gate, a pin or a deployment. The tool is CODE-READ only: it never executes scanned code, never opens a socket and never reads a database.

## Commands

```bash
# needs the pinned @kiorly/platform source: npm ci, or node scripts/bootstrap.mjs + the node_modules/@kiorly/platform link (see .github/actions/setup)
node tools/pay-inventory/pay-ledger-reach.mjs --check                 # CI: compare a fresh scan with the committed snapshot
node --test tools/pay-inventory/pay-ledger-reach.test.mjs             # offline tests (fixtures + real-tree pins)
node tools/pay-inventory/pay-ledger-reach.mjs --strict                # also fail on warnings (lowered/stale entries, moved pin)
node tools/pay-inventory/pay-ledger-reach.mjs --out report.json       # write the JSON report
node tools/pay-inventory/pay-ledger-reach.mjs --write-baseline        # regenerate pay-ledger-reach-baseline.json (after review only)
node tools/pay-inventory/pay-ledger-reach.mjs --platform-dir <dir>    # scan another @kiorly/platform src directory (default: platformSrcDir())
```

Exit codes: `0` pass, `1` ratchet violated (or a warning under `--strict`), `2` usage or input error.

CI runs the tests and `--check` in the `api` job (`.github/workflows/ci.yml`, after the unit step, where setup has just built the pinned platform package).

## What is counted

| Class | Rule | Kind |
|---|---|---|
| `delegates` | `(camelCase delegate \| PascalCase model)` + optional chaining + Prisma operation. One site per call expression; two calls on one line are two sites. | `find*` / `count` / `aggregate` / `aggregateRaw` / `groupBy` = **read**; `create*` / `update*` / `upsert` / `delete*` = **write** |
| `rawSql` | An SQL keyword immediately followed by the table name (quoted Prisma model `"PaymentIntent"` or snake_case `payment_intent`, optionally schema-qualified). One site per keyword + table mention. | `FROM` / `JOIN` / `INTO` = **read**; `INSERT INTO` / `UPDATE` / `DELETE FROM` / `TRUNCATE [TABLE]` / `ALTER TABLE` / `DROP TABLE` / `MERGE INTO` = **write** |

Three scopes:

| Scope | Root | Why |
|---|---|---|
| `platform` | `node_modules/@kiorly/platform/src` at the `libs.lock.json` pin (built from `kiorly-backend-components`; `--platform-dir` overrides) | the Pay owner engine and the other shared modules (the W799 backend-components column) |
| `marketplace` | `apps/api/src` | Marketplace-resident zone code: the residue that P12-16 PR-4/PR-5 removes |
| `tooling` | `apps/api/prisma/**/*.ts` (no `generated/`, no `.sql`) | demo seed/reset TypeScript tooling; a reviewed exception that may not grow |

Not scanned: `*.spec.ts`, `*.test.ts`, `*.d.ts`, `*.fake-db.ts` test doubles (in particular `pay-orchestrator.fake-db.ts`), the generated Prisma client output (`prisma/generated` and `prisma/generated-split` under `apps/api/src` or `apps/api/prisma`, written by `prisma generate` in CI; skipped in every scope — otherwise the CI `api` job's generated `apps/api/src/prisma/generated/internal/class.ts` would be counted as Marketplace source), `.sql` migrations, `apps/api/test*`, `apps/api/scripts`, every table outside `payLedger`, nested `include`/join reads of another money table, comments (blanked, newlines kept so line numbers stay exact).

## Ratchet

The committed snapshot `pay-ledger-reach-baseline.json` (schema `ah-c2-pay-ledger-reach-baseline/1`) stores every site with `scope`, `file`, `model`, `op`/`kind`, `line` and the platform pin. `--check` aggregates the baseline and a fresh scan by `(via, scope, file, model, kind)` and fails on:

- a key **not in the baseline** (a new site), or
- a count **above** the baseline (a raised site).

Lower counts and vanished (stale) sites are warnings; `--strict` turns warnings into failures so the baseline shrinks with the code. A platform pin that differs from the snapshot pin is a warning (the snapshot is stale) and fails only under `--strict`. The model list must equal `payLedger.models` (19 names, same order); a drift fails and is never absorbed silently. `line` is informational.

**Regeneration policy:** `--write-baseline` only to lower counts or to record a reviewed finding. A platform pin bump should regenerate the snapshot in the same reviewed PR (the diff then shows the owner-engine delta). Never add a `marketplace` or `tooling` site to the baseline: route the read through the owner port/command instead (P12-16 PR-2 adds `payReads.getPostedByIds`, `sumDepositOutcomes`, `listByBookingIds`, `getReceiptFacts`, `getPatientPaymentView`; PR-3 adds `bookingsWithCaptured` and `refundFactsByIds`; PR-4 wires them).

## Inventory at `@kiorly/platform` 0.64.0 (pin `1d965135`, Marketplace main `7eb4eba0`)

CODE-READ, measured by this script; the committed baseline is this scan. Evidence labels: **BUILT**, **FIXTURE_TESTED** (offline fixture tests), **CODE-READ** (the counts). Not a P12-16 closure criterion and nothing here is DEPLOYED.

| Scope | Delegate sites | Raw SQL sites |
|---|---|---|
| `platform` (owner engine + shared) | 342 (217 read, 125 write) in 29 files | 20 (20 read) in 3 files |
| `marketplace` (`apps/api/src`) | 1 (1 read) in 1 file | 5 (5 read) in 3 files |
| `tooling` (`apps/api/prisma/**/*.ts`) | 10 (3 read, 7 write) in 2 files | 7 (2 read, 5 write) in 1 file |
| **Total** | **353 (221 read, 132 write) in 32 files** | **32 (27 read, 5 write) in 7 files** |

Delegates per model (all scopes):

| Model | Sites | Read | Write | Files |
|---|---:|---:|---:|---:|
| LedgerEntry | 7 | 7 | 0 | 5 |
| LedgerTx | 15 | 10 | 5 | 7 |
| PayFraudAssessment | 3 | 1 | 2 | 1 |
| PayKillSwitch | 10 | 7 | 3 | 3 |
| PayLink | 6 | 3 | 3 | 1 |
| PayLinkIssue | 18 | 9 | 9 | 4 |
| PayMatchSignal | 7 | 3 | 4 | 1 |
| PaymentAttempt | 25 | 14 | 11 | 7 |
| PaymentDispute | 16 | 13 | 3 | 7 |
| PaymentIntent | 148 | 89 | 59 | 25 |
| PaymentMethodToken | 8 | 5 | 3 | 2 |
| PayOrgProviderPref | 2 | 1 | 1 | 1 |
| Payout | 23 | 17 | 6 | 9 |
| PayRoutingDecision | 5 | 4 | 1 | 4 |
| PayWebhookInbox | 11 | 5 | 6 | 1 |
| PspSetting | 4 | 3 | 1 | 1 |
| PspSettlementFile | 5 | 4 | 1 | 2 |
| PspSettlementLine | 8 | 4 | 4 | 3 |
| Refund | 32 | 22 | 10 | 11 |

`PaymentIntent` at the pin, by scope: `platform` **145 sites (88 read, 57 write) in 22 files** — the W799 recorded 88 reads / 57 writes / 145 sites / 22 files reproduce exactly (the test double `pay-orchestrator.fake-db.ts` is excluded; including it would add one site), and the per-file totals match W799 section 2.3 (e.g. `pay/pay.service.ts` 63, `pay/orchestration/pay-orchestrator.service.ts` 37, `pay/orchestration/pay-control-center.controller.ts` 7, `pay/pay-reads.handle.ts` 6); the 8 caller reads outside `pay` are commissions 2, enterprise-ops 1, family-hub 1, finance-documents 1, ops 2, patient-pay 1. Line numbers moved since `e1b680de` (the source grew) and are informational. Across all scopes `PaymentIntent` is 148 sites (89 read, 59 write) in 25 files: add the 1 Marketplace delegate and the 2 demo-tooling writes.

The Marketplace residue is exactly the hazards W799 named:

| Class | Site | Finding |
|---|---|---|
| delegate | `apps/api/src/revenue-assurance/ra-finance.service.ts:174` `PaymentIntent.findUnique` | M-1: the in-transaction fallback removed by PR-4 |
| raw SQL | `growth/rewards/reward-expiry.job.ts:73` and `:75` `FROM "PaymentIntent"` | M-2: replaced by N-6 `bookingsWithCaptured` |
| raw SQL | `growth/corporate/corporate-benefit.service.ts:131` `FROM "PaymentIntent"` | M-3: replaced by N-6 |
| raw SQL | `growth/rewards/reward-reconcile.job.ts:56` `FROM "PaymentIntent"`, `:65` `FROM "Refund"` | M-4: replaced by N-7 `refundFactsByIds` |

The extension to the other 18 tables found the counts section 5 left UNVERIFIED: e.g. `commissions` reads `Payout` (4 delegate sites: `commission-query.service.ts:100` count + findMany, `:156`, `commission-settlement.service.ts:31`) plus `LedgerTx`, `PspSettlementLine` and `PaymentIntent`; `ops/executive-dashboard.service.ts` has 6 aggregates (`LedgerEntry` x2, `Refund`, `PspSettlementLine`, `PaymentDispute` x2) and `ops/internal-dashboards.service.ts` 4 (`LedgerTx.count`, `Payout.groupBy`, `Refund.groupBy`, `PspSettlementFile.findFirst`); `patient-pay.service.ts` reads `PaymentMethodToken` and `Refund` delegates as well as `PaymentIntent`. These are recorded as findings in the snapshot, not converted here.

Raw SQL in the owner and tooling scopes (for the record): `platform` 20 mentions in `accounting-period/pg-ledger-reader.ts` (2), `pay/pay-reconcile.service.ts` (14), `pay/pay.service.ts` (4: two `FROM "PaymentIntent"` and `LedgerEntry`/`LedgerTx` at :1117); `tooling` 7 mentions in the `demo/seed-demo.ts` reset (5 writes, 2 reads); `marketplace` the 5 above.

## Lower bound (not waived)

The ratchet sees static delegate syntax with the known receivers/aliases pattern and literal SQL keyword + table spellings. It does **not** see: dynamic delegates (`prisma[name]`), receivers under other identifiers, `include`/join reads of another money table, raw SQL built at runtime or via string concatenation (only keyword + table in literal text is seen), other spellings/schemas, SQL DDL in `.sql` migrations, the generated Prisma client, spec/test/test-double files, `apps/api/scripts`, other tables. A non-SQL string that reads like SQL naming a money table can be a false positive and is reported, never hidden. The `platform` scope is the installed package source at the `libs.lock.json` pin, not an arbitrary branch.

## Relation to P12-16

PR-1 (this tool) is the inventory and ratchet only. It does not add any `payReads` operation and does not convert any site: N-1..N-5 (PR-2) and N-6/N-7 (PR-3) live in `kiorly-backend-components`; the wiring, fallback removal, raw-SQL replacement and sagas (PR-4), the unmount/route move (PR-5) and the TEST-image tests (PR-6) are separate. Until they land the counts above are the baseline; afterwards the ratchet requires lowering the baseline, never raising it.

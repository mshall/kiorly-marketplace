# Subscription downgrade credits (D-61)

**Status:** BUILT / FIXTURE_TESTED (pure policy + ledger engine + unit tests; migration verified on scratch PostgreSQL 17).
**Directive (founder, 19 Dec 2026):** "Approve fair unused-value credit on eligible subscription downgrades. Use transparent prorated calculations and an auditable subscription credit ledger. Prevent double credits and unintended cash withdrawal."

## What existed before this slice

- Marketplace does **not** own subscriptions, invoices or revenue recognition. Products own their billing source of truth and Marketplace reads signed projections (see [BILLING_READ_CONTRACTS.md](BILLING_READ_CONTRACTS.md), FIN-01).
- There was **no downgrade, proration, unused-value or subscription-credit code in Marketplace**. The Control Center commercial lifecycle marks `subscriptionMutation` as `RESIDUAL` for every vertical (`apps/api/src/ops/control-center-commercial-lifecycle.ts`), and `renewal-retention-contracts.ts` records that plan downgrades are product billing events.
- Offers apply to **new** subscriptions only and never reprice an existing subscription (`apps/api/src/site-plans/offers.ts`). The Pay ledger is the patient-deposit ledger and has no subscription credit account.
- So before D-61 a Marketplace-side downgrade had no fair unused-value calculation and no credit ledger at all.

## What this slice adds

A Marketplace **subscription credit grant kernel** in the existing `site-plans` bounded context:

| Artefact | Path |
|---|---|
| Pure policy: eligibility + deterministic proration | `apps/api/src/site-plans/subscription-credit-policy.ts` |
| Append-only ledger engine, store port, idempotency and cash guard | `apps/api/src/site-plans/subscription-credit-ledger.ts` |
| `SubscriptionCreditService`, `PrismaSubscriptionCreditStore` | `apps/api/src/site-plans/subscription-credit.service.ts` |
| Unit tests (26) | `apps/api/src/site-plans/subscription-credit.unit.spec.ts` |
| Prisma model `SubscriptionCreditLedgerEntry` | `apps/api/prisma/schema.prisma` (tail, additive) |
| Migration (table, unique indexes, CHECK, append-only trigger) | `apps/api/prisma/migrations/20271222184500_subscription_credit_ledger/migration.sql` |

`SubscriptionCreditService` is a provider/export of `SitePlansModule` and is exported from `site-plans-public.ts`. **No HTTP route, controller, UI or live downgrade hook is added.** Nothing in the existing request path changes.

### Boundary (no competing billing ledger)

The ledger records **only** an approved credit-grant decision and its calculation basis. It never stores subscription state, invoices, MRR, revenue recognition or cash. Product billing remains the source of truth for subscription lifecycle, invoicing and applying the credit to a future charge. FIN-01 rule 4 stands.

## Eligibility (policy `subscription-credit-downgrade-v1`)

All facts are supplied by the caller (a future signed product hook verified against the billing SoT); nothing is read from the public catalogue and nothing is defaulted.

1. Same subscription, different plan ids; `toPlanPriceMinor < fromPlanPriceMinor` — an upgrade or an equal-price plan change is refused (`NOT_A_DOWNGRADE`).
2. Same billing interval (`MONTHLY` or `ANNUAL`) and one ISO 4217 currency. A MONTHLY↔ANNUAL change is a re-contract and refused (`INTERVAL_CHANGE_NOT_SUPPORTED`).
3. `0 < paidMinor <= fromPlanPriceMinor`: the amount **actually paid** for the current period (after discounts, excluding tax) is used, never list price as the old value. A paid amount above list is refused (`PAID_AMOUNT_EXCEEDS_LIST_PRICE`).
4. The downgrade takes effect inside the current prepaid period: `periodStart <= effectiveAt < periodEnd` (`OUTSIDE_PAID_PERIOD` otherwise). Amounts are integers in minor units within the PostgreSQL INTEGER range; invalid input is refused (`INVALID_INPUT` / `INVALID_INTERVAL` / `INVALID_CURRENCY`).
5. If the computed credit is zero or negative, nothing is posted (`NO_CREDIT_DUE`).

## Transparent proration

Proration is pro rata temporis over the **exact period length in UTC milliseconds** (never calendar days, 30-day months or a price catalogue approximation). Instants must be `Date`s or ISO-8601 strings with an explicit timezone.

```
periodMs             = periodEnd − periodStart
remainingMs          = periodEnd − effectiveAt
oldPlanUnusedMinor   = roundHalfUp(paidMinor          × remainingMs / periodMs)
newPlanUnusedMinor   = roundHalfUp(toPlanPriceMinor   × remainingMs / periodMs)
creditMinor          = oldPlanUnusedMinor − newPlanUnusedMinor     (must be > 0)
```

- **Rounding:** exact integer half-up to the nearest minor unit, applied independently to each side; ties go up (0.5 → 1, 2.5 → 3), never banker's rounding. Arithmetic is BigInt because `paidMinor × remainingMs` for an annual period exceeds `Number.MAX_SAFE_INTEGER`; no floating point is used.
- **Fairness:** old value is what the subscriber actually paid; the target plan's unused value for the same remaining time is subtracted because the subscriber still receives that value. Therefore `creditMinor <= oldPlanUnusedMinor <= paidMinor` always — the credit can never exceed the unused value actually paid.
- **Rounding per side** is intentional: `round((a−b)·f)` can round up to one more minor unit than the customer is owed.

### Worked examples

| Case | Period / remainder | paid | from list | to list | old unused | new unused | credit |
|---|---|---|---|---|---|---|---|
| Half of a 30-day month | 30 d / 15 d | 100,000 | 100,000 | 50,000 | 50,000 | 25,000 | **25,000** |
| 10 of 30 days remain | 30 d / 10 d | 100,000 | 100,000 | 50,000 | 33,333 | 16,667 | **16,666** |
| Half-up tie | 30 d / 15 d | 100,001 | 100,001 | 50,000 | 50,001 (50,000.5 → up) | 25,000 | **25,001** |
| Discounted old plan | 30 d / 15 d | 80,000 | 100,000 | 50,000 | 40,000 | 25,000 | **15,000** |
| Downgrade at period start | 30 d / 30 d | 100,000 | 100,000 | 50,000 | 100,000 | 50,000 | **50,000** |
| Target is free | 30 d / 15 d | 100,000 | 100,000 | 0 | 50,000 | 0 | **50,000** |
| Deeply discounted old plan | 30 d / 15 d | 10,000 | 100,000 | 50,000 | 5,000 | 25,000 | refused: `NO_CREDIT_DUE` |
| Annual large amounts (BigInt) | 365 d / 184 d | 2,000,000,000 | 2,000,000,000 | 1,000,000,000 | 1,008,219,178 | 504,109,589 | **504,109,589** |

## Ledger invariants (`SubscriptionCreditLedgerEntry`)

- **One immutable POSTED row per credit**, with the full basis: `policyVersion`, `kind = DOWNGRADE_UNUSED_VALUE`, `status = POSTED`, `rounding = HALF_UP_MINOR_UNIT`, subscription/plan ids, `periodInterval`, currency, `periodStart/End/effectiveAt`, `remainingMs`/`periodMs`, `fromPlanPriceMinor`/`toPlanPriceMinor`/`paidMinor`, `oldPlanUnusedMinor`/`newPlanUnusedMinor`/`creditMinor`, `ledgerOnly = true`, `cashWithdrawalAllowed = false`, `sourceInvoiceRef` (payment/invoice evidence), `reason`, `recordedBy` (verified server actor), `createdAt`, and `idempotencyKey`.
- **Double-credit guard 1 — idempotency:** `idempotencyKey` is UNIQUE. Replaying the same key with the same credit facts returns the existing entry (`REPLAYED`) and writes nothing. Reusing the key with different facts is refused (`IDEMPOTENCY_KEY_REUSED`).
- **Double-credit guard 2 — one credit per subscription period:** `(subscriptionId, periodStart, periodEnd)` is UNIQUE under the name `SubscriptionCreditLedgerEntry_period_key` (an explicit short name; PostgreSQL truncates longer identifiers). A second credit for the same period with any key is refused (`ALREADY_CREDITED_PERIOD`); a later period or another subscription is allowed. A second downgrade inside the same period needs manual review, never an automatic second credit.
- **Concurrency:** the service only ever INSERTs. The database unique indexes decide a race; on `P2002` the store re-reads the winner and the engine answers `REPLAYED`, `IDEMPOTENCY_KEY_REUSED` or `ALREADY_CREDITED_PERIOD`. It never updates or overwrites.
- **Append-only at the database:** a `BEFORE UPDATE OR DELETE` trigger raises `SUBSCRIPTION_CREDIT_LEDGER_APPEND_ONLY` (same pattern as the Pay ledger migration `20270506091500`). No code path exposes update/delete.
- **Shape CHECK:** the database also refuses a row unless `creditMinor > 0`, `creditMinor = oldPlanUnusedMinor − newPlanUnusedMinor`, `oldPlanUnusedMinor <= paidMinor`, `paidMinor <= fromPlanPriceMinor`, `toPlanPriceMinor < fromPlanPriceMinor`, `remainingMs <= periodMs` and the millisecond fields match the timestamps; it locks `ledgerOnly = true`, `cashWithdrawalAllowed = false`, `status = 'POSTED'`, `rounding`, `policyVersion` and non-empty evidence/actor fields.
- **No cash withdrawal:** there is no payout, refund, transfer or withdrawal column or method. `SubscriptionCreditService.withdrawAsCash()` and `refuseSubscriptionCreditCashWithdrawal()` always throw `CASH_WITHDRAWAL_NOT_ALLOWED`. A credit can only be applied to future subscription charges by the billing SoT (application to an invoice is not implemented here).

## Verification performed

- Focused unit tests: `cd apps/api && NODE_OPTIONS='--experimental-vm-modules --max-old-space-size=4096' npx jest --selectProjects unit --testPathPatterns subscription-credit` → **26/26 passed**.
- Regression run of `site-plans`, `module-boundaries`, `naming-gate`: **9 suites, 92/92 passed**.
- `npx prisma7 validate`, `npx prisma7 generate`, and `npx tsc --noEmit -p tsconfig.json` (apps/api) → pass.
- Migration applied to a throwaway PostgreSQL 17 database on the local test server: valid insert OK; duplicate `idempotencyKey`, duplicate subscription period, UPDATE and DELETE refused; `cashWithdrawalAllowed = true`, `ledgerOnly = false`, inconsistent credit arithmetic, `paidMinor > fromPlanPriceMinor` and inconsistent `remainingMs` refused by the CHECK. Scratch database dropped afterwards.
- `prisma migrate diff --from-empty --to-schema` emits the same table and index names as the hand-written migration (the CHECK and Trigger are additive database guards Prisma does not model).

## Residual (not in this slice)

- No caller yet: Marketplace has no subscription mutation/downgrade door, so no product downgrade event is wired. A product signed-hook/event caller must verify `paidMinor`, prices and `sourceInvoiceRef` against the billing SoT before calling `postDowngradeCredit`; actor identity must come from the verified session, never the request body.
- Applying a posted credit to a future subscription charge/invoice, credit balance display, expiry and reversal/compensation policy are future work. The ledger has no reversal path today; a wrong posting is corrected by a new reviewed decision, never by UPDATE/DELETE.
- No flag: the kernel is inert until a caller exists, so live subscription behaviour is unchanged. Any later HTTP exposure needs the existing role/flag gates and route-classification updates.

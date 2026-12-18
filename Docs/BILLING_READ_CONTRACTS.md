# FIN-01 — Cross-vertical Business SaaS billing read contracts

**Status:** BUILT / FIXTURE_TESTED (Marketplace contract + read facade)  
**Requirement:** FIN-01 authoritative cross-vertical billing read contracts  
**Related:** Control Center executive SaaS projections ([CONTROL_CENTER.md](CONTROL_CENTER.md) Workstream B / PR #206)

## Rules (do not regress)

1. **Org count × catalogue price is NOT authoritative contracted MRR.** Label it `contracted_estimated` / `authority: estimated` only.
2. Preserve revenue kinds: `contracted_estimated` | `contracted_authoritative` | `recognized` | `cash` | `unavailable`.
3. **Never fabricate zeros** for unavailable fields — emit `null` + `reasonCode` + `limitation`.
4. **No competing ledger** in Marketplace. Business products own their billing SoT and must work without Marketplace for renewals/charges.
5. Marketplace reads only via **approved** partner APIs / events / projections (today: Pharmacy/Lab plans overview; Pay `SAAS:*:SALES` cash).

## Contract surface

| Artefact | Path |
|---|---|
| Pure contracts + registry + assemblers | `apps/api/src/ops/billing-read-contracts.ts` |
| Unit specs | `apps/api/src/ops/billing-read-contracts.unit.spec.ts` |
| Nest facade | `BillingReadService` + `GET …/control-center/billing-subscriptions` |
| Schema ids | `kiorly.billing-subscription-projection.v1`, `kiorly.billing-estimated-aggregate.v1`, `kiorly.billing-read-snapshot.v1` |

### Per-org projection fields

`canonicalOrgId`, `subscriptionId`, `subscriptionStatus`, `product`, `vertical`, `country`, `currency`, `planVersion`, `contractualTerms`, `contractedRecurringMinor`, `billingInterval`, `effectiveAt`, `trialEndsAt`, `renewalAt`, `discounts`, `addOns`, `invoiceRefs`, `cancelExpandContract`, `revenueKind`, `authority`, `sourceFreshness`, `reasonCode`, `limitation`, `asOf`.

Today **every vertical returns zero per-org rows** from Marketplace; slots are listed under `unavailable` until a signed product billing-projection API exists.

### R11-06 snapshot completeness (additive)

`validateBillingSnapshot` still requires the existing v1 envelope (`schema`, `asOf`, `market`, `subscriptions`, `guards.neverFabricateZeroForUnavailable`). Per-row `sourceFreshness` stays on the FIN-01 `BillingSourceFreshness` vocabulary (`request_time` / `cached_stale_ok` / `eventual` / `unknown` / `unavailable`).

Current Clinic / Dental / Radiology producers return validated `rows` with **no** completeness, pagination, or history flag. `validateBillingSnapshot` drops invalid rows into `droppedRows` and keeps envelope `asOf` + `unavailable`. Provider 360 `billingSnapshot` retains those fields (it must not keep `rows` alone). A successful door response with no matching org row is **incomplete evidence** when history coverage is absent, `droppedRows > 0`, the snapshot hit `MAX_ROWS`, freshness is stale, or a subscription `unavailable` slot is present. Absence maps to **UNKNOWN**. `PREVIOUSLY_SUBSCRIBED` is used only when a history row for that org was actually returned — historical timestamps are never invented. Even a clean current snapshot cannot prove the org never subscribed.

Optional additive envelope fields (ignored when absent; old producers stay fail-closed):

| Field | Meaning |
|---|---|
| `sourceComplete` / `snapshotComplete` / `complete` | Source returned the full current set |
| `paginationComplete` (or `pagination.complete`) plus no `nextCursor` / `hasMore` | Page walk finished |
| `historyIncluded` / `historyCoverage` / `historyComplete` | Current **and** historical subscriptions are in the snapshot |
| `snapshotVersion` / `version` | Recorded when present; not invented |
| envelope / row / client `sourceFreshness` | Completeness requires `request_time`; `cached_stale_ok` cannot prove NEVER_SUBSCRIBED |

`NEVER_SUBSCRIBED` is allowed only when the door proves source + pagination + history coverage, freshness is `request_time`, `asOf` is valid, no rows were dropped, the snapshot did not hit `MAX_ROWS`, and the product did not declare `noSaasBillingSor`. Optional additive `history` / `subscriptionHistory` / `historicalSubscriptions` arrays are validated like current rows when present.

## Vertical source discovery (Marketplace view)

| Vertical | Product SaaS SoT | Marketplace read today | Reason |
|---|---|---|---|
| **Clinic** | **Real** — `Subscription` × `PlanPrice` × `KiorlyInvoice`; PA-05 recognized MRR | **UNAVAILABLE** | `CLINIC_BILLING_SOR_OUT_OF_PROCESS` — Cognito PA-05 only; HMAC `/plans` is catalogue |
| **Nursing** | **Real** — Clinic edition (`NURSE_*` plans, same Subscription SoT) | **UNAVAILABLE** | Shares Clinic out-of-process SoT |
| **Pharmacy** | **Real** — `OrgSubscription` + `PlanPrice` + `SubscriptionInvoice` | **Estimated aggregate only** | Overview org×price; not contractual per-sub |
| **Lab** | **Real** — same pattern as Pharmacy | **Estimated aggregate only** | Same as Pharmacy |
| **Dental** | **Real** — `OrgSubscription` × `PlanPrice` via Commerce Kernel (FINAL-GAP-12 / Dental #31–#32) | **Authoritative** when `KX_DENTAL_BILLING_*` signed read succeeds; else UNAVAILABLE (never zero) | `DENTAL_PARTNER_READ_UNAVAILABLE` |
| **Radiology** | **Real** — commerce-kernel `org_subscriptions` × `plan_prices` | **Authoritative** when signed read succeeds; else UNAVAILABLE | `RADIOLOGY_PARTNER_READ_UNAVAILABLE` |
| **Cash (cross)** | Marketplace Pay `LedgerEntry` `SAAS:*:SALES` | **Measured** on executive dashboard | Cash ≠ contracted/recognized |

Kill-switch: `CONTROL_CENTER_EXEC_BILLING_PROJECTION_ENABLED` (default **OFF**). When OFF, the FIN-01 snapshot still returns the registry + UNAVAILABLE slots; estimated Pharmacy/Lab lines are omitted.

## KPI definitions

| KPI key | Formula | SoT | Currency | Period | Freshness | Limitations |
|---|---|---|---|---|---|---|
| `subscription.contractedRecurringAuthoritativeMinor` | Σ monthlyEquivalent(contractual recurring) for paid statuses with bound plan price | Product Subscription / OrgSubscription × PlanPrice | Product currency (EGP pilot) | Point-in-time | Partner billing-projection read (missing) | UNAVAILABLE from Marketplace; **must not** use org×catalogue |
| `subscription.mrrRecognizedMinor` | Clinic PA-05: Σ monthlyEquivalent(PlanPrice) for ACTIVE\|PAST_DUE\|GRACE\|READ_ONLY | Clinic `PlatformGrowthService` | PlanPrice.currency | Point-in-time | Cognito platform-admin only | Out of process for Marketplace |
| `subscription.mrrMinor` (estimated) | Σ(orgCount × monthlyEquivalent(active catalogue)) Pharmacy+Lab when flag ON; ARR=12× | `ProductPlansClient` overview | Catalogue | Point-in-time | Request-time / ≤60s cache | **Estimated only**; trials/discounts/add-ons/Clinic excluded |
| `subscription.cashSaasMinor` | credits − debits on `SAAS:*` containing `:SALES` in window | Pay `LedgerEntry` | Ledger (EGP) | 7d\|30d\|90d\|mtd Africa/Cairo | Request-time | Cash only; Gate D separate |
| Expansion / contraction / churn / NRR / GRR | Cohort beginning MRR ± movement | Product events / warehouse | EGP | Cohort window | unavailable | `NO_SUBSCRIPTION_COHORT_SNAPSHOTS` — never invent 0% |

## API

```
GET /api/v1/admin/internal/control-center/billing-subscriptions?market=EG
```

Roles: platform / business finance & ops supers (`SUPER_ADMIN_ROLES`, `ops_admin`, `finance`, `kiorly_*` finance/ops/admin, `pricing_publisher`). Market from `AuthUser.assignments` (same `resolveMarketFilter` as executive). Audited `internal.billing_read_snapshot`.

## Follow-ups (NEEDS_HUMAN / product work)

1. Signed Clinic (and Nurse) **billing-projection** partner read exposing per-org Subscription×PlanPrice aggregates.
2. Signed Pharmacy/Lab billing-projection read for per-org OrgSubscription status, contractual amount, invoices, trials.
3. Dental / Radiology SaaS subscription SoT (if/when those products sell stand-alone SaaS seats) + partner read.
4. CFO enablement of estimated aggregates flag after review.

## Tests

`npm run test:unit -w apps/api -- billing-read-contracts.unit.spec.ts`

# OPS-03 — Renewal and Retention Management

**Status:** BUILT / FIXTURE_TESTED (Marketplace CS + FIN-01 adapters) · **FINAL-022 follow-up:** authoritative dates when product projection supplied  
**Requirement:** Final Directive §31 — integrate subscription lifecycle into CS/Business Control Center  
**Related:** [BILLING_READ_CONTRACTS.md](BILLING_READ_CONTRACTS.md) (FIN-01), [CONTROL_CENTER.md](CONTROL_CENTER.md) Customer Success Center

## FINAL-022 — Authoritative subscription dates

When a signed Clinic/Pharmacy/Lab `GET /marketplace/v1/billing-subscriptions` projection is supplied to `assembleOrgLifecycleSnapshot({ billingProjection })` / `billingLifecycleFromProjection`, `renewalAt`, `trialEndsAt`, `subscriptionStatus`, and `contractedRecurringMinor` become **`BILLING_AUTHORITATIVE`**. CS-recorded dates remain separately labelled. Client scaffold: `apps/api/src/ops/product-billing-projection.client.ts` (env `KX_*_BILLING_*`; unset → keep UNAVAILABLE, never invent).

## Rules (do not regress)

1. **Never invent subscription / renewal dates.** Product billing `renewalAt`, grace, payment failures, trial conversion, cancel/churn/downgrade events stay `null` + `reasonCode` + `limitation` until a signed product billing-projection API exists (FINAL-017 verticals + this client).
2. **Distinguish authorities.** Every field carries `authority`: `BILLING_AUTHORITATIVE` | `CS_RECORDED` | `UNAVAILABLE`.
3. **CS notes are not billing SoT.** Cancel/churn/downgrade reasons and retention offers stored here are workflow state labelled `CS_RECORDED`.
4. **No competing ledger.** Reuses FIN-01 contracts; does not mint Marketplace subscription money.
5. **Assignment-preserving ABAC** (`allowedMarketsForAssignmentsEnv`, `product=business`) — SEC-03.

## Flag

`CONTROL_CENTER_RENEWAL_RETENTION_ENABLED` — default **OFF**. When OFF → `403 FEATURE_DISABLED { key, scope: 'env' }`.

## Surfaces

| Artefact | Path |
|---|---|
| Pure contracts | `apps/api/src/ops/renewal-retention-contracts.ts` |
| Unit specs | `renewal-retention-contracts.unit.spec.ts` |
| Nest API | `ControlCenterRenewalRetentionController` under `…/customer-success/renewals/*` |
| Ops UI | `/control-center/renewals` (EN + AR) |
| Schema | `CustomerSuccessLifecycleNote` (additive migration `20270925000000_…`) |

### API

```
GET  …/customer-success/renewals/overview
GET  …/customer-success/renewals/orgs/:orgRef
GET|POST …/customer-success/renewals/orgs/:orgRef/notes
PATCH …/customer-success/renewals/notes/:id
POST …/customer-success/renewals/orgs/:orgRef/follow-ups
GET  …/customer-success/renewals/reports/:kind          # calendar | trials | retention | churn
GET  …/customer-success/renewals/reports/:kind/export.csv
```

## Authoritative vs UNAVAILABLE (Marketplace today)

| Field | Authority today | Notes |
|---|---|---|
| `cs.renewalDueAt` / `cs.trialEndsAt` | **CS_RECORDED** | `CustomerSuccessAccount` manual dates |
| Renewal calendar / upcoming / expiring trials (from CS dates) | **CS_RECORDED** | Horizon = `CS_THRESHOLDS.reportHorizonDays` |
| CS lifecycle notes (cancel/churn/downgrade reasons, retention offers, expansion notes) | **CS_RECORDED** | `CustomerSuccessLifecycleNote` |
| Follow-up tasks | **CS_RECORDED** | Creates `CustomerSuccessTask` |
| `billing.renewalAt` | **UNAVAILABLE** | FIN-01 per-org projection empty |
| `billing.trialEndsAt` / `subscriptionStatus` | **UNAVAILABLE** | Same |
| `gracePeriodEndsAt` | **UNAVAILABLE** | `NO_SIGNED_BILLING_PROJECTION_READ` |
| `paymentFailureAt` | **UNAVAILABLE** | Product / Pay MIT events |
| Product cancel / churn / downgrade reasons | **UNAVAILABLE** | `NO_SUBSCRIPTION_EVENT_PROJECTION` |
| Product-approved retention offers | **UNAVAILABLE** | `NO_PRODUCT_RETENTION_OFFER_API` |
| Trial conversion rate | **UNAVAILABLE** | `NO_STATUS_BREAKDOWN_IN_PLANS_OVERVIEW` |
| Expansion / contraction / churned MRR, NRR, GRR | **UNAVAILABLE** | Executive hooks; `NO_SUBSCRIPTION_COHORT_SNAPSHOTS` |

## Executive Intelligence hooks

Overview + org snapshot link to executive unavailable KPIs (`subscription.churnedMrrMinor`, `expansionMrrMinor`, `trialCount`) and FIN-01 `billing-subscriptions`. Executive drilldowns include `/control-center/renewals`.

## Follow-ups (NEEDS_HUMAN / product)

1. Signed Clinic/Nurse/Pharmacy/Lab billing-projection reads exposing per-org `renewalAt`, status, grace, payment failures.
2. Product retention-offer / cancel-reason event projection.
3. Founder enablement of `CONTROL_CENTER_RENEWAL_RETENTION_ENABLED` after review.

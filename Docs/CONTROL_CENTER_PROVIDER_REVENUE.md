# Control Center: Customer Revenue Intelligence, slice 1 (Provider 360 revenue block)

Status: BUILT, FIXTURE_TESTED. Flag `CONTROL_CENTER_PROVIDER_REVENUE_ENABLED` (default OFF, on top of `CONTROL_CENTER_PROVIDER_360_ENABLED`). Source: strategic reuse matrix row 3 (kiorly-workspace `_docs/control-center/STRATEGIC_REUSE_MATRIX_2026-12-16.md`), PR M-1.

## What it is
An optional `revenue` key on `GET /admin/internal/control-center/providers/:orgRef` (no new route). It is built only from the existing signed per-organisation billing rows (`BillingSubscriptionProjection`, CLOSE-017). No new ledger, registry or product read. Commercial metadata only; `clinical: DENIED`. AI excluded.

## Gate
1. Provider 360 scope runs first (organisation outside the caller's tuple is a 404).
2. The caller must hold the existing finance scope `BUSINESS_FINANCE` (read) through a seat in force (`financeGrantOf` / `canFinance`).
3. One seat must cover organisation, tenant, country and vertical together (no cross-multiplication of seats). Row level: each row's country and vertical must also be covered.
4. Not allowed: the `revenue` key is omitted (no figures, no reason to the caller) and `provider_360.revenue_denied` is audited with a reason code. Allowed: `provider_360.revenue_viewed` is audited.
Revoked, suspended, expired or not-yet-effective seats, an empty seat list, a seat for a role the user does not hold, and product-limited seats (other product scope or other vertical) are denied.

## Metric definitions (follows catalogue section 3.2)
- `saas.mrr.contracted`: sum of monthly-equivalent `contractedRecurringMinor` of rows with status ACTIVE and `revenueKind = contracted_authoritative`, per organisation, product and currency. `saas.arr.contracted` = 12 x MRR.
- **NEEDS_FOUNDER**: whether PAST_DUE, GRACE and READ_ONLY count as paid MRR. Conservative choice applied: ACTIVE only. The other three are reported separately as at-risk MRR (`atRiskMrrMinor`) and never added to paid MRR. TRIALING, CANCELLED, SUSPENDED, UNKNOWN carry no MRR. Changing the rule is a one-line change to `PROV_REVENUE_DEFINITION` once the founder decides; the Clinic PA-05 parity work (matrix K-1) waits for the same decision.
- Minor units; original currency preserved; totals are per currency and never converted or added across currencies.
- Missing is never zero: absent values are `null` with a state or reason (discount `NOT_REPORTED`, renewal `NOT_REPORTED`, outstanding invoice amount `UNAVAILABLE` because the v1 contract carries invoice references only, no status or amount).

## Status and freshness
`VERIFIED`, `STALE`, `PARTIAL`, `UNAVAILABLE`; precedence UNAVAILABLE > STALE > PARTIAL > VERIFIED, all reasons listed in `statusReasons`.
- UNAVAILABLE: door not configured, circuit open, timeout, invalid schema, product declares no billing SoR, product has no door, or the organisation has no row. Totals are `null`.
- STALE: served from cache after a failure, freshness unknown, or snapshot `asOf` older than 24 hours (`PROV_REVENUE_STALE_AFTER_MS`, PROPOSED_DEFAULT).
- PARTIAL: rows dropped as malformed, or a row that is not authoritative or lacks amount or currency (excluded from MRR).
The block states door, freshness, `asOf`, `fetchedAt`, age in seconds and the stale threshold.

## Expansion opportunities
Deterministic rules over the same rows, each with an `eligibilityBasis` and `basisFields`, labelled `POTENTIAL`, `contracted: false`, never added to MRR or ARR, no probability: `TRIAL_CONVERSION` (TRIALING with an authoritative plan amount), `PRODUCT_REPORTED_EXPANSION` (product-reported `expansionMinor` on a live row), `AT_RISK_RECOVERY` (PAST_DUE, GRACE, READ_ONLY with an authoritative amount; retention, not new revenue).

## One shared-file change
`partner-read-contracts.ts` `validateSubscriptionRow` previously forced `discounts` and `addOns` to `null`, which dropped discounts the product reports. It now parses well-formed lines and keeps `null` for absent or malformed ones.

## Deferred to the final serial wire PR (after #302)
Ops nav entry and page, EN/AR locale wiring (strings exist in `control-center-provider-revenue-copy.ts`), `Docs/CONTROL_CENTER.md` section, `Docs/INTERNAL_ROLES.md`, flag registration in `control-center-workspaces.ts` if required. No route was added, so route inventory and classification need no entry.

## Not verified
Hosted behaviour (HOSTED UNVERIFIED): the flag is OFF on kx-test and the product billing doors are not proven reachable from the hosted API.

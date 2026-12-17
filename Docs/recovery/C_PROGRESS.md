# Workstream C progress (data, synthetic data, strategic residuals)

Branch `recovery/ws-c-data`. Evidence: FIXTURE_TESTED (synthetic, private Postgres container removed afterwards). Nothing deployed, nothing merged.

## Done
1. Synthetic data programme: `tools/synthetic/src` (deterministic mulberry32 generator, tiers functional 96, operational 1,000, scale 10,000; guard `assertSynthetic`; CLI writes only when `--out` is given). All six verticals, EG/AE/SA, prospects to churned and reactivated, free/trial/paying/paying-inactive/past-due, multi-branch, multi-product, three channels, invoices, sandbox payment events, refunds, marketplace bookings with partial refunds, cost lines (approved, pending, forecast, acquisition), support/compliance cases, migration jobs, proposals, CMS revisions. Contacts are `@synthetic.invalid` and `+999` numbers; nothing can be delivered.
2. Independent oracle: `tests/oracle/oracle.ts` (no production import) computes provider and organisation counts, lifecycle splits, never-subscribed, trial/free/paying/at-risk/paying-inactive, MRR, ARR, ARPC, discounts, invoiced, collections, refunds, GMV, commission (with refund proration), approved cost, contribution, funnel basis points. Compared against production assembly, revenue feed, contribution view, Provider 360 revenue block, and (private DB) the real commission service and the contribution API.
3. Unit Economics connected to authoritative revenue (`control-center-revenue-feed*.ts`), contribution API returns `revenueFeed` metadata (source, as-of, freshness, coverage, definition, basis). Snapshot capture + history.
4. Durable exception lifecycle (migration `20271217100000_ws_c_exception_lifecycle_revenue_history`, additive, with `down.sql`).
5. Provider Revenue Intelligence: figure basis labels, seat-filtered history.
6. Defects: see `Docs/recovery/defects/C.md` (C-001 to C-009).

## Direct seeding (documented)
The generator is pure data. The integration spec loads: commission accruals through the real `MarketplaceCommissionService` (rule draft, submit, decide, postEvent), cost lines through the real HTTP maker-checker routes, billing rows through a spy on `ProductPartnerReadClient.billing` (contract-shaped rows), exceptions through real queue facts (dead outbox events) and the real lifecycle routes. NOT seeded through real services: organisations, leads, onboarding applications, subscriptions (these live in the product systems of record, outside this repository), support cases, migration jobs, proposals, CMS revisions (generated and used by the oracle only).

## Verification run
- `npx tsc --noEmit` (apps/api) clean.
- Unit: new specs plus provider revenue, provider 360, customer success, partner read, executive billing, admin inventory.
- Integration on a private Docker Postgres 16 (`kx-ws-c-pg`, removed at the end): `ws-c-data`, `control-center-exception-feed-unit-economics`, `marketplace-commission`, `commission-rates` suites passed.
- `lint-boundaries`, `lint-admin-route-classification` OK. `Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json` is already stale on main (content-translations routes) and was NOT regenerated here, to avoid a conflict with other workstreams.

## Not done / next
- A scheduled month-end `capture` (job) is not wired; today it is the explicit finance-write route. Until it runs, closed months have no history.
- Scale tier is generated and checked for safety only; no 10,000-organisation database load was run.
- Apps/ops UI for the new lifecycle actions and revenue feed metadata (owned by E, see requests).

# Commercial management: packages, prices and discounts

> The Business hub for plans, price proposals and offers. Most editing happens on the Plans page; this hub shows status and links.

## Purpose {#purpose}

Commercial management is one hub over the existing plan, price and offer systems. It does not keep a second catalogue. It shows pending price proposals, scheduled changes, offers waiting for approval and the Dental plan price status, and sends you to the page where each thing is edited.

## Who this is for {#who}

Finance, marketing and operations seats of the Business workspace, price publishers and platform owners.

## Required permissions {#permissions}

Read: capability cc.commercial_management.read. Proposing a price needs a write seat (marketing, price publisher, Business admin and similar); approving a price is limited to a super admin or price publisher who is NOT the proposer. Marketplace-only seats cannot propose here and the API refuses them.

## Prerequisites {#prerequisites}

The Commercial Management switch is on (CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED). Prices are owned by each product (Clinic, Pharmacy, Lab); if a product is not reachable its prices cannot be shown.

## Where to find it {#where}

Business workspace, sidebar entry Commercial management (Money group).

## Navigation path {#navigation}

Business workspace, Commercial management, then a panel tab. Packages, entitlements, billing cycles, discounts and enterprise contracts link to Plans (/kiorly-plans).

## Screen overview {#screen}

A row of panel tabs: Overview, Products and packages, Entitlements, Pricing, Billing cycles, Discounts, Trials, Subscriptions, Enterprise contracts, Simulator, Scheduled changes, Approvals, Analytics, Change history, Dental plan price. Each panel names the existing systems it reuses. Overview shows counts; Change history, Scheduled changes and Approvals show a table of price proposals.

## Field explanations {#fields}

Overview: pending proposals, scheduled changes, offers pending, public sync note. Change history columns: id, product, plan, market, amount with currency, status, start. On the Plans page a price version has market, currency, billing period (month or year), price per (clinic or clinician), amount, clinicians included, optional extra clinician amount, optional start time and a note for the approver.

## Step by step {#steps}

1. Open Commercial management and read the Overview counts.
2. To change a price, open Pricing or Products and follow the link to Plans.
3. On Plans choose the plan, select New price version, fill market, currency, period, unit and amount.
4. Select Preview the impact and read the number of subscribers affected and the change in monthly recurring revenue, and any warnings.
5. Select Propose this price. Nothing is published yet.
6. A different super admin or price publisher opens the proposal (Approvals inbox) and approves or rejects it, confirming sign-in with MFA when asked.
7. Check the proposal in Change history: status and start time.

## Expected result {#result}

A proposal appears in Change history as PENDING. After a different approver approves it, it becomes active at its start time (or on approval when the start is empty); subscribers move to the new price at their next renewal after notice. The landing page shows it within about a minute.

## Synthetic example {#example}

Synthetic: propose Clinic plan Pro, market EG, currency EGP, MONTHLY, per clinic, amount 1000.00 (a synthetic number, not a real price). Preview says 3 synthetic subscribers would move at renewal. After a second approver approves, Change history shows the row APPROVED with its start.

## States {#states}

Price proposal: PENDING, APPROVED, REJECTED, WITHDRAWN. Price version on a plan: Active now, Scheduled, Replaced. Offer: draft, pending approval, published, rolled back. Dental plan price: NO_ACTIVE_PRICE until a price is proposed and approved; the console never invents one.

## Approvals {#approvals}

Every price is maker-checker: a different super admin or price publisher approves, with fresh MFA. Offers (discounts) also need a publisher other than the proposer to approve, and an approved offer can be taken out at once with a reason. Self-approval is blocked by the screen and by the API.

## Common errors {#errors}

Commercial Management is off: environment switch false. FORBIDDEN_WORKSPACE: a Marketplace-only seat tried to propose. Amount rejected: use digits with at most two decimals. The product is not reachable: its prices cannot be shown; nothing is lost; try again.

## Troubleshooting {#troubleshooting}

No Discounts screen: offers exist as an API (admin/kiorly-offers) with draft, preview, submit, approve, reject and rollback, but the console has no page for them yet; ask an engineer. Overview counts show a dash: the source did not answer. The landing page does not show a new price: check the start time and that the proposal is approved.

## Undo and recovery {#undo}

Withdraw a proposal that is still pending. A published price is replaced by a new proposal (the old version stays in history). An offer can be rolled back with a reason; prices and existing subscriptions are untouched by that.

## Security {#security}

No card or bank data appears here. Price changes need two different people and fresh MFA. Every proposal, approval and rollback is audited. A warning in the preview (for example a change of more than the usual percentage, or a price of zero) is advice only; the decision stays with the approver.

## Related articles {#related}

Approvals inbox, Provider 360, Glossary.

## Glossary {#glossary}

Proposal: a requested price version that publishes nothing until approved. Maker-checker: one person proposes, another decides. Entitlement: a feature a plan includes.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

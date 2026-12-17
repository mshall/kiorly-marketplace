# Provider Registry

> Find provider organisations and read their independent status dimensions in one table. Read only.

## Purpose {#purpose}

The Provider Registry lists provider organisations (clinics, pharmacies, labs and others) of the Business workspace. Each row shows several independent statuses side by side (acquisition, onboarding, commercial readiness, subscription, activity, marketplace, compliance) so you can see where an organisation stands without opening it.

## Who this is for {#who}

Customer Success, Sales, Operations, Finance and Legal seats of the Business workspace, and platform owners. Typical use: find an organisation, filter a group (for example every STALE or PAST_DUE organisation), then open one for the full profile.

## Required permissions {#permissions}

Capability: open the Provider Registry (cc.provider_registry.read). In practice this is held by the Business workspace seats of the roles above and by platform owners. Marketplace-only seats do not hold it. Each row you see is also limited to the markets and organisations of your assignment.

## Prerequisites {#prerequisites}

The Provider 360 switch must be on for the environment (CONTROL_CENTER_PROVIDER_360_ENABLED). If it is off the page tells you so and shows no data.

## Where to find it {#where}

Business workspace, sidebar entry Provider 360 (Operate group). The workspace switcher at the top must be on Business, or you open the address directly.

## Navigation path {#navigation}

Business workspace, then Provider 360, which opens /control-center/providers.

## Screen overview {#screen}

A filter bar, a line with the result count, the organisation table, and Previous and Next buttons. Filtering and paging happen on the server: the page never loads the whole registry.

## Field explanations {#fields}

Search: organisation reference or name. Market: any, EG, SA or AE. Activity: ACTIVE, STALE, INACTIVE or ACTIVITY_UNKNOWN. Acquisition: LEAD, IN_PIPELINE, WON or LOST. Marketplace: LIVE, PAUSED or OFF_MARKET. Commercial readiness: READY, NOT_READY or UNKNOWN. Subscription: UNKNOWN, NEVER_SUBSCRIBED, ACTIVE_TRIAL, ACTIVE_PAID, FREE, PAST_DUE or CANCELLED. Table columns: organisation (name, reference, market, product), health with its score, then one column per status dimension.

## Step by step {#steps}

1. Open Provider 360 in the Business workspace.
2. Type part of a name or reference in Search, or pick one or more filters. Every change returns to page 1.
3. Read the result count under the filters.
4. Use Previous and Next to move through pages of 25 rows.
5. Select an organisation name to open its Provider 360 profile.

## Expected result {#result}

The table shows only organisations that match every filter you set and that your assignment covers. The count matches the filters. Selecting a name opens that organisation's profile.

## Synthetic example {#example}

Synthetic: search ORG-SYN-001, set Subscription to PAST_DUE. The table shows the synthetic organisation Synthetic Clinic One (ORG-SYN-001, EG, CLINIC) with health, PAST_DUE under Subscription and the other dimensions. Clear the filter to see the full list again.

## States {#states}

Health is shown as a label with a numeric score, or a dash when no score exists. A status of UNKNOWN or ACTIVITY_UNKNOWN means the source did not answer; it is never filled in with a guess. The page itself shows loading, empty (no organisation matches), disabled (switch off) and error states.

## Approvals {#approvals}

None on this screen. It only reads. Governed bulk actions (assign owner, add tag, export selection) exist in the API for authorised seats but have no button on this page.

## Common errors {#errors}

Provider 360 is off: the environment switch is false; ask whoever runs the environment. No access page: your seat does not hold the capability. Could not load: the API call failed; use Retry. An organisation you opened but your assignment does not cover answers not found.

## Troubleshooting {#troubleshooting}

An organisation is missing: check the market filter and your assignment, because the list is limited to the markets and organisations you are assigned. Many rows say UNKNOWN: the billing or activity source is not connected in this environment. Filters seem ignored: they are applied by the server after you stop changing them; wait for the count to update.

## Undo and recovery {#undo}

Nothing is changed on this page, so there is nothing to undo. Clear a filter by choosing Any or emptying Search.

## Security {#security}

The registry shows operational metadata only: no clinical data, no contact details and no financial amounts. Every request is checked against your assignment on the server; hiding a column in the screen is never the control. Filters can only narrow what you may see. Views of the registry are audited.

## Related articles {#related}

Provider 360 (the full profile of one organisation), Approvals inbox, Reporting and exports.

## Glossary {#glossary}

Organisation reference: the product's own id of an organisation. Health: a combined indicator from the status dimensions. Dimension: one independent status such as subscription or activity.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

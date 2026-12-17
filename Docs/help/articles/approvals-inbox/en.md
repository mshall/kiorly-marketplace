# Approvals inbox

> One inbox for requests that need a second person to decide.

## Purpose {#purpose}

The inbox gathers pending maker-checker requests from several areas (feature flag requests, partner onboarding, plan price proposals, SEO versions, campaigns, just-in-time access) so an approver does not visit each console. Deciding calls the owning area's own API.

## Who this is for {#who}

Super admins and operations admins who approve changes.

## Required permissions {#permissions}

Capability cc.approvals.read. Each row also needs the right to decide that type; the buttons show only when you can act.

## Prerequisites {#prerequisites}

Fresh MFA to decide.

## Where to find it {#where}

Sidebar entry Approvals.

## Navigation path {#navigation}

Approvals, /control-center/approvals.

## Screen overview {#screen}

Queue totals by type and a list of rows with requester, type, summary, age and action buttons.

## Field explanations {#fields}

Type, requester, summary, created time, status, reason (needed to reject some types).

## Step by step {#steps}

1. Open Approvals.
2. Read the row and, if needed, follow its link to the source.
3. Select Approve or Reject; add a reason when asked.
4. Confirm with MFA if prompted.
5. The row leaves the queue and the source area shows the new state.

## Expected result {#result}

The request is decided once, by you, and audited.

## Synthetic example {#example}

Synthetic: a price proposal for synthetic plan Pro made by user A appears. User B approves it; user A sees no buttons on their own row.

## States {#states}

Pending, approved, rejected, withdrawn. The requester can withdraw.

## Approvals {#approvals}

Self-approval is blocked in the screen and the API. A different person must decide.

## Common errors {#errors}

Step-up required: sign in with MFA again. Not allowed: you proposed it or lack the right for that type.

## Troubleshooting {#troubleshooting}

A request is missing: it may already be decided, or your seat does not cover its type or market.

## Undo and recovery {#undo}

A decision is not undone here; start a new request in the source area.

## Security {#security}

The inbox shows summaries only. Decisions are checked on the server and audited.

## Related articles {#related}

Feature flags, Commercial management, Glossary.

## Glossary {#glossary}

Maker-checker: one proposes, another decides.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

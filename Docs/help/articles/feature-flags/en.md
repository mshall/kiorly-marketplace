# Feature flags and launch gates

> Turn product features on or off safely, with a reason, an audit trail and a second person where money is involved.

## Purpose {#purpose}

Flags control whether a feature accepts new actions. Turning a flag OFF stops new actions only; it never hides existing data. The console has tabs for flags, approvals, audit trail, propagation and launch gates.

## Who this is for {#who}

Super admins change flags; operations and others may read.

## Required permissions {#permissions}

Read: cc.flags.read. Change: super admin seats only, with fresh MFA.

## Prerequisites {#prerequisites}

A reason for every change. For a launch gate: recorded evidence (gate id, approver, date, document link).

## Where to find it {#where}

Sidebar entry Feature flags.

## Navigation path {#navigation}

Feature flags, /flags.

## Screen overview {#screen}

A list of flags by scope (global, market, product), their state and owner; a change dialog; the approvals, audit, propagation and launch gate tabs.

## Field explanations {#fields}

Flag, scope, new state, reason (required), optional ticket, optional expiry or schedule.

## Step by step {#steps}

1. Open Feature flags and find the flag.
2. Select Change and pick the new state.
3. Enter the reason and, if useful, a ticket and expiry.
4. Confirm with MFA.
5. If the flag is on a money path and the scope is global or a market, the change waits in Approvals for a second super admin.
6. Watch the Propagation tab until every service reports the new state.

## Expected result {#result}

The flag takes the new state and the audit trail records who, when and why.

## Synthetic example {#example}

Synthetic: switch the synthetic flag demo.new-widget OFF for market EG with the reason 'synthetic drill'. Propagation shows all services OFF; the audit entry lists the reason.

## States {#states}

ON, OFF, scheduled, pending approval, expired. Propagation: pending, applied.

## Approvals {#approvals}

A money-path flag turned OFF at global or market scope needs a second super admin. An emergency kill applies at once and is reviewed within 24 hours. A launch gate needs recorded evidence.

## Common errors {#errors}

Reason required. Step-up required. Not a super admin. Pending approval cannot be approved by its author.

## Troubleshooting {#troubleshooting}

A change seems ignored: check Propagation; a service may not have applied it yet. The flag cannot be changed: you hold read access only.

## Undo and recovery {#undo}

Set the flag back with a new change and reason. Expiry can revert a temporary change.

## Security {#security}

Every change is audited with actor and reason. Flags never grant access; they only enable or stop features.

## Related articles {#related}

Approvals inbox, Payment integrations, Glossary.

## Glossary {#glossary}

Launch gate: evidence that a feature may go live. Propagation: spread of a change to all services.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

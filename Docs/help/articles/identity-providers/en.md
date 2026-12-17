# Identity providers and workforce sign-in

> See which identity provider signs staff in, change its configuration under two-person control, and rehearse a migration with synthetic identities.

## Purpose {#purpose}

This area shows the identity provider mode (Cognito by default, Keycloak supported, no forced cutover) and the registered providers, which come from the Passport identity service. It holds the configuration lifecycle, a migration wizard for rehearsal, and a recovery status.

## Who this is for {#who}

Platform owners, super admins and the Identity Provider Steward. Product super admins do not inherit this access.

## Required permissions {#permissions}

Capability cc.identity_providers.read, held only by the roles above. Changes also need fresh MFA step-up.

## Prerequisites {#prerequisites}

A recent MFA sign-in. For a migration rehearsal, a trusted approval id of the form IDPAPR- and an acknowledgement of the risks.

## Where to find it {#where}

Global workspace, Identity providers (Governance group).

## Navigation path {#navigation}

Global workspace, Identity providers, tabs Overview, Configuration, Migration, Security.

## Screen overview {#screen}

Overview: current mode and registered providers. Configuration: the change lifecycle. Migration: a wizard. Security: recovery status and protections.

## Field explanations {#fields}

Provider key, mode, change reason, approval id (IDPAPR-...), risk acknowledgement. No secret is ever typed here.

## Step by step {#steps}

1. Open Identity providers and read Overview.
2. In Configuration, create a change with a reason. It is a proposal, not a switch.
3. A second authorised person approves it; both confirm with MFA.
4. In Migration, use only synthetic identities: enter the approval id, tick the risk acknowledgement and run the rehearsal.
5. Read the report: passwords cannot be transferred and MFA must be enrolled again.

## Expected result {#result}

A configuration change is recorded as approved and takes effect through the identity service. A rehearsal reports what would move and what would not.

## Synthetic example {#example}

Synthetic: propose enabling the Keycloak provider for a test pool with the reason 'rehearsal'. The steward approves. The migration rehearsal moves 5 synthetic users and reports 5 needing MFA enrolment.

## States {#states}

Configuration change: draft, pending approval, approved, rejected. Migration: rehearsal only. Real-user migration is blocked in this release.

## Approvals {#approvals}

Maker-checker plus step-up. There is no boolean toggle that applies a change alone.

## Common errors {#errors}

Access denied: your role is not one of the three. Step-up required: sign in again with MFA. Migration blocked: only synthetic identities are accepted.

## Troubleshooting {#troubleshooting}

The page shows no providers: the identity service did not answer; try again later and tell the platform owner. A step-up loop: your session lacks recent MFA; sign out and in.

## Undo and recovery {#undo}

A change is reversed by a new approved change. A rehearsal changes nothing real.

## Security {#security}

No secret or password is displayed. Real-user migration is blocked. Every action is audited. Documentation access never grants these rights.

## Related articles {#related}

Approvals inbox, Effective permissions, Glossary.

## Glossary {#glossary}

Step-up: a fresh stronger sign-in for a sensitive action. Steward: the role that looks after identity settings.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

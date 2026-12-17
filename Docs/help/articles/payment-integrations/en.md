# Payment integrations and webhooks

> Check that each payment provider is ready, find the webhook address to register, and understand how provider changes are approved.

## Purpose {#purpose}

Two screens cover payment providers. Payments connection is a readiness check: is each provider enabled, are its secrets present, does the webhook signature check pass, and what webhook address must be registered at the provider. The Payment Control Center manages providers, markets, merchants and routing as proposals that a second person approves.

## Who this is for {#who}

Platform owners and operations seats for the connection check; platform owners, operations and finance seats for the Payment Control Center.

## Required permissions {#permissions}

Payments connection: capability cc.payments_connection.read. Payment Control Center: cc.pay_control.read. Approving a change in the Control Center needs a super admin other than its author. Roles in the Marketplace and Business workspaces do not hold these by default.

## Prerequisites {#prerequisites}

Know whether the environment is mock or real. In mock mode the check makes no call to any provider. Secrets are never typed here; they live in the secret store and are shown by reference name only.

## Where to find it {#where}

Payments connection, Payment Control Center, both in the Money group of the Global workspace.

## Navigation path {#navigation}

Global workspace, Payments connection (/payments-connection); Global workspace, Payment Control Center (/pay-control) with tabs Overview, Providers, Countries, Merchants, Routing, Financial operations, Governance.

## Screen overview {#screen}

Connection check: a summary (mode mock or real, environment sandbox or live, overall status, public API address), one card per provider (Paymob, Fawry, InstaPay, card gateway) with enabled state, signature self-test, circuit state, secret references with present or missing, and the webhook address with where to register it; then a settings table per provider. The Control Center has one tab per area; Governance lists every configuration version.

## Field explanations {#fields}

Overall: Mock, Ready, Ready with warnings or Not ready. Secret reference: the name of a secret, a variable name and whether it is present. Webhook address: copy it into the provider's dashboard. Settings per provider: order, fee, 3-D Secure, capture, refund window, timeout and retries; values that finance has not supplied read Needs finance input and are never invented.

## Step by step {#steps}

1. Open Payments connection and read the summary: mode, environment, overall.
2. For each provider, check enabled, signature check, circuit and secrets. Missing secrets are listed.
3. Copy the webhook address and register it at the provider's own dashboard (where to register is written on the card).
4. In a real environment, select Run live probe: one read-only authenticated call per enabled provider.
5. To change providers, markets, merchants or routing, open the Payment Control Center, review the change (the API validates it and shows a routing simulation), enter a reason of at least 10 characters and select Propose for approval.
6. A different super admin opens Governance, reads the diff and approves or rejects.

## Expected result {#result}

The check shows Ready (or the exact missing items). A proposal becomes a new configuration version waiting for a second person; after approval it is in force and the audit trail shows who did what.

## Synthetic example {#example}

Synthetic: in a sandbox environment the Paymob card shows enabled, signature check passes, one secret reference missing. You add the secret in the secret store (outside this screen), reload, and the overall status changes from Not ready to Ready.

## States {#states}

Mode: mock or real. Environment: sandbox or live. Overall: MOCK, OK, WARN, FAIL. Circuit: closed, open or half open. Configuration version: PENDING_APPROVAL, APPROVED, ACTIVE, REJECTED, ROLLED_BACK, SUPERSEDED.

## Approvals {#approvals}

Every change in the Payment Control Center is a proposal; a super admin other than the author approves; the author cannot approve their own. Settings are changed through the API (PUT /admin/payments/settings/{provider}) and each change is audited. An emergency stop of new payments takes effect at once with one person and needs a different person to lift it.

## Common errors {#errors}

Not ready: a secret is missing, the webhook signature self-test fails or startup problems are listed; fix the item named. The live probe button is disabled in mock mode. Proposal refused: the API explains why in plain words; correct the field. Cannot approve your own proposal: ask another super admin.

## Troubleshooting {#troubleshooting}

Provider says the webhook failed: compare the registered address with the one shown here and check the signature secret reference is present. Everything reads Mock in a live environment: the environment is still in mock mode; ask the platform owner. A change does not apply: it is still waiting for approval in Governance.

## Undo and recovery {#undo}

A configuration version can be rolled back: that creates a NEW version with the old content and goes through the same approval. An emergency stop is lifted by a second person. Refunds, webhooks and reconciliation continue during a stop.

## Security {#security}

Secrets appear by reference only, never as values. No card numbers are shown. Changes need two different people and fresh MFA for the approver. Money-path settings are never invented. Everything is audited.

## Related articles {#related}

Approvals inbox, Feature flags, Glossary.

## Glossary {#glossary}

PSP: payment service provider. Webhook: a call from the provider to Kiorly about a payment. Circuit: a safety switch that stops calling a provider that keeps failing. Mock: a safe stand-in for a provider.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

# Reporting and secure exports

> Run a report in the console and request a time-limited export that is checked again when downloaded.

## Purpose {#purpose}

Reporting shows figures for a domain and market. An export produces a file under extra controls. Missing sources stay empty: zeros are never invented.

## Who this is for {#who}

Seats with reporting access in their workspace.

## Required permissions {#permissions}

Capability cc.reporting.read. Data is limited to your markets and workspace. Some exports need a second person to approve.

## Prerequisites {#prerequisites}

The reporting switch is on (CONTROL_CENTER_REPORTING_ENABLED).

## Where to find it {#where}

Sidebar entry Reporting.

## Navigation path {#navigation}

Reporting, /control-center/reporting.

## Screen overview {#screen}

Selectors for domain, market and group by; Run report; a table of figures; Request secure export; a list of your exports.

## Field explanations {#fields}

Domain, market, group by. Export: the report definition and a reason.

## Step by step {#steps}

1. Pick domain, market and group by.
2. Select Run report and read the table.
3. Select Request secure export and give a reason.
4. If approval is needed, a second person approves in Approvals.
5. Download before it expires; sign in again with MFA if asked.

## Expected result {#result}

A CSV with formula-safe cells that expires after 4 hours (default) and can be revoked.

## Synthetic example {#example}

Synthetic: report domain Providers, market EG, group by subscription status; export request with the reason 'synthetic check'. The file lists synthetic counts per status.

## States {#states}

Export: requested, pending approval, ready, expired, revoked, denied.

## Approvals {#approvals}

Sensitive exports need a different person to approve.

## Common errors {#errors}

Reporting is off: switch false. Export denied: the data is clinical or outside your scope. Expired: request again.

## Troubleshooting {#troubleshooting}

A table cell is empty: its source is not connected; that is shown honestly. Download fails: your access changed since the request.

## Undo and recovery {#undo}

Revoke an export you no longer want to be downloadable.

## Security {#security}

Clinical data is always denied. Access is rechecked at download and on offboarding or revoke. Files are kept 24 hours.

## Related articles {#related}

Approvals inbox, Provider Registry, Glossary.

## Glossary {#glossary}

Formula-safe: cells starting with = are neutralised so a spreadsheet cannot run them.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

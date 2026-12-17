# Provider 360

> The profile of one provider organisation: status dimensions, activity, and the tabs your permissions allow.

## Purpose {#purpose}

Provider 360 gathers what the Control Center knows about one provider organisation: health, the independent status dimensions, last login against last meaningful use, and further tabs. It lets you judge an organisation in one place without opening several consoles.

## Who this is for {#who}

Customer Success, Sales, Operations, Finance, Legal and Support seats of the Business workspace, and platform owners.

## Required permissions {#permissions}

Capability: open the Provider Registry (cc.provider_registry.read). Some tabs need more: Acquisition shows only to CRM seats, Commercial to commercial seats, Compliance to compliance seats. The API leaves the data of a tab you may not see out of the answer; the screen then lists only the tabs you hold.

## Prerequisites {#prerequisites}

The Provider 360 switch is on (CONTROL_CENTER_PROVIDER_360_ENABLED) and the organisation is inside your assignment (markets and organisations).

## Where to find it {#where}

From the Provider Registry, select an organisation name. The address has the form /control-center/providers/ followed by the organisation reference.

## Navigation path {#navigation}

Business workspace, Provider 360, select an organisation.

## Screen overview {#screen}

A back link to the registry, the organisation name, a line with health and score, market and product, a row of tabs, and the content of the selected tab. Always present tabs: Overview, Onboarding, Activity, Marketplace, Adoption, Support. Added when you hold the right: Acquisition, Commercial, Compliance.

## Field explanations {#fields}

Overview lists acquisition, onboarding, commercial readiness, subscription, activity, marketplace and compliance statuses, and where the health figure comes from. Activity shows last login and last meaningful usage, each with a status, a time and its source. Other tabs show the data the API returned for that area as formatted text; they are not yet designed screens. Commercial adds a revenue block when the revenue slice is on.

## Step by step {#steps}

1. Open the Provider Registry and select an organisation.
2. Read the health line and the Overview statuses.
3. Select the Activity tab. Compare last login with last meaningful usage: a person can log in without doing real work.
4. Select any other tab you need. A tab you do not hold simply is not in the row.
5. Use the back link to return to the registry with your place kept by the browser history.

## Expected result {#result}

You see the organisation profile with only the tabs your capabilities allow. Statuses without a source read UNKNOWN or ACTIVITY_UNKNOWN rather than a guess.

## Synthetic example {#example}

Synthetic: open ORG-SYN-001. Overview shows subscription PAST_DUE and activity STALE. The Activity tab shows last login on a recent synthetic date and last meaningful usage with status ACTIVITY_UNKNOWN because no activity source is connected in this environment.

## States {#states}

Health: a label and a score or a dash. Activity status values come from the activity source; ACTIVITY_UNKNOWN means the source is missing. A tab whose data is withheld shows an explanation that the data is not available to your seat. A clinical marker reads that clinical data is denied: Provider 360 never shows clinical records.

## Approvals {#approvals}

None. Provider 360 is read only here. Changes to subscriptions or commercial terms happen in Commercial management and Plans, with their own approvals.

## Common errors {#errors}

Provider 360 is off: the environment switch is false. Not found: the organisation does not exist or your assignment does not cover it (both look the same on purpose). Could not load: use Retry. Tab denied message: your seat does not hold that tab's capability.

## Troubleshooting {#troubleshooting}

A tab you expect is missing: it depends on your capability, not on the screen; ask your administrator to review your access. Numbers differ from billing: the Commercial tab reads billing projections; a missing projection reads UNKNOWN. The page is slow: the profile gathers several sources; Retry once, then report with the feedback button.

## Undo and recovery {#undo}

Nothing is changed here. Leaving the page changes nothing.

## Security {#security}

Operational metadata only. Clinical data is never loaded. The API drops the payload of tabs your seat may not see, so hiding a tab on screen is not the control. Out-of-scope organisations answer not found. Access is audited.

## Related articles {#related}

Provider Registry, Glossary.

## Glossary {#glossary}

Last login: the last sign-in of an organisation's users, from the identity source. Last meaningful usage: the last real product event, a stricter signal than a login. ACTIVITY_UNKNOWN: no activity source answered.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.

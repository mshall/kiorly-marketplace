# Provider site: Nursing adapter (V6-L)

Library adapter of the provider-sites engine, in `apps/api/src/provider-site-nursing/`. No HTTP route and no job of its own: the engine renderer and the My Website workspace call it through `AdapterGateway`. `PROVIDER_SITES_ENABLED` stays the master switch and `nursing.passport_portal` stays launch-locked; nothing here reads or bypasses either.

## What it registers
- `NursingSiteAdapter` on `AdapterGateway` (11 operations, all SUPPORTED, contract check passes).
- `NURSING` ProductBinding: modules `nursing.visit_request|coverage|packages|family_request`, entitled only while a mapped Clinic organisation has a live HOME_NURSING provider (Nurse edition or a Clinic with home nurses). Offerings are opaque refs plus labels, no prices.
- Dedicated preset `nursingPresetModel` (template `tpl-nursing-calm-v1`, pages home, services, coverage, packages, request, family, route prefix `/nursing`).

## Reuse
Providers, home fees, coverage districts and home surcharge come from the catalogue `Provider` rows; family authority from the Family Hub rules (re-read on every call, so a revoked caregiver loses access at once); addresses from the patient address book (district only is read); money through PayService pay links and refunds; attribution through ProviderSiteBookingService. New tables only for what did not exist: quote, request, staff, visit, event (`NursingSite*`, migration `20271222600000`).

## Rules
- Approximate location first: a district is required for quote and availability; out-of-area answers list covered districts and alternatives. Precise address, coordinates, documents and free text are refused on the public path; the address is attached only from the signed-in secure flow and checked against the quoted district.
- A request is not a visit: RECEIVED, eligibility review, assignment (atomic claim, travel buffer, credential/district/leave checks), staff acceptance, patient confirmation, then payment.
- The patient sees assigned visits only; staff first name and credential only after acceptance; never staff ids, location, ETA or phone.
- Visits move forward only; late or duplicate events are answered with the current visit. Completion is counted once; staff no-show never consumes a visit; patient no-access follows the provider terms.
- Replacement claims the new nurse first, releases the old one after, and records a coded handover.
- Reconciliation (package value, payments, refunds, shift minutes) is a pure function; the unused part is refunded exactly once with an idempotent key.

## Open
- No HTTP/renderer wiring (engine V5-B). Staff role source defaults to deny-all until the Nurse worklist supplies one. Package/travel-fee/recurrence data shape in `raw.provider` is an assumption (UNVERIFIED against live data). Credential verification belongs to the credentialing engine.

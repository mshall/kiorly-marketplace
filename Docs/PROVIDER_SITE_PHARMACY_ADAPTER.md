# Provider site: Pharmacy adapter (V6-F)

Status labels: BUILT, FIXTURE_TESTED. Nothing here is switched on: `PROVIDER_SITES_ENABLED` and `pharmacy.passport_portal` stay OFF.

## What it is
`apps/api/src/provider-site-pharmacy/` registers the PHARMACY product binding and a `VerticalAdapter` with the provider-sites engine. It reuses `PharmacyService` (cart, order, payment through `PayService`, hand-over, pharmacist validation, reservation at acceptance, dispensing, refunds, partial settlement). There is no second inventory or payment system.

## Rules enforced on the server
- Public catalogue lists only permitted, non-restricted products. Prescription-only and controlled items never appear in the catalogue, detail or a cart.
- Unknown lawful availability disables regulated sale and routes to the branch contact.
- Quote prices come from the pharmacy; a price change since the quote refuses the request (re-quote).
- Prescription requests carry text items only; any image or document payload is refused. No clinical decision, substitution or dispensing by the site.
- One request key gives one site record and one pharmacy order (deterministic order id). A lost response is recovered by replay.
- Stock is reserved by the pharmacy at pharmacist acceptance, from the same stock position the cashier sells from, so the last eligible item cannot be sold twice.
- Handover yields one sale, one movement set, one journal and one receipt. The receipt is claimable by a Passport actor with a one-time code; an anonymous in-store sale never needs Passport.
- Refund and reservation release compensations fire once.
- Direct orders carry no marketplace commission.

## Declared as not yet supported by the pharmacy partner API (refused, never faked)
Cash on delivery, prescription intake without a signed vault prescription, the pharmacist dialogue (clarification, approved alternative, revised quote) and scheduled preparation. `capabilities()` on the backend reports false; the adapter and its tests cover them against the fixture pharmacy so they switch on when the partner API adds endpoints.

## Data
Migration `20271222700000_pharmacy_site_v6f`: tables `PharmacySiteQuote` and `PharmacySiteOrder` (additive). No contact details or prescription content are stored, only hashes and the journey.

## Tests
`pharmacy-site.unit.spec.ts` (54 tests: multiple branches, rejected prescription, price change, failed delivery, duplicate pickup, lost terminal response, print retry, idempotent replay, cross-tenant and branch isolation) and `test/provider-site-pharmacy.int.spec.ts` (real database).

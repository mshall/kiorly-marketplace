# Product integration certification (V2 section 26)

Run: `certify(factory)` from `apps/api/src/passport-v2-g1/certification/runner.ts`. CI: `scripts/passport-sdk-docs.ts --check` regenerates the compatibility report (`COMPAT_REPORT.md/json`) and fails on drift; the unit spec fails when any product fails.

## What is enforced
19 SDK checks (S01 to S19) and 13 integration checks (I-*: twelve capability checks plus end to end):
- Integration capabilities required of every product: globalIdentity, registration, localLinking, consent, portal, messaging, serviceCatalog, marketplaceReadiness, audit, tenantIsolation, languages, guides, endToEnd. Documents and payments are conditional on supported functions; each exclusion needs reason, evidence, reviewer and date, otherwise S02 fails.
- Evidence kinds are labelled in the report: `behavioral` (the runner exercised it) versus `declared` (descriptor only). serviceCatalog, marketplaceReadiness and guides are declared evidence only until the V2 s09 catalog and the product guides exist.
- A check whose required operations are validly excluded is NOT_APPLICABLE, never PASS.

## Negative proofs (in `certification.unit.spec.ts`)
Removing `requestConsent` from a fixture fails S02 and I-endToEnd. Excluding a required operation fails S02. Removing the `consent` integration capability fails I-consent. A handler that ignores the tenant fails S08. An exclusion without a reviewer fails.

## Products covered
Pharmacy, Lab, Clinic, Dental, Radiology, Nursing (sandbox adopters) and a disposable seventh vertical (`OPTICAL_DISPOSABLE`) that has no schema, deployment or authentication code.
Honest limit: the six are certified against sandbox ports shaped like each product, not against the live services. Exclusions are REVIEW_PENDING (product owners).

## External partner developer portal: specification only
See `PARTNER_PORTAL_SPEC.md`. Nothing is built or exposed. Private interfaces stay private.

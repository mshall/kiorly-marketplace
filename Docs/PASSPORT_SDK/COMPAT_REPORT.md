# Passport SDK compatibility report

SDK 1.0.0 | contract kiorly.passport-sdk/1 | 2026-12-18T00:00:00.000Z | overall **PASS** | label FIXTURE_TESTED

> Sandbox fixtures with in-memory product ports. Not a hosted result. Capability exclusions are REVIEW_PENDING until each product owner signs them. serviceCatalog, marketplaceReadiness and guides are declared evidence only.

| Product | Result | Pass | Fail | N/A | Declared-only | Exclusions |
|---|---|---|---|---|---|---|
| PHARMACY | PASS | 31 | 0 | 1 | 3 | requestDocument, releaseDocument |
| LAB | PASS | 32 | 0 | 0 | 3 | none |
| CLINIC | PASS | 32 | 0 | 0 | 3 | none |
| DENTAL | PASS | 32 | 0 | 0 | 3 | none |
| RADIOLOGY | PASS | 32 | 0 | 0 | 3 | none |
| NURSING | PASS | 31 | 0 | 1 | 3 | requestDocument, releaseDocument |
| OPTICAL_DISPOSABLE | PASS | 31 | 0 | 1 | 3 | requestDocument, releaseDocument |

## PHARMACY 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- N/A  S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release — excluded: releaseDocument, requestConsent
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent
- EXCLUDED requestDocument: Pharmacy authors no clinical documents; dispensing records stay receipts; evidence adopter profile, product owner review pending; review REVIEW_PENDING:product-owner 2026-12-18
- EXCLUDED releaseDocument: Pharmacy authors no clinical documents; dispensing records stay receipts; evidence adopter profile, product owner review pending; review REVIEW_PENDING:product-owner 2026-12-18

## LAB 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- PASS S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent

## CLINIC 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- PASS S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent

## DENTAL 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- PASS S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent

## RADIOLOGY 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- PASS S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent

## NURSING 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- N/A  S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release — excluded: releaseDocument, requestConsent
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent
- EXCLUDED requestDocument: Home nursing notes stay in the clinical record; patient summaries are issued by Clinic; evidence adopter profile, product owner review pending; review REVIEW_PENDING:product-owner 2026-12-18
- EXCLUDED releaseDocument: Home nursing notes stay in the clinical record; patient summaries are issued by Clinic; evidence adopter profile, product owner review pending; review REVIEW_PENDING:product-owner 2026-12-18

## OPTICAL_DISPOSABLE 1.0.0
- PASS S01-contract (behavioral) Contract version negotiated; unsupported generation refused with a typed error
- PASS S02-declarations (behavioral) Every operation is supported or validly excluded; handlers match declarations
- PASS S03-unsupported (behavioral) Excluded operations answer UNSUPPORTED_BY_PRODUCT (never a fake success, 404 or 500)
- PASS S04-server-authority (behavioral) Server derives actor, organisation, branch, persona; caller-stated authority is rejected; unauthenticated is refused
- PASS S05-idempotency (behavioral) Same key returns the original result with no second effect; changed body conflicts; key required
- PASS S06-retry (behavioral) Transient failure is retried with the same key and produces one record
- PASS S07-pagination (behavioral) Cursor pagination is bounded, ordered and complete
- PASS S08-tenant (behavioral) Another organisation cannot see or act on this one; a miss and a foreign record look identical
- N/A  S09-consent-and-role (behavioral) Release needs authority and consent evaluated at release time; revoked consent stops it; technician and cashier cannot release — excluded: releaseDocument, requestConsent
- PASS S10-audit (behavioral) Every call is audited with the derived actor, organisation and persona; denials are audited; no request values are stored
- PASS S11-webhooks (behavioral) Signed webhooks verify; tampering, staleness, replay and unknown schema are refused; rotation works
- PASS S12-qr (behavioral) QR failures are one neutral answer (unknown, expired, foreign tenant, wrong kind); scanning does not redeem
- PASS S13-no-double-effect (behavioral) Arrival and payment requests are safe to repeat with a new key (no duplicate collection)
- PASS S14-arrival (behavioral) Arrival is idempotent per reference and branch
- PASS S15-family-context (behavioral) Family context reports a changed epoch after authority changes
- PASS S16-identity-conflict (behavioral) A clashing local record raises a conflict, never an automatic merge; a manager resolves it
- PASS S17-registration-context (behavioral) Registration honours the product's minimum fields and refuses silent duplicates
- PASS S18-previous-consumers (behavioral) A 1.0 consumer using deprecated field names still works
- PASS S19-a11y-i18n (behavioral) Four-language guide strings complete; accessibility primitives enforce labels, live regions, RTL and target size
- PASS I-globalIdentity (behavioral) Uses Global Identity: subjects are Passport refs, not product ids
- PASS I-registration (behavioral) Registration by context works end to end
- PASS I-localLinking (behavioral) Local record numbers live in a product namespace; two organisations may reuse a number without clashing
- PASS I-consent (behavioral) Consent: a request starts pending and grants nothing
- PASS I-portal (behavioral) Portal launch is short-lived and carries no medical or patient identifier in the URL
- PASS I-messaging (behavioral) Messaging goes only to the test sink and emits the canonical event
- PASS I-serviceCatalog (declared) Service catalog mapping declared (declared evidence only; behavioural proof arrives with the V2 s09 catalog)
- PASS I-marketplaceReadiness (declared) Marketplace readiness declared; the product works with the Marketplace disabled (declared evidence only)
- PASS I-audit (behavioral) Audit rows carry actor, organisation and persona for every call
- PASS I-tenantIsolation (behavioral) Tenant isolation holds
- PASS I-languages (behavioral) Arabic, English, French and Spanish strings complete
- PASS I-guides (declared) Role-based guides provided (declared evidence only)
- PASS I-endToEnd (behavioral) End to end: lookup miss, register, link, consent, release (if offered), arrival, payment (if offered), portal; events and audit consistent
- EXCLUDED requestDocument: Optical retail holds no medical documents; evidence adopter profile, product owner review pending; review REVIEW_PENDING:product-owner 2026-12-18
- EXCLUDED releaseDocument: Optical retail holds no medical documents; evidence adopter profile, product owner review pending; review REVIEW_PENDING:product-owner 2026-12-18

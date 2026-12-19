# Diagnostics and Diagnostic Wallet (Kiorly stream of the Laboratory programme)

Status 30 Nov 2026: built and tested locally, NOT deployed, not clinically, legally or regulatorily validated. Every capability is behind a launch-locked flag that is OFF until a human records gate evidence. `kiorly.lab_bookings` stays locked (counsel memo NH-LB-014). ADRs: `_docs/adr/ADR-076` (wallet), `077` (comparison), `078` (fees by origin), `079` (lab orders).

## Flags (all LAUNCH_LOCKED, default off)
| Flag | Guards |
|---|---|
| `kiorly.diagnostic_wallet` | storing and reading structured results, shares, caregivers, external uploads (withdrawals always apply) |
| `kiorly.lab_compare` | `GET /lab/compare` (also needs `kiorly.lab_bookings`) |
| `kiorly.lab_orders` | issuing from telemedicine, patient order list and claim code |
| `kiorly.lab_order_intake` | external doctor intake |
| `kiorly.wallet_ocr` | OCR of uploads (AI gateway; answers 503 OCR_NOT_CONFIGURED; output is never proof) |

## Endpoints
Patient: `GET /lab/compare`, `GET /me/wallet/reports[/:id[/pdf]]`, `GET /me/wallet/trends`, `POST /me/wallet/records/:id/assign`, `POST /me/wallet/external-reports`, caregivers (`/me/wallet/caregivers`, `/me/wallet/shared-with-me`), shares (`/me/wallet/shares`), public `GET /wallet/shared/:token`, `GET /me/lab-orders[/:id]`, `POST /me/lab-orders/claim-code`. Partner and product HMAC: `POST /telemedicine/clinician/bookings/:id/lab-orders` (Kiorly Clinic), `POST /lab-orders/intake` (external doctor, keys in `LAB_INTAKE_PARTNERS=keyId:secret,...`, same canonical HMAC as the control plane, single-use nonce), `POST /lab/facility-records` (Kiorly Lab). Ops read-only: `GET /admin/lab/facility-review`. Webhook types handled: `LabStructuredResultsShared`, `LabReportRevoked`.

## Wallet data model
Per analyte per report version: original value, unit, UCUM unit, interval, method, performing lab and branch, collected/released time, `verifyRef`, status VERIFIED / UNVERIFIED / WITHDRAWN. A derived `normalised` copy exists only inside one unit family (MASS_CONC, SUBSTANCE_CONC, CATALYTIC_CONC, COUNT_CONC, FRACTION, RATIO, TIME). Trend rule: same method AND same unit family; reasons for separate display: METHOD_UNKNOWN, METHOD_DIFFERS, UNIT_UNKNOWN, UNIT_FAMILY_DIFFERS, NOT_NUMERIC, WITHDRAWN.

## D-69 diagnostics consent, scope and redaction (Diagnostic Wallet)
Founder directive D-69 (explicit opt-in diagnostics with declared scope, redaction, expiration and minimum necessary data collection), with D-44 default-deny:
- **Explicit opt-in, fail closed.** Creating a wallet share requires a currently granted `LAB_RESULTS` `RecordShareConsent` for the owner: missing, revoked or false answers `403 DIAGNOSTICS_OPT_IN_REQUIRED` and writes no `WalletShare` row. Opening a link checks the same opt-in again, so withdrawing it ends existing links too. The flag gate (`kiorly.diagnostic_wallet`, default OFF) is unchanged.
- **Declared scope.** A share only ever returns the record ids chosen at creation that are still ACTIVE, owned by the share owner, of a shareable kind (`LAB_STRUCTURED`, `LAB_RESULT`, `UPLOAD`), and in the same profile the share was created for (self or that one dependant). A record moved to another profile after creation falls out of the link. Expired and revoked shares stay uniform 404.
- **Redaction / minimum necessary.** The public share view is an allow-listed projection: display fields only (analyte name, value, unit, interval, flag, method, derived normalised copy, lab name/branch, verification status, withdrawal reason). Internal record ids, report ids, verification refs, test/LOINC codes, analyte keys, dependant ids, titles and file metadata are never returned; the item `id` is an opaque per-response ordinal. Withdrawn reports still never expose values.
- **Collection minimisation.** The inbound `LabStructuredResultsShared` `performingLab` object is projected to `{labId, name, branch}` (length-capped) for both the stored results and the encrypted payload; unknown fields a sender attaches are dropped.
- Tests: `apps/api/src/diagnostics/wallet-share.unit.spec.ts` (opt-in missing/false = deny, expiry/revoke gate, declared-scope query, redaction, withdrawn items, lab projection) and the D-69 case in `apps/api/test/diagnostics-wallet.int.spec.ts` (no share row without opt-in, redacted public view, profile-scope movement, consent withdrawal → 404).

## Comparison and matching
Order: complete coverage, clinical suitability, patient choice, lowest total cost, fastest TAT, fewest visits, sample integrity, lab id. Commission is not an input (property test + API test). Accreditation only from a VERIFIED unexpired facility record with a stated expiry. Optional lab-declared fields not yet in the Lab contract: `turnaroundHours`, `coordinatedWith` on the test listing (absent = unknown).

## Pay
Commission only for `origin = MARKETPLACE`; settlement statement key `labBookings[].lines` (TESTS, HOME_COLLECTION_FEE, MARKETPLACE_FEE, REFERENCE_LAB with no amount). The refund and duplicate-callback paths are the existing Pay paths, now covered by tests for lab bookings.

## FHIR R4 mapping (mapping only, not conformance tested)
`ServiceRequest.identifier` = labOrderId; `.status` ISSUED=active, CANCELLED=revoked, SUPERSEDED=revoked + `replaces`; `.intent`=order; `.priority`=priority (routine/urgent/stat); `.code` = test code (+ LOINC coding); `.subject` = patient claim; `.requester` = prescriber (licence as identifier); `.authoredOn`=issuedAt; `.occurrenceDateTime`<=validUntil; `.note`=clinicalInfo; `.specimen.type`=specimenType; fasting -> `.patientInstruction`. Observations from the wallet map to `Observation` (value[x], referenceRange, method, performer); no validator was run.

## Contract gaps and honesty notes (updated in the 1.18.0 integration, ADR-092)
1. CLOSED (contracts 1.18.0): the Lab `InboundLabOrder` now accepts `electronicOrder {labOrderId, version, digestSha256}` and `vaultConsentToken`. Kiorly hands the order to the lab the patient chooses (never broadcast) with the issuer's own envelope, names it on the booking, and the Lab verifies it (digest, version, validity, cancel, supersede) and refuses fail closed; a refusal refuses the booking and refunds the payment.
2. No verified-review model for labs (Review is clinic-appointment bound): rating is an honest `NOT_AVAILABLE` stub.
3. No storefront route sets a non-marketplace origin yet.
4. OCR is not implemented; UCUM table and display wording need pathologist and counsel review.
5. Tests not run: Playwright against a private stack, accessibility audit, FHIR validator, real PSP.
6. Clinic orders: `LabOrderIssued/Cancelled/Superseded` from a Clinic are kept only for a patient with a LINKED `KiorlyPatientLink` and with `kiorly.lab_orders` on (which depends on `kiorly.telemedicine` in the flag catalogue: founder decision, ADR-092). First writer wins: an order already registered through the telemedicine route is never overwritten.
7. Lab events about a Clinic-issued (or Clinic-telemedicine) order are forwarded to that Clinic's `POST /marketplace/v1/lab-order-documents/events` with the Clinic's order id and WITHOUT the Kiorly subject; an external doctor's order is never forwarded. The doctor's `LabCriticalAcknowledged` goes to the lab that raised the alert only when the clinic and order match; otherwise nothing is sent and the lab keeps escalating.
8. Ops facility decisions: `GET /admin/lab/facility-review` (queue), `POST /admin/lab/facility-review/:labId/proposals` (maker), `POST .../proposals/:id/confirm` (a DIFFERENT ops user), `POST .../proposals/:id/cancel`. The decision is made in the Lab (ADR-087); a Lab refusal is recorded as REFUSED with its closed code. No ops screen exists yet.

## Lab patient merges and held results (G-P1-07, 3 Dec 2026)

Flag `kiorly.lab_identity_events` (launch-locked, default OFF; contracts 1.42.0). With it OFF nothing changes. Kiorly holds no Lab patient id, so the Clinic merge rules (ADR-102) read as:
- **Links follow the survivor:** a Lab `PatientIdentityMerged` is recorded once (`LabPatientMerge`, opaque Lab ids); a result that names the merged Lab id resolves to the survivor.
- **Never across two accounts:** a `LabStructuredResultsShared` for an order a Kiorly account booked goes to that account only. When the reference names a different account (after a Lab merge, for example) the result is **held** (`LabResultHold`): it is in no account, an alert is raised (log term `LAB_RESULT_HELD`, JSON event `lab_result.held`; a CloudWatch metric filter on it is not wired yet), the Lab is told signed through `POST /integration/v1/result-delivery-events` (`LabResultDeliveryHeld`; kiorly-lab 30bf1be), and a super admin decides in the ops console (`/lab-result-holds`, EN and AR, badge in the navigation): **deliver** to the account that placed the order (never the named one) or **reject**. Both need a reason, are final, audited, and the Lab hears the outcome (`LabResultDeliveryResolved`). The held copy is encrypted and dropped once decided; ops see ids only.
- Results for orders Kiorly did not book follow their reference as before. A released report (`LabResultReleased`) already goes to the booking's account.
- API (super admin): `GET /admin/lab/result-holds[?status]`, `GET /admin/lab/result-holds/count`, `POST /admin/lab/result-holds/:id/decision` `{ decision: DELIVER | REJECT, note }`, `POST /admin/lab/result-holds/:id/notify-lab`.

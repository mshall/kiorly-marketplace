# Provider sites: Radiology adapter (V6-I, adapter contract v1)

Status: BUILT and FIXTURE_TESTED (61 unit tests, 2 real-database tests). `PROVIDER_SITES_ENABLED` and the launch-locked flag `radiology.passport_portal_v1` stay OFF; this lane never records gate evidence. Code: `apps/api/src/provider-site-radiology/`. Service-only (no HTTP route): the renderer and the staff surfaces call `RadiologySiteService`.

## What it registers
- `RadiologyBinding` on `ProductBindingRegistry`: `radiology.request` is entitled only while the site is linked to a radiology centre of that organisation AND `radiology.passport_portal_v1` is ON for the organisation (read fresh). Offerings are opaque exam refs with a label, never prices or availability.
- `RadiologyAdapter` on `AdapterGateway`: all eleven operations are SUPPORTED. Mutating operations use a durable idempotency record in `RadiologySiteRecord` (the gateway's own store is per instance).

## Reuse, no parallel system
- Examination catalogue, released reports and the study-bound viewer come from the existing `ImagingPort` through `ImagingPortCentre` (the same port the Marketplace imaging booking uses; MOCK until `KX_IMAGING_HTTP_ENABLED`). `IMAGING_PORT` is now exported by `ImagingModule` (additive).
- Portal handoff uses V5-F `ProviderSiteBookingService.issueHandoff` (intent PORTAL, single use, patient bound).
- Money: the adapter only asks for a payment REFERENCE with the server quote and the payee of the request's effective financial scope (`MockPaymentReference` on TEST: no card, no charge). No ledger of its own.
- Everything the partner contract does not carry yet (centre profile, equipment, roster, reservations, work items, study facts) answers `CENTRE_CAPABILITY_UNSUPPORTED`: a site bound only to `ImagingPortCentre` fails closed and cannot publish a booking journey. BLOCKED until the radiology product exposes those endpoints (needs a partner-contract addition owned by kiorly-radiology).

## Journey and separate statuses
Request: `RECEIVED/UNDER_REVIEW` (never CONFIRMED at submission) -> `CONFIRMED` only through `confirmGate`: every required check PASSED by qualified staff of that branch, review APPROVED, insurance not PENDING/DENIED, live reservation. Seven independent forward-only statuses, replay and out-of-order safe: request, review, appointment, payment, examination, interpretation (`PENDING_INTERPRETATION`, `FINAL`, `REVISED`), release (`RELEASED`, `WITHDRAWN`). Compensations (`REFUND_REQUIRED`, `RELEASE_RESERVATION`) are emitted once.

| Concern | Rule |
|---|---|
| Checks | derived on the server (referral, insurance pre-authorisation, pregnancy screen, contrast safety, renal function, MR implant safety, prior imaging); routed to the qualified role of the branch; nobody rostered = `NO_QUALIFIED_STAFF`, no confirmation |
| Reservation | modality + machine + room + every required staff role + duration + turnover, atomic hold at the centre; client never names a resource |
| Downtime / reassignment | `handleDowntime`, `reassignStaff`: move to another qualified set at the same or a later time, else `RESCHEDULE_NEEDED` and the hold is released |
| Documents | referral and insurance upload as `FULFILLMENT` step `SUBMIT_DOCUMENT`; type proven from bytes, 5 MB, vault + scanner, quarantined until CLEAN, no bytes in the database |
| Viewer | `PORTAL_HANDOFF`: signed-in patient, flag gate, released report, study must match patient + accession + tenant + modality + date, viewer URL must be https on an approved origin, 15 min, no identity in the URL; otherwise the accessible report page (device, screen reader, low bandwidth, missing study, no images offered). A mismatch is never shown to the patient; staff get an incident |
| Sharing | `SHARE_REPORT` / `REVOKE_SHARE`: patient only, report only (never images), 1 to 168 h, token hash only, follows revisions, nothing while withdrawn |
| Independent centre vs internal department | `resolveEffectiveScope`: independent = own brand, staff pool, permissions, ledger; department = own staff pool and permissions, own brand or the parent's, money to the PARENT facility ledger under the department cost centre |

## Data (migration 20271222500000, additive)
`RadiologySiteCentre` (site to centre link and mode), `RadiologySiteRecord` (kind-keyed records: QUOTE, REQUEST, DOCUMENT metadata, SHARE, SHARE_TOKEN hash, IDEM, AUDIT; unique `(kind, scope, key)`, compare-and-set `version`). Rollback: leave both flags OFF; tables stay unused.

## Evidence and open items
- FIXTURE_TESTED: machine downtime, pending insurance, reassignment, incorrect patient/study, missing study, revised report, expired sharing, idempotent replay (second instance), cross-tenant/branch/patient isolation, hold race, late payment after expiry.
- UNVERIFIED: hosted journeys, a real centre (HTTP client), vault and scanner binding (defaults fail closed: `DOCUMENT_VAULT_NOT_CONFIGURED`, files stay PENDING), delegate flows (refused today), real payment hand-off, staff HTTP surface and renderer routes (V6-D, V5-B).
- Founder gate: `radiology.passport_portal_v1` needs recorded gate evidence (MFA step-up) before any site can publish a radiology module.

# Provider sites: Laboratory adapter (V6-G, contract v1)

Status: BUILT and FIXTURE_TESTED in `apps/api/src/provider-site-lab/` (unit specs with a fake lab that shares one lab between the site and the lab's own staff). Master switch `PROVIDER_SITES_ENABLED` stays OFF and `lab.passport_portal` stays OFF (launch-locked, founder gate). The adapter has **no HTTP route and no job**: the renderer and the V6-C workspace call it through `AdapterGateway`. Real-database and live-lab behaviour is UNVERIFIED until the combined candidate is enabled on AWS TEST.

## 1. What it reuses (no parallel order or payment system)

| Concern | Authority | How the adapter reaches it |
|---|---|---|
| Test price list, collection fee, collection slots, order intake | Kiorly Lab (partner API) | `LabClient` through `LabService.book` (slot re-check, price quote, order after payment, per-organisation flag `lab.kiorex_bookings`) |
| Payment, refund, release | Kiorly Pay | `LabService` creates the order intent; refunds happen in the same transaction as the status change (existing behaviour) |
| Original document, digest, malware check | Patient vault | `RecordsService.upload`; the site keeps the record id and SHA-256 only |
| Electronic lab order (Passport import) | `LabOrder` | `LabService.book({ labOrderId })` already verifies patient, tests, state and "one active booking" |
| Specimen custody, rejection, release | Kiorly Lab | `LabOrderStatusChanged` and released report versions (`SharedRecord` LAB_RESULT, `verifyStatus`, `reportVersion`) |
| Return to the referring clinician | existing relay | `LabService.forwardToClinic` on release; the site only reports `referrer.applies / returned` |

New tables (migration `20271222600000_lab_site_v6g`, additive): `LabSiteQuote`, `LabSiteRequest`, `LabSiteOrder`, `LabSiteHomeArea`, plus one partial unique index (one order per authorised service request). One additive hook in `LabService`: `addStatusListener` (called after the registration check; a failing listener never changes how the lab event is handled). Rollback: leave `PROVIDER_SITES_ENABLED` unset; tables stay unused.

## 2. Operations (contract v1)

| Operation | Support | Notes |
|---|---|---|
| PUBLIC_CATALOG | SUPPORTED | categories `tests` (default), `panels`, `branches`; every answer carries `booking {active, reason}` |
| SERVICE_DETAIL | SUPPORTED | TEST, PANEL, BRANCH refs; foreign refs answer `null` |
| AVAILABLE_RESOURCES | SUPPORTED | lab collection slots; `collectionType` HOME or WALK_IN rides on the query; `homeOffered:false` when a test cannot be collected at home |
| QUOTE | SUPPORTED | server-priced from the lab's own quote; `address` rides on the input for home collection and is bound to the quote by hash |
| REQUEST | SUPPORTED | two intents: an order (`quoteId`) or a service request (`payload.serviceRequest`) |
| CONFIRM | UNSUPPORTED | the lab confirms the order after payment (request CONFIRMED comes from the lab system) |
| STATUS | SUPPORTED | accepts an order id (`lso_`) or a service request id (`lsr_`) |
| CANCEL | SUPPORTED | order: LabService cancel (refused after collection); service request: revoke |
| FULFILLMENT | UNSUPPORTED | collection, transport, receipt, rejection and release are the laboratory's work |
| PAYMENT_REFERENCE | SUPPORTED | Kiorly Pay payment id of an unpaid order |
| PORTAL_HANDOFF | SUPPORTED | single-use, audience-bound link via `ProviderSiteBookingService.issueHandoff`; guests get a sign-in handoff |

## 3. Search

Arabic, English, French and Spanish: case, accents, Arabic diacritics, alef/yeh/teh-marbuta variants and Arabic-Indic digits are folded. Reviewed alias groups (`ALIAS_GROUPS`) help a patient FIND a test (CBC / صورة دم كاملة / numération formule sanguine). Approved panels (`PANEL_CATALOG`) appear at a branch only when it offers every member test; the price is the sum of the lab's member prices. Per branch: price, approved preparation text (as the lab published it), turnaround estimate (lab declared, unknown stays unknown), home-collection flag.

## 4. Service request (upload or Passport import)

- Channel `UPLOAD`: a PDF/JPEG/PNG through the vault upload (type, signature, size, optional malware gate); channel `PASSPORT_IMPORT`: the patient's own record only (a guest cannot; a foreign or unknown record answers the same `SOURCE_NOT_FOUND`).
- **Original and source are preserved and immutable** (`original` {record id, SHA-256, type, size}, `source` {channel, source ref, time}); the store refuses to patch them.
- **Partial sharing**: an imported electronic order can be shared in part (`selectedIndexes`); unselected lines are never stored, only their count (`withheldCount`). An empty selection is refused.
- **Mapping never decides equivalence.** Only an exact code or an exact catalogue name that points to ONE test is mapped automatically. A synonym, abbreviation, partial name, a name shared by several tests, or an unreadable line becomes `NEEDS_STAFF` with up to three suggestions. Staff resolve each line (`resolveLine` MAP or DECLINE; recorded with reviewer and time) and approve (`approveRequest`). Any change after an approval returns the request to review.
- **Revoke** (patient `CANCEL` on the request): staff lose access, line text is no longer shown, every later review, quote or order from it is refused (`REQUEST_REVOKED`). An order already placed is the patient's own and is cancelled separately.
- A request expires after 14 days without review. Staff methods (`reviewQueue`, `resolveLine`, `approveRequest`, `declineRequest`) check the staff scope (site, organisation, branch); the Business worklist must enforce the staff role before calling them (no HTTP route here).

## 5. Reviewed itemised quote, collection, payment

A quote built from a service request exists only after staff approval (`reviewedBy: STAFF`); a catalogue quote is priced from the lab's list (`reviewedBy: LAB_PRICE_LIST`). Lines, subtotal, mandatory home-collection fee (included in the total), validity (15 minutes, never past the slot), preparation text, turnaround estimate and cancellation terms are shown before commitment. At order time everything is decided again: the request is still authorised, the slot is still offered, the address equals the quoted one, the lab price is unchanged (`QUOTE_STALE` shows the new total).

Home collection: an eligible address is enforced against the branch service area when the lab declared one (`LabSiteHomeArea`; unsupported address, missing address, or a test the lab cannot collect at home are typed refusals). Without a declared area the lab still checks at intake and a refusal is refunded by the existing booking flow. Collection windows are the lab's own slots; none are invented.

## 6. Journey, specimen and results

Axes (engine `applyEvent`, forward-only): request RECEIVED -> CONFIRMED (lab accepted after payment) or DECLINED/CANCELLED; payment PENDING -> PAID -> REFUND_PENDING/REFUNDED; fulfillment NOT_STARTED -> IN_PROGRESS (collected / in lab) -> PREPARED (validated) -> COMPLETED, FAILED for a missed visit or a rejected specimen (back to IN_PROGRESS on recollection); release NOT_RELEASED -> RELEASED -> WITHDRAWN -> RELEASED. Completed is not released.

- **Missed visit**: the slot window plus 60 minutes passed with no collection: fulfillment FAILED, specimen `MISSED`, task `REBOOK_COLLECTION`. A rebook (`payload.rebookOf`) is allowed only when the earlier order is missed, cancelled, declined or expired.
- **Specimen rejection**: `applyLabEvent SPECIMEN_REJECTED` (closed reason codes, anything else stored as OTHER, no free text) sets recollection required (fulfillment FAILED, task `ATTEND_RECOLLECTION`, never a result); `RECOLLECTED` restores IN_PROGRESS. Late rejection after release is ignored. Out-of-order or repeated events are ignored (event ids, monotonic stage).
- **Transport** is derived (home collection, collected, not yet received = `IN_TRANSIT`); the Lab does not send a transport event.
- **Release**: only the newest report version that is verified by the lab, active and not withdrawn is current; older authorised versions are `supersededVersions`, withdrawn versions never carry a link. The status carries a vault record id (a handle into the patient's own vault), never values or links.
- **Return to the referring clinician**: `referrer {applies, returned}` from the electronic order's issuer; delivery itself is the platform relay on release.
- Sweeper `reconcile()` finishes late payments, releases, corrections and withdrawals once.

## 7. Inactive storefront

`catalog` and `serviceDetail` always carry `booking {active, reason}`; `resources`, `quote` and `request` refuse with `BOOKING_INACTIVE` when the site is not serving OR `kiorly.lab_bookings` is off OR the organisation's `lab.kiorex_bookings` is off OR the partner is paused. The LAB `ProductBinding` entitles `lab.booking` only while booking is active, so the engine's render-time projection removes the booking module of a published page by itself. The adapter reads these switches and never changes them.

## 8. Isolation and identity

Scope comes from the verified site: identity mapping (organisation -> lab tenant -> PartnerConnection registration; branch site -> the mapped lab branch). Every catalogue, slot, quote and booking call is limited to branches inside the target; foreign refs answer not found. Quotes, requests and orders are visible only to their owner (guest session hash or Passport sub); an unknown id and another patient's id answer the same. Guests give name and phone; a guest order is claimed only by a Passport with a verified, matching phone (`claimGuest`, trusted portal only). Delegates are not served yet (declared `DELEGATE_NOT_SUPPORTED`).

## 9. Open items (UNVERIFIED or needing another owner)

1. Kiorly Lab does not yet send a specimen-rejection or transport event to the marketplace; `applyLabEvent` is ready and tested, the production listener maps only `LabOrderStatusChanged`. Contract request to the Lab owner: `LabSpecimenRejected {orderId, reasonCode}` and `LabSpecimenRecollected`.
2. Lab staff screen to declare home-collection areas (`LabSiteHomeArea`) is not built (rows are written by the lab side); without rows the lab checks at intake.
3. A Business worklist surface for `reviewQueue/resolveLine/approveRequest` belongs to V6-C / the Lab staff app (no route here).
4. Lab test aliases come from the reviewed constant list; a lab-published alias field would extend `LabTestRow.aliases` (the Lab contract has none yet).
5. Live-lab and database behaviour (partner API, Pay, vault) is not exercised by these unit specs.

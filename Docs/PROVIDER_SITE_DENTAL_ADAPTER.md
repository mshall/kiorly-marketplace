# Provider site: Dental adapter (V6-H)

Scope: the Dental `VerticalAdapter` for the provider-sites engine, its product binding and its media-rights port. Reuses the existing dental code (`DentalCareService`, `DentalLink`); there is no parallel booking or payment system. Evidence labels: BUILT, FIXTURE_TESTED, UNVERIFIED.

## Flags and entitlement
`PROVIDER_SITES_ENABLED` and `dental.passport_portal` stay OFF. The DENTAL binding is entitled for `dental.request` only when the organisation has a Dental identity mapping AND `dental.enabled` and `dental.passport_portal` are on for it. Nothing here bypasses a gate.

## Public content (adapter operations)
Catalog categories: services, team, specialties, branches, payment, plans, feedback, media, before_after. Rules:
- Team: verified credential and agreed to be listed. A photo shows only with a publishable right.
- Urgent appointment requests carry a fixed notice: the request is a receipt, `guaranteedImmediateCare` is false, and emergency advice is shown. A patient can never confirm an urgent request; only the practice schedules it.
- Feedback: visible, verified (completed visit) only.
- Chair and equipment are never exposed publicly.
- FULFILLMENT is UNSUPPORTED (the site does not drive treatment).

## Scheduling
`checkSchedule` decides clinician, chair, equipment, duration and branch together (working hours, absence, branch, specialty, chair capability and downtime, turnover, equipment kind and downtime, branch hours, lead time). The authoritative backend `hold` re-runs it; the V5-F cross-channel slot claim is a second guard. Losing a race returns SLOT_TAKEN with conflict codes and leaves nothing held.

## Deposit, expiry, cancellation
Journey axes use the engine state machine. A late payment after hold expiry is refunded exactly once. Cancellation before the practice cutoff refunds the deposit once; after it, the deposit is retained and stated.

## Before/after and team images
`DentalMediaConsentPort` (added to `MediaConsentRegistry`, a deny-by-default union) consents an asset only when it has an explicit, current MEDIA_PUBLICATION right and an approved review of the current content hash. Treatment consent never counts. Withdrawal takes effect at the next publish, rollback or render (the decision reads `withdrawnAt` each time), and queues an idempotent purge job for the asset, its derivatives and cache tags. The job stays PENDING until a purger confirms. Rolling back to a revision that carries a withdrawn photo is refused (MEDIA_CONSENT_NOT_CURRENT).

## Private experience
Plan versions, sessions, next appointment, consents, approved images, instalments, paid and outstanding totals. A revised plan credits the deposit already paid; a declined plan owes the deposit back and accepts no payment; a partial refund lowers paid by exactly the refund. A delegate sees and does only what the grant scope allows (PAY shows money only). Only the patient decides a plan.

## Production wiring (what is NOT_WIRED)
The production backend (`MarketplaceDentalBackend`) maps plans, payments, appointments, payment start and verified feedback. Facility, availability, hold, confirm, cancel, urgent triage, deposit, consents, images, plan decisions and delegations need Dental service-plane endpoints that do not exist yet and report PRACTICE_SYSTEM_NOT_WIRED. Public booking is FIXTURE_TESTED only. There is no HTTP surface in this lane.

## Storage
Tables `DentalSiteQuote`, `DentalSiteRequest`, `DentalSiteMedia`, `DentalSitePurge` (migration `20271222800000_dental_site_v6h`, additive).

## For other lanes
Call `MediaConsentRegistry.add(port)` at module init to contribute your media rights.

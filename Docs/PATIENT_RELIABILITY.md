# Patient reliability record (KXM-RV-REL)

Status: BUILT, FIXTURE_TESTED, LOCAL_E2E_TESTED (private stack). Not deployed, not enabled. All three flags are launch-locked behind counsel review.

## Decision

Founder, 4 Dec 2026: "Lets not build a patient full rating as this is gonna be badly impacting. Then build what you recommended like Valued Customer, no show in past x number of bookings ...etc".

Providers **never** rate patients publicly. These were the reasons:
- Public patient ratings risk denial of care.
- They involve sensitive health data under Egypt's data protection law 151/2020.
- Providers could retaliate, which suppresses honest patient reviews.
- No healthcare marketplace does it.

Kiorly keeps a **private, fact-based record** instead.

## What is recorded (system facts only)

| Fact | Source | Notes |
|---|---|---|
| `ATTENDED` | Kiorly booking reaches `COMPLETED` (Clinic appointment events already consumed); `VerticalVisitOutcome` from Dental, Radiology, Nurse, Physio | |
| `NO_SHOW` | Kiorly booking `NO_SHOW`; `VerticalVisitOutcome` | |
| `LATE_CANCEL` | Patient cancellation less than *N* hours before the visit (N per provider type, ops-configurable) | A cancellation by the provider or the system never counts |
| `PAYMENT_SETTLED` | Booking deposit paid, released or forfeited; `VerticalVisitOutcome.payment=SETTLED` | |
| `PAYMENT_OVERDUE` | `VerticalVisitOutcome.payment=OVERDUE` only | A later `SETTLED` removes it |

Never recorded:
- A rating, a score, an opinion, or free text from a provider.
- Anything clinical: no diagnosis and no service detail.
- The type of visit beyond the provider type.

A provider can only contribute what happened **at that provider**. The outcome event is applied only to a booking made in the Kiorly app at the sending organisation. A dependant's (minor's) visits never count against the account holder. Urgent and emergency visits (`BookingIntent.urgency`, or `urgent` on the event) are shown to the patient but **never counted**.

Storage:
- `ReliabilityFact`: one row per fact, with `purpose = BOOKING_PROTECTION` and `expiresAt` set to the occurrence date plus the window.
- `ReliabilityDispute`, `ReliabilityConfig`, `ReliabilityBadgeGrant` and `PatientReliabilityPrefs`.
- `ConductReport`: the Trust & Safety case of type CONDUCT. It is a separate table, because `ModerationCase.reviewId` is required and belongs to reviews.
- `AccountSanction`.

All of these come from migration `20270511090000_patient_reliability`, which is additive only.

## Rolling window

- The indicator counts the last **X** booking outcomes (`windowBookings`, default 10) inside the past **N** months (`windowMonths`, default 12).
- Payments count inside N months.
- Expired rows are deleted by a job every 6 hours, and also when the patient's record is read.
- A shorter window set by ops applies at once.
- Disputed, excused and removed rows never count.

## Who sees what

| Viewer | What | Where |
|---|---|---|
| A provider the patient is **booking or booked with** (active booking, at most 1 day after its start) | `RELIABLE`, `NEW` (fewer than `newPatientMinBookings` outcomes), or `NOTE` with factual AR/EN text such as "2 no-shows in the last 6 bookings". Counts only. Includes the valued-patient badge only with the patient's consent, and `depositAdvised` | Signed `POST /api/v1/vertical/reliability/indicator {bookingRef}` (contracts 1.65.0). Each Kiorly product's booking view renders it. **Every read is audited** (`AuditLog` `reliability.view`, actor `PRODUCT:org`) |
| The patient | Every entry, with the provider name (their own provider), status, expiry and dispute state, plus the indicator a provider would see | Kiorly web `/account/reliability` and the Kiorly app (Account, then My booking record), both AR/EN with RTL; `GET /api/v1/me/reliability` |
| Kiorly ops | Disputes, conduct reports, appeals, rules and wording, an audited per-patient look-up (a reason is required), a preview of the provider card, and the audit trail | Ops console `/reliability` |
| Anyone else | Nothing. Not on profiles, not in search, not in reviews, not shown to other patients | Tests prove it (see below) |

By default, facts from other providers are **counted** (`shareAcrossProviders`), but no other provider, place or service is ever named. Ops can switch this off so that each provider sees only what happened at its own organisation. Whether counts may be shared is a question for counsel.

## Fairness

- **Dispute:**
  - The patient can dispute any negative entry, giving a reason code and an optional short note. The note is refused if it contains health, identity or contact details.
  - The entry is **excluded at once** while it is under review.
  - Ops decides `UPHOLD` (the entry is removed) or `REJECT` (the entry is restored). A reason is mandatory and is shown to the patient. The decision is audited.
- **Excuse:** a provider can mark a no-show or late cancellation **at its own organisation** as excused (`PATIENT_ILLNESS`, `PROVIDER_FAULT` or `OTHER_AGREED`). This closes an open dispute as upheld.
- **Appeal:** a patient can appeal any account decision once. Ops lifts it or keeps it, with a reason, and the decision is audited.

## Use: protection, never exclusion

- `kiorex.reliability_deposit_rule` has its own flag, behind gates GREL1 and GREL2.
- When the rule applies, Kiorly **adds** a deposit to a **ROUTINE** booking once the counted no-shows reach `depositNoShowThreshold`. It uses the existing deposit flow (`depositStatus = REQUIRED`) and only when `kiorex.pay_deposits` is on.
- When `depositAmountMinor` is 0, the rule only records `RELIABILITY {depositAdvised, simulated}` on the booking.
- Live payments stay OFF, so deposits are recorded or simulated.
- The rule never blocks or refuses a booking. A failure means no deposit.
- It never applies to URGENT or EMERGENCY bookings: the patient picks `urgency` when booking (an additive, optional field).
- An ops **suspension** (conduct only, never reliability) pauses ROUTINE marketplace bookings. Urgent and emergency bookings always go through, and the patient can appeal.

## Conduct reports

A provider can make a signed `POST /api/v1/vertical/reliability/conduct-reports` with a category (harassment, verbal abuse, threat, violence, discrimination or other) and an optional behaviour-only note.

- The report goes to the ops queue.
- Ops can warn, suspend (1 to 365 days, or until lifted) or take no action. A reason is required and the decision is audited.
- Reports and decisions never appear on any profile or in the indicator.

## Valued patient badge (`kiorex.valued_patient_badge`)

- Positive only.
- **Earned** automatically: at least `badgeMinAttended` (default 5) counted attended visits, and nothing negative in the window.
- **Granted** by a provider after an attended visit at that provider. A grant expires with the window.
- Shown to providers **only when the patient switches it on** (off by default). The patient can hide it at any time.

## Configuration (ops console, audited with a reason)

All of these are bounded by `validateRules`:
- `windowBookings` (3 to 50) and `windowMonths` (1 to 24).
- `newPatientMinBookings`.
- `lateCancelHours` per provider type (0 to 168).
- `depositNoShowThreshold` and `depositAmountMinor`.
- `badgeMinAttended`.
- `shareAcrossProviders`.
- AR/EN wording for every label. Both languages are required. Supported placeholders: `{n}`, `{total}`, `{n:one|many}`.

**Proposed defaults (NEEDS_HUMAN):**
- Window of 10 bookings in 12 months.
- "New" below 3 bookings.
- Late cancellation within 24 h. The exceptions are Nurse, Radiology and Lab (12 h) and Pharmacy (2 h).
- A deposit after 2 no-shows, with the amount unset (0, so record only).
- The badge after 5 attended visits.

## Flags

All three are launch-locked. They are effective only after gate evidence has been recorded.

| Key | Gate | Off means |
|---|---|---|
| `kiorex.patient_reliability` | GREL1: counsel review (Egypt data protection law 151/2020, medical ethics) before production | No provider read, no patient page, no new facts from events; bookings are unaffected |
| `kiorex.valued_patient_badge` | GREL1 | No badge is shown or granted |
| `kiorex.reliability_deposit_rule` | GREL1 + GREL2 (founder signs off the threshold and amount) | No reliability deposit |

**kx-test:** the founder wants both main flags ON there. Turning them on means recording **test-environment gate evidence** for GREL1 in the kx-test ops console, labelled "kx-test only, not counsel approval". This is a human action and was not done here (no deploy).

## Data-protection note (for counsel, NEEDS_HUMAN)

- **Controller and purpose:** Kiorly, purpose `BOOKING_PROTECTION`. The aim is to protect providers' time and keep booking open for everyone. The record is never used for exclusion, pricing or marketing, and never to refuse care.
- **Personal data:**
  - Booking outcome facts linked to the patient's account (`sub`).
  - Provider type and organisation key.
  - Dates.
  - Dispute reason codes and short notes.
  - Account decisions.
- **Health data:** no clinical content. However, attendance at a provider type (for example dental or radiology) may itself be **health-related data under law 151/2020**. Counsel must confirm whether it is "sensitive data" and what follows from that.
- **Proposed legal basis (to confirm):**
  - Legitimate interest of providers and Kiorly in reducing no-shows, balanced by the safeguards below.
  - Or performance of the booking contract, with notice in the terms and the privacy policy.
  - If the facts are sensitive data, **explicit consent** may be required. Counsel to decide, and the flag stays locked until then.
- **Minimisation:**
  - Counts and dates only.
  - No other provider is named to a provider.
  - No free text from providers on the record.
  - Notes are checked for personal or health data.
  - Dependants' visits are excluded.
  - Urgent and emergency visits are not counted.
- **Retention:** the rolling window (default 12 months, configurable 1 to 24), with automatic deletion. On account deletion, facts, grants and preferences are deleted, and disputes, reports and sanctions are pseudonymised (the patient-data anonymiser `reliability`).
- **Transparency and rights:**
  - The patient sees the whole record, including what providers see.
  - Each entry can be disputed and is excluded during review, with a human decision and a reason.
  - The record is included in the data export (`reliability`).
  - Deletion: see retention above.
- **Access control:**
  - A provider sees the indicator only through a signed, organisation-scoped request, for an active booking at that provider.
  - Ops look-ups need a reason.
  - Every view and decision is audited (`AuditLog` `reliability.*`).
- **Automated decision:** the only automated effect is the optional deposit for routine bookings (its own flag). It is never a refusal, and the patient can dispute the facts behind it.
- **Questions for counsel:**
  1. The legal basis, and whether explicit consent is needed.
  2. Whether provider type counts as health data.
  3. Whether counts may be shared across providers (`shareAcrossProviders`).
  4. The patient-facing wording in Arabic and English.
  5. The privacy policy and terms text.
  6. The retention period.
  7. Whether a suspension may pause routine bookings.

## Tests

| Suite | Command | Result (4 Dec 2026) |
|---|---|---|
| Rules (pure) | `npm run test:unit -w apps/api` (`src/reliability/reliability-core.unit.spec.ts`) | 11 tests |
| Integration, private DB | `npx jest --selectProjects integration test/reliability.int.spec.ts` | 13 tests |
| Mobile (jest, RN testing library) | `npm --prefix apps/mobile test` (`src/__tests__/reliability.test.tsx`) | 7 tests |
| Browser, private stack | `REL_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node apps/web/e2e/reliability/stack.mjs up`, then `npx playwright test -c e2e/reliability/playwright.config.ts` (in `apps/web`) | 6 tests (EN desktop, AR 375 light and dark, ops, signed provider read, axe serious and critical = 0) |

The suites cover these requirements:
- No public exposure.
- Per-provider scope.
- Expiry and the rolling window.
- The dispute flow.
- Provider excuses.
- No booking block.
- The urgent and emergency exemption.
- Conduct reports, suspension and appeal.
- The configuration bounds.
- Audit of every view.
- The product outcome event applied only at the sending organisation.

## Still to do (human or other repositories)

- Counsel review (GREL1). Founder sign-off of the thresholds and the deposit amount (GREL2).
- Clinic, Dental and Radiology must render the signed indicator in their booking views, and emit `VerticalVisitOutcome`. Both live in those repositories.
- The Kiorly provider console does not exist as a provider-facing surface. Providers see the indicator in their own product's booking view, through the signed read. The ops console shows the same card as a preview.

# Growth metrics (V7-J, V7 section 15)

Lane V7-J. Code: `apps/api/src/growth-metrics/`. Migration `20271221800000_growth_metrics_v7j` (additive, one table `GrowthMetricEvent`). Evidence: BUILT, FIXTURE_TESTED (T12). Not DEPLOYED or VERIFIED until the TEST run below is recorded.

## Principles
- First value counts only after a successful read-back of a useful task (`first_task` with outcome SUCCESS and `readBackOk`). A login, an unconfirmed save or an import is not value.
- Three cohorts are reported separately and never merged into one rate: `INDEPENDENT`, `PROVIDER_INVITED`, `HOUSEHOLD_DELEGATE`. Overall counts (activated, MAU, waitlist, multi-institution) de-duplicate a person across cohorts, app and web.
- Imported records (`record_imported`) are a separate line, never users. Waitlist entries are never bookings.
- Failures and authorization denials are separate counters. Denials (including unavailable, corrected or revoked documents) are not in the retrieval-success denominator.
- Staff and synthetic events are stored with flags and excluded from real reports (counted in `excluded`). Duplicates are dropped by `eventId`.
- Targets are PLANNING TARGETS. A metric without a matured denominator reports `null`, never a number. Cells under the minimum size (default 10) are suppressed. Recalibrate after 30 active organizations. A missed target never justifies weaker privacy or coercion.

## Event schema (closed whitelist)
Fields: `eventId`, `name`, `cohortKind`, `surface` (WEB|APP), `market`, `outcome` (SUCCESS|FAILURE|DENIED), `readBackOk`, `taskKind` (closed list), `connectedProviders` (0..50), `occurredAt`. The subject is an HMAC-SHA256 pseudonym (`GROWTH_METRICS_SALT`, at least 16 chars; ingestion fails closed without it), set by the server from the session. Staff/synthetic flags also come from the server. Any other field (query, document name, token, address, notes, email) is rejected, not stored.
Events: signup_started, signup_completed, passport_activated, invitation_sent, invitation_activated, first_task, document_retrieval, meaningful_return, direct_rebook, observed_need, provider_connected, waitlist_joined, waitlist_opt_out, support_contact, record_imported.
Ingestion is server-side (`GrowthMeasurementService.record`); there is no public endpoint.

## Metric definitions
The authoritative table is `METRIC_DEFINITIONS` in `growth-metrics-core.ts` (source, denominator, cohort window, exclusions, deduplication, maturity, cost, owner, confidence rule, planning target). A unit test fails if any field is empty.

| Metric | Denominator | Window / maturity | Planning target |
|---|---|---|---|
| Signup completion / abandonment | subjects with signup_started | 7d / 1d | >= 85% |
| First task completion | signup_completed subjects | 7d / 7d | >= 80% |
| Time to value | subjects with first value | median hours | none |
| Document retrieval | non-denied eligible attempts | 30d / 0 | >= 99% |
| Return D7 / D30 / D90 | first-value subjects old enough; a confirmed task on a later day | by day N | none |
| Direct rebooking | first-value subjects >= 30d | 30d | none |
| Repeat observed need | subjects with a need; >= 2 distinct days | 90d | none |
| Multi-institution | activated Passports | 90d | >= 10% |
| Invitation activation | PROVIDER_INVITED sent >= 14d ago | 14d | >= 40% |
| Activated Passports | count | 6 months | 15,000-25,000 |
| Monthly active users | distinct subjects, confirmed tasks | 30d | 5,000-10,000 |
| Waitlist interest, opt-out | distinct subjects | 6 months | 3,000-5,000 interested |
| Support burden | contacts per 100 activated | 30d | none |
| Institutions (180 acquired, 140+ active) | NOT computed here: organization registry / OB-19 | | |

## Not built (follow-up)
Control Center read-only view: it needs an admin route, which regenerates shared route inventories and OpenAPI owned by others; no existing analytics screen could host it without editing others' files. `GrowthMeasurementService.report()` is ready for it. Wiring the producers (organizer, Passport, waitlist) to call `record()` belongs to their owners.

# Analytics event delivery (provider to marketplace), design note

Status: built (W418, 25 Dec 2026), FIXTURE_TESTED. Contract: `analytics.event.v1` (`@kiorly/contracts` 2.3.0), write half. The read half (`analyticsAggregate`) is documented in `Docs/SERVICE_SEPARATION_DESIGN.md` and the contract notes.

## Problem
The provider records tracked actions (search viewed, booking confirmed, visit attended, no show, safety kinds) as the outbox event `analytics.event.recorded.v1`. The marketplace owns the `AnalyticsEvent` table that `analyticsAggregate` counts. Before this change nothing delivered the provider outbox row, so provider-originated counts stopped reaching the aggregate once the provider wrote to its own outbox.

## Decision
- **Transport**: the existing signed `service-handle-marketplace` port, one new keyed command handle `analyticsRecorder.record` (platform 0.14.0, same shape as `trust.onInvitationEligible` and `payRefundCredit`). The provider outbox relay is the dispatcher and is the only caller. No new queue, service, table or paid component.
- **Idempotency**: the producer derives `eventKey` once per tracked action (`analyticsEventKey(name, actionId)`). The marketplace stores SHA-256 of it in the new nullable unique column `AnalyticsEvent.eventKey` (additive migration `20271231418000_analytics_event_key`, no backfill, null for client-ingested and older rows). The digest means the analytics table never holds a booking or action id. A repeat answers `DUPLICATE`; the unique index also settles concurrent relays.
- **Retry and dead letter**: the provider outbox handler throws on any failure (marketplace down, typed 503, refused payload), so the row retries with backoff and is DEAD after 8 attempts, visible to ops and replayable (replay is safe because of the key). The signed port adds its own keyed replay (business key = `eventKey`).
- **Order and replay**: counts are commutative; the stored `createdAt` is the claimed `occurredAt` when plausible (not older than the aggregate window, not more than 5 minutes ahead), else the arrival time, so a late event lands in its own window.
- **Tenant scoping**: `market` is the tenant boundary. A key already recorded for another market is refused (409 `ANALYTICS_EVENT_TENANT_MISMATCH`, never re-bound). The kill switch is evaluated per market. Only the provider may call the handle (`SEPARATION_PORT_ALLOWED_CALLERS`).
- **Closed classified set (G01 S12 R006)**: only `eventKey`, `action` (closed list of 11), `market`, `occurredAt` and the bounded optional tokens `specialtyCode`, `providerId`, `code`, `district` (slug), `careType`, `serviceLocation`. Counts and ids only: no patient or account reference, no free text. Validated on the provider before sending (contract schema) and again on the marketplace (typed 400 `ANALYTICS_EVENT_INVALID`, values that look like personal data refused).
- **Kill switch**: flag `kiorly.analytics_event_delivery` (platform flag catalogue, class Module, default ON, no launch lock, no gate). OFF acknowledges the event and stores nothing (events are best effort by contract: a skipped event loses one count). Stored counts and the aggregate read are unaffected.
- **Not a message**: this is a data event. Messages to people still go only through the platform MessagingHub.

## Rollout and rollback
Deploy order: platform 0.14.0, then marketplace (consumer is inert until events arrive), then provider (delivery). Provider rows written before the marketplace serves the handle stay in the provider outbox and retry. Rollback: flip the kill switch, or redeploy the previous image; the migration is additive and its undo is two statements in the migration header.

## Tests
`apps/api/src/analytics/event-recorder/analytics-recorder.handle.unit.spec.ts` (duplicate counts once, out of order, poison, tenant mismatch, kill switch, contract schema equality) and `apps/api/test/analytics-event-recorder.int.spec.ts` (real database and the real signed port: wrong secret rejected, unique index, concurrent relays).

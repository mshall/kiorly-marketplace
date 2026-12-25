-- W418, contract analytics.event.v1 (write half). Additive and backward compatible: one nullable column and a unique index over it.
-- Existing rows and the client ingest keep a NULL key (PostgreSQL unique indexes allow many NULLs). No backfill, no data change, no drop.
-- Rollback: DROP INDEX "AnalyticsEvent_eventKey_key"; ALTER TABLE "AnalyticsEvent" DROP COLUMN "eventKey"; (safe: nothing else reads the column).
ALTER TABLE "AnalyticsEvent" ADD COLUMN "eventKey" TEXT;
CREATE UNIQUE INDEX "AnalyticsEvent_eventKey_key" ON "AnalyticsEvent"("eventKey");

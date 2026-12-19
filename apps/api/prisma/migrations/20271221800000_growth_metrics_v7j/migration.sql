-- V7-J growth measurement events. Additive and idempotent. Pseudonymous subject key, closed enums, no free text, no medical content.
CREATE TABLE IF NOT EXISTS "GrowthMetricEvent" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "subjectKey" TEXT NOT NULL,
  "cohortKind" TEXT NOT NULL,
  "surface" TEXT NOT NULL DEFAULT 'WEB',
  "market" TEXT NOT NULL DEFAULT 'EG',
  "isStaff" BOOLEAN NOT NULL DEFAULT false,
  "isSynthetic" BOOLEAN NOT NULL DEFAULT false,
  "outcome" TEXT NOT NULL DEFAULT 'SUCCESS',
  "readBackOk" BOOLEAN NOT NULL DEFAULT false,
  "taskKind" TEXT,
  "connectedProviders" INTEGER,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GrowthMetricEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "GrowthMetricEvent_eventId_key" ON "GrowthMetricEvent"("eventId");
CREATE INDEX IF NOT EXISTS "GrowthMetricEvent_name_occurredAt_idx" ON "GrowthMetricEvent"("name", "occurredAt");
CREATE INDEX IF NOT EXISTS "GrowthMetricEvent_subjectKey_occurredAt_idx" ON "GrowthMetricEvent"("subjectKey", "occurredAt");

-- Workstream C (additive): durable exception lifecycle + revenue snapshot history. No existing table is altered.
CREATE TABLE IF NOT EXISTS "ControlCenterExceptionRecord" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "queueId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerSub" TEXT,
    "slaDueAt" TIMESTAMP(3),
    "caseRef" TEXT,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "verificationMethod" TEXT,
    "verificationEvidenceRef" TEXT,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "dismissedBy" TEXT,
    "dismissedAt" TIMESTAMP(3),
    "dismissedUntil" TIMESTAMP(3),
    "dismissalReason" TEXT,
    "opsTaskId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ControlCenterExceptionRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ControlCenterExceptionRecord_state_chk" CHECK ("state" IN ('OPEN','ACKNOWLEDGED','RESOLVED','VERIFIED','DISMISSED')),
    CONSTRAINT "ControlCenterExceptionRecord_verifier_chk" CHECK ("state" <> 'VERIFIED' OR ("verifiedBy" IS NOT NULL AND "verifiedBy" <> COALESCE("resolvedBy", '')))
);
CREATE INDEX IF NOT EXISTS "ControlCenterExceptionRecord_dedupeKey_state_idx" ON "ControlCenterExceptionRecord"("dedupeKey", "state");
CREATE INDEX IF NOT EXISTS "ControlCenterExceptionRecord_state_severity_idx" ON "ControlCenterExceptionRecord"("state", "severity");
-- at most one live (not VERIFIED) record per dedupeKey: concurrent first touches cannot create two
CREATE UNIQUE INDEX IF NOT EXISTS "ControlCenterExceptionRecord_one_live_idx" ON "ControlCenterExceptionRecord"("dedupeKey") WHERE "state" <> 'VERIFIED';

CREATE TABLE IF NOT EXISTS "ControlCenterExceptionEvent" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "note" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ControlCenterExceptionEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ControlCenterExceptionEvent_recordId_at_idx" ON "ControlCenterExceptionEvent"("recordId", "at");

CREATE OR REPLACE FUNCTION cc_exception_event_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'ControlCenterExceptionEvent is append-only'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS cc_exception_event_append_only ON "ControlCenterExceptionEvent";
CREATE TRIGGER cc_exception_event_append_only BEFORE UPDATE OR DELETE ON "ControlCenterExceptionEvent" FOR EACH ROW EXECUTE FUNCTION cc_exception_event_immutable();

CREATE TABLE IF NOT EXISTS "ControlCenterRevenueSnapshot" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "subscriptionKey" TEXT NOT NULL,
    "canonicalOrgId" TEXT,
    "vertical" TEXT NOT NULL,
    "market" TEXT,
    "status" TEXT NOT NULL,
    "currency" TEXT,
    "contractedMonthlyMinor" BIGINT,
    "basis" TEXT NOT NULL,
    "sourceAsOf" TIMESTAMP(3) NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ControlCenterRevenueSnapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ControlCenterRevenueSnapshot_period_chk" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "ControlCenterRevenueSnapshot_basis_chk" CHECK ("basis" IN ('CALCULATED','ESTIMATED','UNAVAILABLE')),
    CONSTRAINT "ControlCenterRevenueSnapshot_amount_chk" CHECK (("basis" = 'UNAVAILABLE' AND "contractedMonthlyMinor" IS NULL) OR ("basis" <> 'UNAVAILABLE' AND "contractedMonthlyMinor" IS NOT NULL AND "contractedMonthlyMinor" >= 0 AND "currency" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "ControlCenterRevenueSnapshot_period_subscriptionKey_key" ON "ControlCenterRevenueSnapshot"("period", "subscriptionKey");
CREATE INDEX IF NOT EXISTS "ControlCenterRevenueSnapshot_canonicalOrgId_period_idx" ON "ControlCenterRevenueSnapshot"("canonicalOrgId", "period");

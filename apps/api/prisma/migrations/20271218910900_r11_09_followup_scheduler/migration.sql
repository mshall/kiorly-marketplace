-- R11-09: durable automatic provider follow-up scheduler (additive).
-- Lease columns follow CmsPublishRun; unique idempotencyKey on runs is unchanged.

ALTER TABLE "GrowthProviderFollowUpRun" ADD COLUMN IF NOT EXISTS "leaseHolder" TEXT;
ALTER TABLE "GrowthProviderFollowUpRun" ADD COLUMN IF NOT EXISTS "leaseUntil" TIMESTAMP(3);
ALTER TABLE "GrowthProviderFollowUpRun" ADD COLUMN IF NOT EXISTS "attemptCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GrowthProviderFollowUpRun" ADD COLUMN IF NOT EXISTS "lastError" TEXT;
ALTER TABLE "GrowthProviderFollowUpRun" ADD COLUMN IF NOT EXISTS "nextRetryAt" TIMESTAMP(3);
ALTER TABLE "GrowthProviderFollowUpRun" ADD COLUMN IF NOT EXISTS "scheduledFor" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "GrowthProviderFollowUpRun_status_nextRetryAt_idx" ON "GrowthProviderFollowUpRun"("status", "nextRetryAt");
CREATE INDEX IF NOT EXISTS "GrowthProviderFollowUpRun_status_leaseUntil_idx" ON "GrowthProviderFollowUpRun"("status", "leaseUntil");

CREATE TABLE IF NOT EXISTS "GrowthProviderFollowUpSchedulerLease" (
  "id" TEXT NOT NULL,
  "leaseHolder" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "lastTickAt" TIMESTAMP(3),
  "lastError" TEXT,
  "lastResult" JSONB NOT NULL DEFAULT '{}',
  "cursorOrg" TEXT,
  "cursorProspect" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GrowthProviderFollowUpSchedulerLease_pkey" PRIMARY KEY ("id")
);

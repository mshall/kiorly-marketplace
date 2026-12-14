-- ENT-03 / ENT-04: Unified Reporting Center + Secure Export metadata (additive).
-- Artifact bodies stay process-local (control-center-export-ttl); these tables hold
-- saved views, schedules, shares, and export request lifecycle only. No warehouse.

CREATE TABLE IF NOT EXISTS "ControlCenterSavedReport" (
  "id" TEXT NOT NULL,
  "ownerSub" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "filters" JSONB NOT NULL,
  "columns" TEXT[] NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ControlCenterSavedReport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterSavedReport_ownerSub_idx" ON "ControlCenterSavedReport"("ownerSub");
CREATE INDEX IF NOT EXISTS "ControlCenterSavedReport_domain_idx" ON "ControlCenterSavedReport"("domain");

CREATE TABLE IF NOT EXISTS "ControlCenterReportShare" (
  "id" TEXT NOT NULL,
  "savedReportId" TEXT,
  "scheduleId" TEXT,
  "sharedWithSub" TEXT NOT NULL,
  "sharedBySub" TEXT NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ControlCenterReportShare_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterReportShare_sharedWithSub_idx" ON "ControlCenterReportShare"("sharedWithSub");
CREATE INDEX IF NOT EXISTS "ControlCenterReportShare_savedReportId_idx" ON "ControlCenterReportShare"("savedReportId");
CREATE INDEX IF NOT EXISTS "ControlCenterReportShare_scheduleId_idx" ON "ControlCenterReportShare"("scheduleId");

CREATE TABLE IF NOT EXISTS "ControlCenterScheduledReport" (
  "id" TEXT NOT NULL,
  "ownerSub" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "cron" TEXT NOT NULL,
  "filters" JSONB NOT NULL,
  "columns" TEXT[] NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "generationStatus" TEXT NOT NULL DEFAULT 'IDLE',
  "nextRunAt" TIMESTAMP(3) NOT NULL,
  "lastRunAt" TIMESTAMP(3),
  "lastExportId" TEXT,
  "lastFailureCode" TEXT,
  "revokedAt" TIMESTAMP(3),
  "revokedBy" TEXT,
  "revokeReason" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ControlCenterScheduledReport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterScheduledReport_ownerSub_status_idx" ON "ControlCenterScheduledReport"("ownerSub", "status");
CREATE INDEX IF NOT EXISTS "ControlCenterScheduledReport_status_nextRunAt_idx" ON "ControlCenterScheduledReport"("status", "nextRunAt");
CREATE INDEX IF NOT EXISTS "ControlCenterScheduledReport_domain_idx" ON "ControlCenterScheduledReport"("domain");

CREATE TABLE IF NOT EXISTS "ControlCenterExportRequest" (
  "id" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "sensitivity" TEXT NOT NULL,
  "actorSub" TEXT NOT NULL,
  "approverSub" TEXT,
  "approvedAt" TIMESTAMP(3),
  "filters" JSONB NOT NULL,
  "columns" TEXT[] NOT NULL,
  "markets" TEXT[] NOT NULL,
  "resourceScope" JSONB NOT NULL,
  "artifactId" TEXT,
  "byteLength" INTEGER NOT NULL DEFAULT 0,
  "rows" INTEGER NOT NULL DEFAULT 0,
  "truncated" BOOLEAN NOT NULL DEFAULT false,
  "expiresAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedBy" TEXT,
  "revokeReason" TEXT,
  "failureCode" TEXT,
  "retentionUntil" TIMESTAMP(3),
  "scheduleId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ControlCenterExportRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterExportRequest_actorSub_status_idx" ON "ControlCenterExportRequest"("actorSub", "status");
CREATE INDEX IF NOT EXISTS "ControlCenterExportRequest_status_createdAt_idx" ON "ControlCenterExportRequest"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "ControlCenterExportRequest_artifactId_idx" ON "ControlCenterExportRequest"("artifactId");
CREATE INDEX IF NOT EXISTS "ControlCenterExportRequest_domain_idx" ON "ControlCenterExportRequest"("domain");

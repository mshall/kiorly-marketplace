-- R10-17 / R10-19 / R10-20: provider acquisition CRM + activity policies + automated follow-ups (additive).

CREATE TABLE IF NOT EXISTS "GrowthProviderProspect" (
  "id" TEXT NOT NULL,
  "market" TEXT NOT NULL DEFAULT 'EG',
  "vertical" TEXT NOT NULL DEFAULT 'CLINIC',
  "displayName" TEXT NOT NULL,
  "stage" TEXT NOT NULL DEFAULT 'PROSPECT',
  "source" TEXT NOT NULL DEFAULT 'OUTBOUND',
  "sourceDetail" TEXT,
  "contactPrefChannel" TEXT,
  "contactOutcome" TEXT,
  "ownerSub" TEXT,
  "demoAt" TIMESTAMP(3),
  "proposalRef" TEXT,
  "offerRef" TEXT,
  "migrationAssessmentStatus" TEXT NOT NULL DEFAULT 'NOT_STARTED',
  "linkedOrgRef" TEXT,
  "registrationState" TEXT NOT NULL DEFAULT 'UNREGISTERED',
  "lostReason" TEXT,
  "duplicateOfId" TEXT,
  "duplicateInvestigationStatus" TEXT NOT NULL DEFAULT 'OPEN',
  "followUpAt" TIMESTAMP(3),
  "notes" TEXT NOT NULL DEFAULT '',
  "importBatchRef" TEXT,
  "createdBy" TEXT NOT NULL,
  "updatedBy" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "convertedAt" TIMESTAMP(3),
  "lostAt" TIMESTAMP(3),
  "reEngagedAt" TIMESTAMP(3),
  "onboardingHandoffAt" TIMESTAMP(3),
  CONSTRAINT "GrowthProviderProspect_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "GrowthProviderProspect_stage_market_updatedAt_idx" ON "GrowthProviderProspect"("stage", "market", "updatedAt");
CREATE INDEX IF NOT EXISTS "GrowthProviderProspect_ownerSub_stage_idx" ON "GrowthProviderProspect"("ownerSub", "stage");
CREATE INDEX IF NOT EXISTS "GrowthProviderProspect_linkedOrgRef_idx" ON "GrowthProviderProspect"("linkedOrgRef");
CREATE INDEX IF NOT EXISTS "GrowthProviderProspect_source_stage_idx" ON "GrowthProviderProspect"("source", "stage");
CREATE INDEX IF NOT EXISTS "GrowthProviderProspect_importBatchRef_idx" ON "GrowthProviderProspect"("importBatchRef");
CREATE INDEX IF NOT EXISTS "GrowthProviderProspect_displayName_idx" ON "GrowthProviderProspect"("displayName");

CREATE TABLE IF NOT EXISTS "GrowthProviderProspectHistory" (
  "id" TEXT NOT NULL,
  "prospectId" TEXT NOT NULL,
  "fromStage" TEXT,
  "toStage" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "note" TEXT,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GrowthProviderProspectHistory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "GrowthProviderProspectHistory_prospectId_at_idx" ON "GrowthProviderProspectHistory"("prospectId", "at");

DO $$ BEGIN
  ALTER TABLE "GrowthProviderProspectHistory" ADD CONSTRAINT "GrowthProviderProspectHistory_prospectId_fkey"
    FOREIGN KEY ("prospectId") REFERENCES "GrowthProviderProspect"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "GrowthActivityPolicyVersion" (
  "id" TEXT NOT NULL,
  "market" TEXT NOT NULL DEFAULT 'EG',
  "vertical" TEXT NOT NULL DEFAULT 'ALL',
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "thresholds" JSONB NOT NULL,
  "meaningfulActivityKinds" JSONB NOT NULL,
  "productMilestones" JSONB NOT NULL,
  "marker" TEXT NOT NULL DEFAULT 'PROPOSED_DEFAULT',
  "createdBy" TEXT NOT NULL,
  "approvedBy" TEXT,
  "activatedAt" TIMESTAMP(3),
  "retiredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GrowthActivityPolicyVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "GrowthActivityPolicyVersion_market_vertical_version_key" ON "GrowthActivityPolicyVersion"("market", "vertical", "version");
CREATE INDEX IF NOT EXISTS "GrowthActivityPolicyVersion_market_status_idx" ON "GrowthActivityPolicyVersion"("market", "status");
CREATE INDEX IF NOT EXISTS "GrowthActivityPolicyVersion_status_activatedAt_idx" ON "GrowthActivityPolicyVersion"("status", "activatedAt");

CREATE TABLE IF NOT EXISTS "GrowthProviderFollowUpRule" (
  "id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "triggerKind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "paused" BOOLEAN NOT NULL DEFAULT false,
  "scope" JSONB NOT NULL DEFAULT '{}',
  "conditions" JSONB NOT NULL DEFAULT '{}',
  "cooldownHours" INTEGER NOT NULL DEFAULT 168,
  "dedupeKeyTemplate" TEXT NOT NULL DEFAULT '{triggerKind}:{targetRef}',
  "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
  "actionKind" TEXT NOT NULL DEFAULT 'INTERNAL_TASK',
  "allowFinancialMutation" BOOLEAN NOT NULL DEFAULT false,
  "allowExternalMessaging" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "updatedBy" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GrowthProviderFollowUpRule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "GrowthProviderFollowUpRule_key_key" ON "GrowthProviderFollowUpRule"("key");
CREATE INDEX IF NOT EXISTS "GrowthProviderFollowUpRule_enabled_paused_triggerKind_idx" ON "GrowthProviderFollowUpRule"("enabled", "paused", "triggerKind");

CREATE TABLE IF NOT EXISTS "GrowthProviderFollowUpRun" (
  "id" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "triggerKind" TEXT NOT NULL,
  "targetRef" TEXT NOT NULL,
  "targetKind" TEXT NOT NULL DEFAULT 'ORG',
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
  "skipReason" TEXT,
  "taskId" TEXT,
  "notificationDraftId" TEXT,
  "approvedBy" TEXT,
  "approvedAt" TIMESTAMP(3),
  "executedAt" TIMESTAMP(3),
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GrowthProviderFollowUpRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "GrowthProviderFollowUpRun_idempotencyKey_key" ON "GrowthProviderFollowUpRun"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "GrowthProviderFollowUpRun_ruleId_status_idx" ON "GrowthProviderFollowUpRun"("ruleId", "status");
CREATE INDEX IF NOT EXISTS "GrowthProviderFollowUpRun_targetRef_triggerKind_status_idx" ON "GrowthProviderFollowUpRun"("targetRef", "triggerKind", "status");
CREATE INDEX IF NOT EXISTS "GrowthProviderFollowUpRun_status_createdAt_idx" ON "GrowthProviderFollowUpRun"("status", "createdAt");

DO $$ BEGIN
  ALTER TABLE "GrowthProviderFollowUpRun" ADD CONSTRAINT "GrowthProviderFollowUpRun_ruleId_fkey"
    FOREIGN KEY ("ruleId") REFERENCES "GrowthProviderFollowUpRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

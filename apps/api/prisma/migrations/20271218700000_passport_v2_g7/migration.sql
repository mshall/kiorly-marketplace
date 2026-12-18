-- CreateTable
CREATE TABLE "PassportV2QueuedAction" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "contextRef" TEXT NOT NULL,
    "assignmentRef" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "baseRevision" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "resultCode" TEXT,
    "admissionRef" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "clientCreatedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2QueuedAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2SyncTarget" (
    "contextRef" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "orgRef" TEXT,
    "branchRef" TEXT,
    "consentRevoked" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2SyncTarget_pkey" PRIMARY KEY ("contextRef")
);

-- CreateTable
CREATE TABLE "PassportV2OpsCase" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "ownerSub" TEXT,
    "reason" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "orgRef" TEXT,
    "branchRef" TEXT,
    "sourceRef" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL DEFAULT '[]',
    "nextStep" TEXT NOT NULL,
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2OpsCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2OpsCaseEvent" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fromState" TEXT NOT NULL,
    "toState" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2OpsCaseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ExceptionalAccess" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "requester" TEXT NOT NULL,
    "reviewer" TEXT,
    "purpose" TEXT NOT NULL,
    "scopeRef" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ExceptionalAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2AcquisitionEvent" (
    "eventKey" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "facility" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "personKey" TEXT,
    "recordKey" TEXT NOT NULL,
    "touch" TEXT,
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "staff" BOOLEAN NOT NULL DEFAULT false,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2AcquisitionEvent_pkey" PRIMARY KEY ("eventKey")
);

-- CreateTable
CREATE TABLE "PassportV2AcquisitionCost" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "product" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2AcquisitionCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ToolkitProfile" (
    "orgRef" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "brandColor" TEXT,
    "logoRef" TEXT,
    "hoursSet" BOOLEAN NOT NULL DEFAULT false,
    "servicesCount" INTEGER NOT NULL DEFAULT 0,
    "languages" JSONB NOT NULL DEFAULT '[]',
    "addressSet" BOOLEAN NOT NULL DEFAULT false,
    "contactSet" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2ToolkitProfile_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "PassportV2JoinCode" (
    "code" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "branchRef" TEXT,
    "branchName" TEXT,
    "locale" TEXT NOT NULL,
    "scans" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2JoinCode_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "PassportV2ToolkitCounter" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "branchRef" TEXT,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "day" TIMESTAMP(3) NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ToolkitCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ToolkitSample" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ToolkitSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PassportV2QueuedAction_ownerSub_state_idx" ON "PassportV2QueuedAction"("ownerSub", "state");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2QueuedAction_ownerSub_idempotencyKey_key" ON "PassportV2QueuedAction"("ownerSub", "idempotencyKey");

-- CreateIndex
CREATE INDEX "PassportV2OpsCase_queue_state_priority_idx" ON "PassportV2OpsCase"("queue", "state", "priority");

-- CreateIndex
CREATE INDEX "PassportV2OpsCase_market_branchRef_idx" ON "PassportV2OpsCase"("market", "branchRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2OpsCase_queue_sourceRef_key" ON "PassportV2OpsCase"("queue", "sourceRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2OpsCaseEvent_caseId_seq_key" ON "PassportV2OpsCaseEvent"("caseId", "seq");

-- CreateIndex
CREATE INDEX "PassportV2ExceptionalAccess_caseId_status_idx" ON "PassportV2ExceptionalAccess"("caseId", "status");

-- CreateIndex
CREATE INDEX "PassportV2AcquisitionEvent_occurredAt_stage_idx" ON "PassportV2AcquisitionEvent"("occurredAt", "stage");

-- CreateIndex
CREATE INDEX "PassportV2AcquisitionEvent_facility_stage_idx" ON "PassportV2AcquisitionEvent"("facility", "stage");

-- CreateIndex
CREATE INDEX "PassportV2AcquisitionCost_occurredAt_idx" ON "PassportV2AcquisitionCost"("occurredAt");

-- CreateIndex
CREATE INDEX "PassportV2JoinCode_orgRef_idx" ON "PassportV2JoinCode"("orgRef");

-- CreateIndex
CREATE INDEX "PassportV2ToolkitCounter_orgRef_kind_day_idx" ON "PassportV2ToolkitCounter"("orgRef", "kind", "day");

-- CreateIndex
CREATE INDEX "PassportV2ToolkitSample_orgRef_kind_idx" ON "PassportV2ToolkitSample"("orgRef", "kind");

-- AddForeignKey
ALTER TABLE "PassportV2OpsCaseEvent" ADD CONSTRAINT "PassportV2OpsCaseEvent_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "PassportV2OpsCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportV2ExceptionalAccess" ADD CONSTRAINT "PassportV2ExceptionalAccess_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "PassportV2OpsCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;


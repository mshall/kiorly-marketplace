-- WS4 Control Center enterprise operations (CLOSE-028..036). Additive only: new tables + nullable/defaulted ticket columns. No data rewrite.
-- AlterTable
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN     "escalatedAt" TIMESTAMP(3),
ADD COLUMN     "escalationTier" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "firstResponseAt" TIMESTAMP(3),
ADD COLUMN     "queue" TEXT NOT NULL DEFAULT 'GENERAL';

-- CreateTable
CREATE TABLE "ControlCenterGovernedAction" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "targetType" TEXT NOT NULL,
    "targetRef" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "reason" TEXT NOT NULL,
    "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decisionNote" TEXT,
    "appliedBy" TEXT,
    "appliedAt" TIMESTAMP(3),
    "result" JSONB,
    "failureCode" TEXT,
    "contentHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterGovernedAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterTrustSafetyCase" (
    "id" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "organizationId" TEXT,
    "tenantId" TEXT,
    "vertical" TEXT,
    "subjectType" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "summary" TEXT NOT NULL,
    "assigneeSub" TEXT,
    "sourceRef" TEXT,
    "governedActionId" TEXT,
    "resolution" TEXT,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ControlCenterTrustSafetyCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterIncident" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DECLARED',
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "markets" TEXT[] DEFAULT ARRAY['EG']::TEXT[],
    "components" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "commanderSub" TEXT,
    "customerImpact" TEXT,
    "timeline" JSONB NOT NULL DEFAULT '[]',
    "rootCause" TEXT,
    "postmortemRef" TEXT,
    "followUps" JSONB NOT NULL DEFAULT '[]',
    "declaredBy" TEXT NOT NULL,
    "declaredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mitigatedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterComplianceItem" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "controlKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerSub" TEXT,
    "dueAt" TIMESTAMP(3),
    "evidenceRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signalKey" TEXT,
    "sourceRef" TEXT,
    "riskAcceptedBy" TEXT,
    "riskAcceptedUntil" TIMESTAMP(3),
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "verifiedBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterComplianceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterCustomRole" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "baseRole" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "governedActionId" TEXT,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterCustomRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterRoleDelegation" (
    "id" TEXT NOT NULL,
    "delegatorSub" TEXT NOT NULL,
    "delegateSub" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "customRoleKey" TEXT,
    "productScope" TEXT NOT NULL,
    "countries" TEXT[] DEFAULT ARRAY['EG']::TEXT[],
    "verticals" TEXT[] DEFAULT ARRAY['*']::TEXT[],
    "organizations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tenants" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveUntil" TIMESTAMP(3) NOT NULL,
    "governedActionId" TEXT,
    "approvedBy" TEXT,
    "revokedBy" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterRoleDelegation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterAccessReviewCampaign" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "productScope" TEXT NOT NULL DEFAULT 'global',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "dueAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "closedBy" TEXT,
    "closedAt" TIMESTAMP(3),
    "summary" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterAccessReviewCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterAccessReviewItem" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "grantKind" TEXT NOT NULL,
    "grantRef" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "decision" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "revokeResult" TEXT,

    CONSTRAINT "ControlCenterAccessReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ControlCenterGovernedAction_status_domain_idx" ON "ControlCenterGovernedAction"("status", "domain");

-- CreateIndex
CREATE INDEX "ControlCenterGovernedAction_targetType_targetRef_idx" ON "ControlCenterGovernedAction"("targetType", "targetRef");

-- CreateIndex
CREATE INDEX "ControlCenterGovernedAction_requestedBy_createdAt_idx" ON "ControlCenterGovernedAction"("requestedBy", "createdAt");

-- CreateIndex
CREATE INDEX "ControlCenterTrustSafetyCase_productScope_market_status_idx" ON "ControlCenterTrustSafetyCase"("productScope", "market", "status");

-- CreateIndex
CREATE INDEX "ControlCenterTrustSafetyCase_subjectType_subjectRef_idx" ON "ControlCenterTrustSafetyCase"("subjectType", "subjectRef");

-- CreateIndex
CREATE INDEX "ControlCenterIncident_status_severity_idx" ON "ControlCenterIncident"("status", "severity");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterComplianceItem_signalKey_key" ON "ControlCenterComplianceItem"("signalKey");

-- CreateIndex
CREATE INDEX "ControlCenterComplianceItem_status_framework_idx" ON "ControlCenterComplianceItem"("status", "framework");

-- CreateIndex
CREATE INDEX "ControlCenterComplianceItem_market_status_idx" ON "ControlCenterComplianceItem"("market", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ControlCenterCustomRole_key_key" ON "ControlCenterCustomRole"("key");

-- CreateIndex
CREATE INDEX "ControlCenterRoleDelegation_delegateSub_status_idx" ON "ControlCenterRoleDelegation"("delegateSub", "status");

-- CreateIndex
CREATE INDEX "ControlCenterRoleDelegation_status_effectiveUntil_idx" ON "ControlCenterRoleDelegation"("status", "effectiveUntil");

-- CreateIndex
CREATE INDEX "ControlCenterAccessReviewItem_campaignId_decision_idx" ON "ControlCenterAccessReviewItem"("campaignId", "decision");

-- CreateIndex
CREATE INDEX "ControlCenterSupportTicket_queue_status_idx" ON "ControlCenterSupportTicket"("queue", "status");


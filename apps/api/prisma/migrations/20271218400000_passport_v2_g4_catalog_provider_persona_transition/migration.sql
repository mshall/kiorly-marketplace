-- PASSPORT V2 g4 (sections 09 to 12). Additive only: new tables and indexes, no change to existing ones.
-- CreateTable
CREATE TABLE "Pv2ServiceConcept" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "names" JSONB NOT NULL DEFAULT '{}',
    "synonyms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "codes" JSONB NOT NULL DEFAULT '[]',
    "mergedIntoId" TEXT,
    "createdBy" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2ServiceConcept_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceConceptVersion" (
    "id" TEXT NOT NULL,
    "conceptId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changedBy" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2ServiceConceptVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceMapping" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "localName" TEXT NOT NULL,
    "localWording" JSONB NOT NULL DEFAULT '{}',
    "localAttributes" JSONB NOT NULL DEFAULT '{}',
    "conceptId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNMAPPED',
    "source" TEXT NOT NULL DEFAULT 'PROVIDER_ASSERTED',
    "confidence" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "proposedBy" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2ServiceMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceEquivalence" (
    "id" TEXT NOT NULL,
    "conceptA" TEXT NOT NULL,
    "conceptB" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VALIDATED',
    "validatedBy" TEXT NOT NULL,
    "withdrawnBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "Pv2ServiceEquivalence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ServiceRestructure" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "actor" TEXT NOT NULL,
    "undoneBy" TEXT,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2ServiceRestructure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2PublicationConsent" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2PublicationConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2AffiliationDispute" (
    "id" TEXT NOT NULL,
    "affiliationId" TEXT NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priorStatus" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2AffiliationDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2DuplicateCase" (
    "id" TEXT NOT NULL,
    "primaryId" TEXT NOT NULL,
    "duplicateId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2DuplicateCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ActingSession" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "sid" TEXT NOT NULL,
    "tabId" TEXT NOT NULL,
    "persona" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "orgId" TEXT,
    "branchId" TEXT,
    "partition" TEXT NOT NULL,
    "stepUpAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2ActingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2ProviderTransition" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "createdBy" TEXT NOT NULL,
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2ProviderTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2TransitionTask" (
    "id" TEXT NOT NULL,
    "transitionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "patientSub" TEXT,
    "owner" TEXT NOT NULL,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "choice" TEXT,
    "deadline" TIMESTAMP(3),
    "detail" JSONB NOT NULL DEFAULT '{}',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2TransitionTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2CustodyPlan" (
    "id" TEXT NOT NULL,
    "transitionId" TEXT NOT NULL,
    "custodianOrgId" TEXT,
    "retentionYears" INTEGER,
    "recordRequestChannel" TEXT,
    "exportPolicy" TEXT,
    "supportContact" TEXT,
    "continuityPlan" TEXT,
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "submittedBy" TEXT,
    "reviewers" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2CustodyPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G4Audit" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G4Audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Pv2ServiceConcept_status_idx" ON "Pv2ServiceConcept"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2ServiceConceptVersion_conceptId_version_key" ON "Pv2ServiceConceptVersion"("conceptId", "version");

-- CreateIndex
CREATE INDEX "Pv2ServiceMapping_conceptId_status_idx" ON "Pv2ServiceMapping"("conceptId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2ServiceMapping_orgId_localId_key" ON "Pv2ServiceMapping"("orgId", "localId");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2ServiceEquivalence_conceptA_conceptB_key" ON "Pv2ServiceEquivalence"("conceptA", "conceptB");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2PublicationConsent_practitionerId_facilityId_market_key" ON "Pv2PublicationConsent"("practitionerId", "facilityId", "market");

-- CreateIndex
CREATE INDEX "Pv2AffiliationDispute_affiliationId_status_idx" ON "Pv2AffiliationDispute"("affiliationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2DuplicateCase_primaryId_duplicateId_key" ON "Pv2DuplicateCase"("primaryId", "duplicateId");

-- CreateIndex
CREATE INDEX "Pv2ActingSession_sub_persona_revokedAt_idx" ON "Pv2ActingSession"("sub", "persona", "revokedAt");

-- CreateIndex
CREATE INDEX "Pv2ActingSession_sid_idx" ON "Pv2ActingSession"("sid");

-- CreateIndex
CREATE INDEX "Pv2ProviderTransition_orgId_state_idx" ON "Pv2ProviderTransition"("orgId", "state");

-- CreateIndex
CREATE INDEX "Pv2ProviderTransition_subjectRef_state_idx" ON "Pv2ProviderTransition"("subjectRef", "state");

-- CreateIndex
CREATE INDEX "Pv2TransitionTask_patientSub_state_idx" ON "Pv2TransitionTask"("patientSub", "state");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2TransitionTask_transitionId_kind_ref_key" ON "Pv2TransitionTask"("transitionId", "kind", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2CustodyPlan_transitionId_key" ON "Pv2CustodyPlan"("transitionId");

-- CreateIndex
CREATE INDEX "Pv2G4Audit_domain_subjectKind_subjectId_createdAt_idx" ON "Pv2G4Audit"("domain", "subjectKind", "subjectId", "createdAt");


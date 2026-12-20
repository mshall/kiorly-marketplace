-- OB-14 self-service applicant portal (kiorly.provider_applicant_portal). Additive only: three new tables.
CREATE TABLE "ProviderApplicantDraft" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "setup" JSONB NOT NULL DEFAULT '{}',
    "answers" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 0,
    "applicationId" TEXT,
    "locale" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "ProviderApplicantDraft_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderApplicantDraft_orgRef_key" ON "ProviderApplicantDraft"("orgRef");
CREATE UNIQUE INDEX "ProviderApplicantDraft_applicationId_key" ON "ProviderApplicantDraft"("applicationId");
CREATE INDEX "ProviderApplicantDraft_sub_closedAt_idx" ON "ProviderApplicantDraft"("sub", "closedAt");

CREATE TABLE "ProviderApplicantDocument" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "taskKey" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "scanVerdict" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "onBehalfOf" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersededAt" TIMESTAMP(3),
    CONSTRAINT "ProviderApplicantDocument_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProviderApplicantDocument_draftId_taskKey_idx" ON "ProviderApplicantDocument"("draftId", "taskKey");

CREATE TABLE "ProviderApplicantAssist" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "assistantSub" TEXT,
    "assistantName" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderApplicantAssist_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderApplicantAssist_codeHash_key" ON "ProviderApplicantAssist"("codeHash");
CREATE INDEX "ProviderApplicantAssist_draftId_idx" ON "ProviderApplicantAssist"("draftId");
CREATE INDEX "ProviderApplicantAssist_assistantSub_idx" ON "ProviderApplicantAssist"("assistantSub");

-- OB-35 non-clinical onboarding consultant (launch-locked OFF): turns (audit and budget) and proposals awaiting the applicant's confirmation.
CREATE TABLE "OnboardingConsultantTurn" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputChars" INTEGER NOT NULL DEFAULT 0,
    "outputChars" INTEGER NOT NULL DEFAULT 0,
    "toolCalls" JSONB NOT NULL DEFAULT '[]',
    "refused" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OnboardingConsultantTurn_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OnboardingConsultantTurn_draftId_createdAt_idx" ON "OnboardingConsultantTurn"("draftId", "createdAt");
CREATE INDEX "OnboardingConsultantTurn_sub_createdAt_idx" ON "OnboardingConsultantTurn"("sub", "createdAt");

CREATE TABLE "OnboardingConsultantProposal" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    CONSTRAINT "OnboardingConsultantProposal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OnboardingConsultantProposal_draftId_status_idx" ON "OnboardingConsultantProposal"("draftId", "status");

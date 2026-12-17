-- CreateTable
CREATE TABLE "PassportSupplySnapshot" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "resourceKey" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "uniqueSlots" INTEGER NOT NULL,
    "waitHours" DOUBLE PRECISION,
    "availabilityConfirmed" BOOLEAN,
    "integration" TEXT,
    "service" TEXT NOT NULL DEFAULT '',
    "priceMinMinor" INTEGER,
    "priceMaxMinor" INTEGER,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'SYNTHETIC_TEST',
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportSupplySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportLaunchScope" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "governorate" TEXT,
    "city" TEXT,
    "area" TEXT,
    "specialty" TEXT,
    "providerType" TEXT,
    "service" TEXT,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "label" TEXT,
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportLaunchScope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportLaunchTransition" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "scopeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fromState" TEXT NOT NULL,
    "toState" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "makerSub" TEXT NOT NULL,
    "checkerSub" TEXT,
    "reason" TEXT NOT NULL,
    "dryRun" JSONB,
    "readinessRunId" TEXT,
    "rollbackOf" TEXT,
    "effects" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),

    CONSTRAINT "PassportLaunchTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReadinessEvidence" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "metricId" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "sample" INTEGER NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportReadinessEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportReadinessRun" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "result" JSONB NOT NULL,
    "evaluatedBy" TEXT NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportReadinessRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportMarketWaitlist" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "area" TEXT,
    "interests" TEXT[],
    "channel" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "contactCipher" TEXT,
    "contactBlind" TEXT NOT NULL,
    "contactMask" TEXT,
    "purpose" TEXT NOT NULL,
    "noticeVersion" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "tokenHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "moveCount" INTEGER NOT NULL DEFAULT 0,
    "regionMovedAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportMarketWaitlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistSuppression" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "contactBlind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportWaitlistSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "cities" TEXT[],
    "areas" TEXT[],
    "interests" TEXT[],
    "channel" TEXT NOT NULL,
    "language" TEXT,
    "cap" INTEGER NOT NULL,
    "scheduledFor" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduledCount" INTEGER,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preparedAt" TIMESTAMP(3),

    CONSTRAINT "PassportWaitlistCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportWaitlistDelivery" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportWaitlistDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportGrowthEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "channel" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL,
    "staff" BOOLEAN NOT NULL,
    "props" JSONB NOT NULL DEFAULT '{}',
    "fingerprint" TEXT NOT NULL,
    "dedupeKey" TEXT,

    CONSTRAINT "PassportGrowthEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportGrowthOptOut" (
    "subjectRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportGrowthOptOut_pkey" PRIMARY KEY ("subjectRef")
);

-- CreateTable
CREATE TABLE "PassportGrowthCost" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "channel" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "synthetic" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportGrowthCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportGrowthScenario" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportGrowthScenario_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PassportSupplySnapshot_resourceKey_idx" ON "PassportSupplySnapshot"("resourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "PassportSupplySnapshot_providerId_windowStart_service_key" ON "PassportSupplySnapshot"("providerId", "windowStart", "service");

-- CreateIndex
CREATE UNIQUE INDEX "PassportLaunchScope_scopeKey_key" ON "PassportLaunchScope"("scopeKey");

-- CreateIndex
CREATE INDEX "PassportLaunchScope_country_idx" ON "PassportLaunchScope"("country");

-- CreateIndex
CREATE INDEX "PassportLaunchTransition_scopeId_status_effectiveAt_idx" ON "PassportLaunchTransition"("scopeId", "status", "effectiveAt");

-- CreateIndex
CREATE INDEX "PassportReadinessEvidence_scopeKey_metricId_observedAt_idx" ON "PassportReadinessEvidence"("scopeKey", "metricId", "observedAt");

-- CreateIndex
CREATE INDEX "PassportReadinessRun_scopeKey_evaluatedAt_idx" ON "PassportReadinessRun"("scopeKey", "evaluatedAt");

-- CreateIndex
CREATE INDEX "PassportMarketWaitlist_market_city_status_idx" ON "PassportMarketWaitlist"("market", "city", "status");

-- CreateIndex
CREATE INDEX "PassportMarketWaitlist_ipHash_createdAt_idx" ON "PassportMarketWaitlist"("ipHash", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportMarketWaitlist_market_contactBlind_key" ON "PassportMarketWaitlist"("market", "contactBlind");

-- CreateIndex
CREATE UNIQUE INDEX "PassportWaitlistSuppression_market_contactBlind_key" ON "PassportWaitlistSuppression"("market", "contactBlind");

-- CreateIndex
CREATE UNIQUE INDEX "PassportWaitlistDelivery_campaignId_entryId_key" ON "PassportWaitlistDelivery"("campaignId", "entryId");

-- CreateIndex
CREATE INDEX "PassportGrowthEvent_type_occurredAt_idx" ON "PassportGrowthEvent"("type", "occurredAt");

-- CreateIndex
CREATE INDEX "PassportGrowthEvent_subjectRef_idx" ON "PassportGrowthEvent"("subjectRef");

-- CreateIndex
CREATE UNIQUE INDEX "PassportGrowthEvent_type_dedupeKey_key" ON "PassportGrowthEvent"("type", "dedupeKey");

-- CreateIndex
CREATE INDEX "PassportGrowthCost_occurredAt_idx" ON "PassportGrowthCost"("occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "PassportGrowthScenario_name_key" ON "PassportGrowthScenario"("name");

-- AddForeignKey
ALTER TABLE "PassportLaunchTransition" ADD CONSTRAINT "PassportLaunchTransition_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "PassportLaunchScope"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassportWaitlistDelivery" ADD CONSTRAINT "PassportWaitlistDelivery_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "PassportWaitlistCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;


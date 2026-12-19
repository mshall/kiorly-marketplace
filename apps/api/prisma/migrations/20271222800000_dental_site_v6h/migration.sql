-- V6-H Dental adapter for provider sites: additive only (four new tables, no change to existing ones).
-- Rollback of the release: leave PROVIDER_SITES_ENABLED unset (the adapter has no routes and no jobs of its own); the tables stay unused.
CREATE TABLE "DentalSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "targetBranchId" TEXT NOT NULL,
    "clinicianId" TEXT,
    "chairId" TEXT,
    "equipmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "durationMinutes" INTEGER,
    "totalMinor" INTEGER NOT NULL,
    "depositMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "acceptMode" TEXT NOT NULL,
    "cancellationCutoffHours" INTEGER NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DentalSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

CREATE TABLE "DentalSiteRequest" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "targetBranchId" TEXT NOT NULL,
    "appointmentRef" TEXT,
    "triageRef" TEXT,
    "clinicianId" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "ownerKey" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "acceptMode" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "depositMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "depositRetainedMinor" INTEGER NOT NULL DEFAULT 0,
    "cancellationCutoffHours" INTEGER NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DentalSiteRequest_pkey" PRIMARY KEY ("requestId")
);

CREATE TABLE "DentalSiteMedia" (
    "organizationId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "branchId" TEXT,
    "kind" TEXT NOT NULL,
    "subjectRef" TEXT,
    "contentHash" TEXT NOT NULL,
    "reviewState" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewedHash" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "consentKind" TEXT NOT NULL DEFAULT 'NONE',
    "consentId" TEXT,
    "grantedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "derivatives" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DentalSiteMedia_pkey" PRIMARY KEY ("organizationId","assetId")
);

CREATE TABLE "DentalSitePurge" (
    "purgeId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "tags" TEXT[],
    "derivativeIds" TEXT[],
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "DentalSitePurge_pkey" PRIMARY KEY ("purgeId")
);

CREATE INDEX "DentalSiteQuote_siteId_createdAt_idx" ON "DentalSiteQuote"("siteId", "createdAt");
CREATE INDEX "DentalSiteQuote_validUntil_idx" ON "DentalSiteQuote"("validUntil");
CREATE UNIQUE INDEX "DentalSiteRequest_appointmentRef_key" ON "DentalSiteRequest"("appointmentRef");
CREATE UNIQUE INDEX "DentalSiteRequest_siteId_requestKey_key" ON "DentalSiteRequest"("siteId", "requestKey");
CREATE INDEX "DentalSiteRequest_siteId_ownerKey_idx" ON "DentalSiteRequest"("siteId", "ownerKey");
CREATE INDEX "DentalSiteRequest_open_updatedAt_idx" ON "DentalSiteRequest"("open", "updatedAt");
CREATE INDEX "DentalSitePurge_state_createdAt_idx" ON "DentalSitePurge"("state", "createdAt");
CREATE INDEX "DentalSitePurge_organizationId_assetId_idx" ON "DentalSitePurge"("organizationId", "assetId");

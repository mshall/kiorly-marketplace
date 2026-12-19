-- V6-L Nursing adapter for provider sites: additive only (five new tables, no change to existing ones).
-- Rollback of the release: leave PROVIDER_SITES_ENABLED unset (the adapter has no routes and no jobs of its own); the tables stay unused.
CREATE TABLE "NursingSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "serviceKind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "visits" INTEGER NOT NULL,
    "perWeek" INTEGER NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "perVisitServiceMinor" INTEGER NOT NULL,
    "serviceTotalMinor" INTEGER NOT NULL,
    "travelTotalMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NursingSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

CREATE TABLE "NursingSiteRequest" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "serviceKind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "careNeed" TEXT NOT NULL,
    "requesterSub" TEXT NOT NULL,
    "requesterKind" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "subjectKey" TEXT,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "preferredFrom" TIMESTAMP(3) NOT NULL,
    "preferredTo" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "visitsTotal" INTEGER NOT NULL,
    "perWeek" INTEGER NOT NULL,
    "addressState" TEXT NOT NULL DEFAULT 'NOT_PROVIDED',
    "addressRef" TEXT,
    "eligibility" TEXT NOT NULL DEFAULT 'PENDING',
    "eligibilityReason" TEXT,
    "scheduleConfirmedAt" TIMESTAMP(3),
    "journey" JSONB NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "quotedPerVisitMinor" INTEGER NOT NULL,
    "quotedServiceMinor" INTEGER NOT NULL,
    "quotedTravelMinor" INTEGER NOT NULL,
    "quotedTotalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "paymentRef" TEXT,
    "paidMinor" INTEGER NOT NULL DEFAULT 0,
    "refundedMinor" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteRequest_pkey" PRIMARY KEY ("requestId")
);

CREATE TABLE "NursingSiteStaff" (
    "providerId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "siteScope" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "publicFirstName" TEXT,
    "credentialKind" TEXT NOT NULL,
    "credentialVerified" BOOLEAN NOT NULL DEFAULT false,
    "credentialValidUntil" TIMESTAMP(3) NOT NULL,
    "districts" TEXT[],
    "weekly" JSONB NOT NULL,
    "tzOffsetMinutes" INTEGER NOT NULL DEFAULT 120,
    "travelBufferMinutes" INTEGER NOT NULL DEFAULT 30,
    "leaves" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteStaff_pkey" PRIMARY KEY ("providerId","staffId")
);

CREATE TABLE "NursingSiteVisit" (
    "visitId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "providerId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "staffId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "blockFrom" TIMESTAMP(3) NOT NULL,
    "blockTo" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "holding" BOOLEAN NOT NULL DEFAULT true,
    "replacedFrom" TEXT,
    "assignKey" TEXT NOT NULL,
    "completionKey" TEXT,
    "completedAt" TIMESTAMP(3),
    "actualStartedAt" TIMESTAMP(3),
    "shiftMinutes" INTEGER,
    "endKind" TEXT,
    "consumed" BOOLEAN NOT NULL DEFAULT false,
    "handover" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteVisit_pkey" PRIMARY KEY ("visitId")
);

CREATE TABLE "NursingSiteEvent" (
    "siteId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "visitId" TEXT,
    "kind" TEXT NOT NULL,
    "actorRef" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteEvent_pkey" PRIMARY KEY ("siteId","eventKey")
);

CREATE INDEX "NursingSiteQuote_siteId_createdAt_idx" ON "NursingSiteQuote"("siteId", "createdAt");
CREATE INDEX "NursingSiteQuote_validUntil_idx" ON "NursingSiteQuote"("validUntil");
CREATE UNIQUE INDEX "NursingSiteRequest_siteId_requestKey_key" ON "NursingSiteRequest"("siteId", "requestKey");
CREATE INDEX "NursingSiteRequest_siteId_requesterSub_idx" ON "NursingSiteRequest"("siteId", "requesterSub");
CREATE INDEX "NursingSiteRequest_siteId_open_idx" ON "NursingSiteRequest"("siteId", "open");
CREATE INDEX "NursingSiteRequest_open_updatedAt_idx" ON "NursingSiteRequest"("open", "updatedAt");
CREATE INDEX "NursingSiteStaff_siteScope_idx" ON "NursingSiteStaff"("siteScope");
CREATE UNIQUE INDEX "NursingSiteVisit_siteId_assignKey_key" ON "NursingSiteVisit"("siteId", "assignKey");
CREATE INDEX "NursingSiteVisit_requestId_seq_idx" ON "NursingSiteVisit"("requestId", "seq");
CREATE INDEX "NursingSiteVisit_staffId_holding_blockFrom_idx" ON "NursingSiteVisit"("staffId", "holding", "blockFrom");
CREATE INDEX "NursingSiteVisit_providerId_holding_blockFrom_idx" ON "NursingSiteVisit"("providerId", "holding", "blockFrom");
CREATE INDEX "NursingSiteEvent_siteId_requestId_idx" ON "NursingSiteEvent"("siteId", "requestId");

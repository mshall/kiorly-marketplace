-- V6-G Laboratory adapter for provider sites: additive only (four new tables, no change to existing ones).
-- Rollback of the release: leave PROVIDER_SITES_ENABLED unset (the adapter has no routes and no jobs of its own); the tables stay unused.

-- CreateTable
CREATE TABLE "LabSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "codes" JSONB NOT NULL,
    "collectionType" TEXT NOT NULL,
    "slotStartsAt" TIMESTAMP(3) NOT NULL,
    "slotEndsAt" TIMESTAMP(3) NOT NULL,
    "addressHash" TEXT,
    "serviceRequestId" TEXT,
    "reviewedBy" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "subtotalMinor" INTEGER NOT NULL,
    "collectionFeeMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "LabSiteRequest" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "labId" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "source" JSONB NOT NULL,
    "original" JSONB NOT NULL,
    "labOrderId" TEXT,
    "referrerClinicId" TEXT,
    "lines" JSONB NOT NULL,
    "withheldCount" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabSiteRequest_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "LabSiteOrder" (
    "orderId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "serviceRequestId" TEXT,
    "rebookOf" TEXT,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "labStatus" TEXT,
    "specimen" JSONB NOT NULL,
    "hadRelease" BOOLEAN NOT NULL DEFAULT false,
    "seenEvents" JSONB NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "holdsRequest" BOOLEAN NOT NULL DEFAULT true,
    "claimedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabSiteOrder_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "LabSiteHomeArea" (
    "id" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "governorate" TEXT NOT NULL,
    "area" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabSiteHomeArea_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LabSiteQuote_siteId_actorKey_idx" ON "LabSiteQuote"("siteId", "actorKey");

-- CreateIndex
CREATE INDEX "LabSiteRequest_siteId_state_idx" ON "LabSiteRequest"("siteId", "state");

-- CreateIndex
CREATE INDEX "LabSiteRequest_ownerSub_idx" ON "LabSiteRequest"("ownerSub");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteRequest_siteId_requestKey_key" ON "LabSiteRequest"("siteId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteOrder_quoteId_key" ON "LabSiteOrder"("quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteOrder_bookingId_key" ON "LabSiteOrder"("bookingId");

-- CreateIndex
CREATE INDEX "LabSiteOrder_ownerSub_idx" ON "LabSiteOrder"("ownerSub");

-- CreateIndex
CREATE INDEX "LabSiteOrder_open_updatedAt_idx" ON "LabSiteOrder"("open", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteOrder_siteId_requestKey_key" ON "LabSiteOrder"("siteId", "requestKey");

-- CreateIndex
CREATE INDEX "LabSiteHomeArea_labId_active_idx" ON "LabSiteHomeArea"("labId", "active");


-- CreateIndex (hand-written: one order that still holds the request, per authorised service request; a cancelled, declined or expired order frees the request)
CREATE UNIQUE INDEX "LabSiteOrder_serviceRequestId_open_key" ON "LabSiteOrder"("serviceRequestId") WHERE "holdsRequest" = true AND "serviceRequestId" IS NOT NULL;

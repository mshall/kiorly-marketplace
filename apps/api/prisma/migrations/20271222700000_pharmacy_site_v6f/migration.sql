-- V6-F Pharmacy adapter for provider sites: additive only (two new tables, no change to existing ones).
-- Rollback of the release: leave PROVIDER_SITES_ENABLED unset (the adapter has no routes and no jobs of its own); the tables stay unused.
CREATE TABLE "PharmacySiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "pharmacyBranchId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "areaRef" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "lines" JSONB NOT NULL,
    "rxItems" JSONB,
    "subtotalMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "estimate" BOOLEAN NOT NULL DEFAULT false,
    "reorderOf" TEXT,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PharmacySiteQuote_pkey" PRIMARY KEY ("quoteId")
);

CREATE TABLE "PharmacySiteOrder" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT,
    "path" TEXT NOT NULL,
    "pharmacyBranchId" TEXT NOT NULL,
    "backendOrderId" TEXT,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "stage" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3),
    "lines" JSONB NOT NULL,
    "rxItemCount" INTEGER NOT NULL DEFAULT 0,
    "quotedTotalMinor" INTEGER NOT NULL,
    "receiptNo" TEXT,
    "receiptClaimHash" TEXT,
    "claimedAt" TIMESTAMP(3),
    "reorderOf" TEXT,
    "source" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "lastBackendVersion" INTEGER NOT NULL DEFAULT -1,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PharmacySiteOrder_pkey" PRIMARY KEY ("requestId")
);

CREATE INDEX "PharmacySiteQuote_siteId_actorKey_idx" ON "PharmacySiteQuote"("siteId", "actorKey");
CREATE INDEX "PharmacySiteQuote_validUntil_idx" ON "PharmacySiteQuote"("validUntil");
CREATE UNIQUE INDEX "PharmacySiteOrder_backendOrderId_key" ON "PharmacySiteOrder"("backendOrderId");
CREATE UNIQUE INDEX "PharmacySiteOrder_siteId_requestKey_key" ON "PharmacySiteOrder"("siteId", "requestKey");
CREATE INDEX "PharmacySiteOrder_siteId_ownerSub_idx" ON "PharmacySiteOrder"("siteId", "ownerSub");
CREATE INDEX "PharmacySiteOrder_open_updatedAt_idx" ON "PharmacySiteOrder"("open", "updatedAt");

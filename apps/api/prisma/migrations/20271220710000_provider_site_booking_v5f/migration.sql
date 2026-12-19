-- V5-F: provider site booking attribution, handoff and cross-channel slot claim. Additive: new tables only.
CREATE TABLE "ProviderSlotClaim" (
    "id" TEXT NOT NULL,
    "slotKey" TEXT,
    "channel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    CONSTRAINT "ProviderSlotClaim_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderSlotClaim_slotKey_key" ON "ProviderSlotClaim"("slotKey");

CREATE TABLE "ProviderBookingAttribution" (
    "bookingId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "branchId" TEXT,
    "hostAtBooking" TEXT,
    "campaign" JSONB NOT NULL DEFAULT '{}',
    "agreementVersion" TEXT NOT NULL,
    "directCommissionBps" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderBookingAttribution_pkey" PRIMARY KEY ("bookingId")
);
CREATE INDEX "ProviderBookingAttribution_siteId_createdAt_idx" ON "ProviderBookingAttribution"("siteId", "createdAt");

CREATE TABLE "ProviderSiteHandoff" (
    "refHash" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "returnPath" TEXT NOT NULL,
    "boundSubHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSiteHandoff_pkey" PRIMARY KEY ("refHash")
);
CREATE INDEX "ProviderSiteHandoff_siteId_expiresAt_idx" ON "ProviderSiteHandoff"("siteId", "expiresAt");

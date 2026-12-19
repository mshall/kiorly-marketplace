-- V6-E Clinic adapter for provider sites: additive only (two new tables, no change to existing ones).
-- Rollback of the release: leave PROVIDER_SITES_ENABLED unset (the adapter has no routes and no jobs of its own); the tables stay unused.
CREATE TABLE "ClinicSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL,
    "depositMinor" INTEGER NOT NULL,
    "depositRequired" BOOLEAN NOT NULL,
    "currency" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "followUpFree" BOOLEAN NOT NULL DEFAULT false,
    "followUpReason" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClinicSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

CREATE TABLE "ClinicSiteBooking" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT,
    "bookingId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "arrivalNoticedAt" TIMESTAMP(3),
    "transferOf" TEXT,
    "rebookOf" TEXT,
    "quotedDepositMinor" INTEGER NOT NULL DEFAULT 0,
    "quotedDepositRequired" BOOLEAN NOT NULL DEFAULT false,
    "claimedAt" TIMESTAMP(3),
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClinicSiteBooking_pkey" PRIMARY KEY ("requestId")
);

CREATE INDEX "ClinicSiteQuote_siteId_createdAt_idx" ON "ClinicSiteQuote"("siteId", "createdAt");
CREATE INDEX "ClinicSiteQuote_validUntil_idx" ON "ClinicSiteQuote"("validUntil");
CREATE UNIQUE INDEX "ClinicSiteBooking_bookingId_key" ON "ClinicSiteBooking"("bookingId");
CREATE UNIQUE INDEX "ClinicSiteBooking_siteId_requestKey_key" ON "ClinicSiteBooking"("siteId", "requestKey");
CREATE INDEX "ClinicSiteBooking_siteId_ownerSub_idx" ON "ClinicSiteBooking"("siteId", "ownerSub");
CREATE INDEX "ClinicSiteBooking_open_updatedAt_idx" ON "ClinicSiteBooking"("open", "updatedAt");

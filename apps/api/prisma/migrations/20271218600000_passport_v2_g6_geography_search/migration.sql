-- CreateTable
CREATE TABLE "Pv2G6GeoUnit" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "parentKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6GeoUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6GeoUnitVersion" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "names" JSONB NOT NULL,
    "postalCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "polygon" JSONB,
    "centroidLat" DOUBLE PRECISION,
    "centroidLng" DOUBLE PRECISION,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "changeReason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6GeoUnitVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6CoverageZone" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "facilityRef" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6CoverageZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6CoverageZoneVersion" (
    "id" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "def" JSONB NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "changeReason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6CoverageZoneVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6BookingPin" (
    "id" TEXT NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "facilityRef" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "zoneVersion" INTEGER NOT NULL,
    "unitKey" TEXT,
    "cellLat" DOUBLE PRECISION,
    "cellLng" DOUBLE PRECISION,
    "decision" JSONB NOT NULL,
    "pinnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgedAt" TIMESTAMP(3),

    CONSTRAINT "Pv2G6BookingPin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6SearchProjection" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "approvalState" TEXT NOT NULL,
    "projection" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "pending" JSONB,
    "pendingHash" TEXT,
    "pendingBy" TEXT,
    "submittedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "withdrawnReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pv2G6SearchProjection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pv2G6SearchEvent" (
    "seq" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "entityId" TEXT,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6SearchEvent_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "Pv2G6SearchEvalRun" (
    "id" TEXT NOT NULL,
    "fixtureVersion" TEXT NOT NULL,
    "indexVersion" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "report" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pv2G6SearchEvalRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Pv2G6GeoUnit_market_level_idx" ON "Pv2G6GeoUnit"("market", "level");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6GeoUnit_market_key_key" ON "Pv2G6GeoUnit"("market", "key");

-- CreateIndex
CREATE INDEX "Pv2G6GeoUnitVersion_unitId_validFrom_idx" ON "Pv2G6GeoUnitVersion"("unitId", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6GeoUnitVersion_unitId_version_key" ON "Pv2G6GeoUnitVersion"("unitId", "version");

-- CreateIndex
CREATE INDEX "Pv2G6CoverageZone_market_service_facilityRef_idx" ON "Pv2G6CoverageZone"("market", "service", "facilityRef");

-- CreateIndex
CREATE INDEX "Pv2G6CoverageZoneVersion_zoneId_validFrom_idx" ON "Pv2G6CoverageZoneVersion"("zoneId", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6CoverageZoneVersion_zoneId_version_key" ON "Pv2G6CoverageZoneVersion"("zoneId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6BookingPin_bookingRef_key" ON "Pv2G6BookingPin"("bookingRef");

-- CreateIndex
CREATE INDEX "Pv2G6BookingPin_zoneId_zoneVersion_idx" ON "Pv2G6BookingPin"("zoneId", "zoneVersion");

-- CreateIndex
CREATE INDEX "Pv2G6BookingPin_expiresAt_idx" ON "Pv2G6BookingPin"("expiresAt");

-- CreateIndex
CREATE INDEX "Pv2G6SearchProjection_market_approvalState_idx" ON "Pv2G6SearchProjection"("market", "approvalState");

-- CreateIndex
CREATE UNIQUE INDEX "Pv2G6SearchProjection_kind_entityId_key" ON "Pv2G6SearchProjection"("kind", "entityId");

-- AddForeignKey
ALTER TABLE "Pv2G6GeoUnitVersion" ADD CONSTRAINT "Pv2G6GeoUnitVersion_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Pv2G6GeoUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pv2G6CoverageZoneVersion" ADD CONSTRAINT "Pv2G6CoverageZoneVersion_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "Pv2G6CoverageZone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

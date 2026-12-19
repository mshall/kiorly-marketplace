-- V6-I Radiology provider-site adapter (additive, two new tables, nothing existing is changed). Rollback = leave PROVIDER_SITES_ENABLED and radiology.passport_portal_v1 OFF; the tables stay unused.
CREATE TABLE "RadiologySiteCentre" (
  "siteId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "branchId" TEXT,
  "facilityId" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "linkedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RadiologySiteCentre_pkey" PRIMARY KEY ("siteId")
);
CREATE INDEX "RadiologySiteCentre_organizationId_idx" ON "RadiologySiteCentre"("organizationId");

CREATE TABLE "RadiologySiteRecord" (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "status" TEXT,
  "data" JSONB NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RadiologySiteRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RadiologySiteRecord_kind_scope_key_key" ON "RadiologySiteRecord"("kind", "scope", "key");
CREATE INDEX "RadiologySiteRecord_kind_scope_status_idx" ON "RadiologySiteRecord"("kind", "scope", "status");

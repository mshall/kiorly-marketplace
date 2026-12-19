-- PROVIDER SITES V6-B: additive only. New tables, no change to existing ones. Migration prefix 20271221100000 (lane V6-B).
CREATE TABLE "ProviderSiteRevision" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'EDIT',
    "rollbackOfNumber" INTEGER,
    "baseNumber" INTEGER,
    "schemaVersion" INTEGER NOT NULL,
    "model" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "authorSub" TEXT NOT NULL,
    "reviewerSub" TEXT,
    "approvedHash" TEXT,
    "publisherSub" TEXT,
    "publishKey" TEXT,
    "note" TEXT,
    "openKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    CONSTRAINT "ProviderSiteRevision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderSiteRevision_openKey_key" ON "ProviderSiteRevision"("openKey");
CREATE UNIQUE INDEX "ProviderSiteRevision_siteId_number_key" ON "ProviderSiteRevision"("siteId", "number");
CREATE UNIQUE INDEX "ProviderSiteRevision_siteId_publishKey_key" ON "ProviderSiteRevision"("siteId", "publishKey");
CREATE INDEX "ProviderSiteRevision_siteId_state_idx" ON "ProviderSiteRevision"("siteId", "state");

CREATE TABLE "ProviderSiteLive" (
    "siteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "appliedPublicationVersion" INTEGER,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "ProviderSiteLive_pkey" PRIMARY KEY ("siteId")
);

CREATE TABLE "ProviderSiteEvent" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "revisionId" TEXT,
    "event" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSiteEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProviderSiteEvent_siteId_createdAt_idx" ON "ProviderSiteEvent"("siteId", "createdAt");

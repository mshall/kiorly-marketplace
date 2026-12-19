-- V6-C My Website workspace: additive only (three new tables, no change to existing ones).
CREATE TABLE "ProviderSiteRoleGrant" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSiteRoleGrant_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProviderSiteSetting" (
    "siteId" TEXT NOT NULL,
    "separationOfDuties" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSiteSetting_pkey" PRIMARY KEY ("siteId")
);

CREATE TABLE "ProviderSiteLaunchRun" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "events" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ProviderSiteLaunchRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProviderSiteRoleGrant_siteId_sub_key" ON "ProviderSiteRoleGrant"("siteId", "sub");
CREATE INDEX "ProviderSiteRoleGrant_sub_idx" ON "ProviderSiteRoleGrant"("sub");
CREATE INDEX "ProviderSiteLaunchRun_siteId_startedAt_idx" ON "ProviderSiteLaunchRun"("siteId", "startedAt");

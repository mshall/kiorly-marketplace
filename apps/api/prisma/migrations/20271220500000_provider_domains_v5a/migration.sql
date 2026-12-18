-- PROVIDER DOMAINS V5-A: additive only. New tables, no change to existing ones. Migration prefix 20271220500000 (lane V5-A).
CREATE TABLE "ProviderSite" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "branchId" TEXT,
    "slug" TEXT NOT NULL,
    "publication" TEXT NOT NULL DEFAULT 'UNPUBLISHED',
    "publicationVersion" INTEGER NOT NULL DEFAULT 1,
    "entState" TEXT NOT NULL DEFAULT 'ACTIVE',
    "entCustomDomain" TEXT NOT NULL DEFAULT 'NONE',
    "entMaxCustomHosts" INTEGER NOT NULL DEFAULT 0,
    "entGraceUntil" TIMESTAMP(3),
    "marketplace" TEXT NOT NULL DEFAULT 'NONE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProviderSite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderSite_slug_key" ON "ProviderSite"("slug");
CREATE INDEX "ProviderSite_organizationId_market_idx" ON "ProviderSite"("organizationId", "market");

CREATE TABLE "ProviderDomainBinding" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "hostKey" TEXT,
    "origin" TEXT NOT NULL,
    "hostKind" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "primaryKey" TEXT,
    "state" TEXT NOT NULL,
    "dnsTarget" TEXT,
    "challenge" JSONB,
    "proofVerifiedAt" TIMESTAMP(3),
    "lastCheckAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "tls" JSONB NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "detachedAt" TIMESTAMP(3),
    "graceUntil" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProviderDomainBinding_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderDomainBinding_hostKey_key" ON "ProviderDomainBinding"("hostKey");
CREATE UNIQUE INDEX "ProviderDomainBinding_primaryKey_key" ON "ProviderDomainBinding"("primaryKey");
CREATE INDEX "ProviderDomainBinding_siteId_state_idx" ON "ProviderDomainBinding"("siteId", "state");
CREATE INDEX "ProviderDomainBinding_host_idx" ON "ProviderDomainBinding"("host");
CREATE INDEX "ProviderDomainBinding_state_nextRetryAt_idx" ON "ProviderDomainBinding"("state", "nextRetryAt");

CREATE TABLE "ProviderDomainAudit" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "bindingId" TEXT,
    "host" TEXT,
    "event" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderDomainAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProviderDomainAudit_siteId_createdAt_idx" ON "ProviderDomainAudit"("siteId", "createdAt");
CREATE INDEX "ProviderDomainAudit_bindingId_createdAt_idx" ON "ProviderDomainAudit"("bindingId", "createdAt");

CREATE TABLE "ProviderSlugQuarantine" (
    "slug" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSlugQuarantine_pkey" PRIMARY KEY ("slug")
);
CREATE INDEX "ProviderSlugQuarantine_siteId_idx" ON "ProviderSlugQuarantine"("siteId");

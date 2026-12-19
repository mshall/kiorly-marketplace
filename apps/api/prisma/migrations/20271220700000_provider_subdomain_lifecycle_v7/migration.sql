-- PROVIDER SUBDOMAIN LIFECYCLE V7 (sections 07-12): additive only. Prefix 20271220700000 (lane M / V7).
ALTER TABLE "ProviderSlugQuarantine" ADD COLUMN "redirectUntil" TIMESTAMP(3);

CREATE TABLE "ProviderSlugReservation" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "slugKey" TEXT,
    "purposeKey" TEXT,
    "idempotencyKey" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "hardExpiresAt" TIMESTAMP(3) NOT NULL,
    "extensions" INTEGER NOT NULL DEFAULT 0,
    "reminderSentAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSlugReservation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderSlugReservation_slugKey_key" ON "ProviderSlugReservation"("slugKey");
CREATE UNIQUE INDEX "ProviderSlugReservation_purposeKey_key" ON "ProviderSlugReservation"("purposeKey");
CREATE UNIQUE INDEX "ProviderSlugReservation_siteId_idempotencyKey_key" ON "ProviderSlugReservation"("siteId", "idempotencyKey");
CREATE INDEX "ProviderSlugReservation_status_expiresAt_idx" ON "ProviderSlugReservation"("status", "expiresAt");
CREATE INDEX "ProviderSlugReservation_organizationId_createdAt_idx" ON "ProviderSlugReservation"("organizationId", "createdAt");

CREATE TABLE "ProviderSiteRedirect" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSiteRedirect_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProviderSiteRedirect_siteId_idx" ON "ProviderSiteRedirect"("siteId");

CREATE TABLE "ProviderSlugReview" (
    "slug" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSlugReview_pkey" PRIMARY KEY ("slug")
);
CREATE INDEX "ProviderSlugReview_status_createdAt_idx" ON "ProviderSlugReview"("status", "createdAt");

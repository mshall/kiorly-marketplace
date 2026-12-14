-- ENT-02 CMS publishing workflow (additive): documents, version history, SEO/static publish staging.
CREATE TABLE IF NOT EXISTS "CmsContentDocument" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "publishedVersion" INTEGER,
    "scheduledPublishAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CmsContentDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsContentDocument_type_slug_market_key" ON "CmsContentDocument"("type", "slug", "market");
CREATE INDEX IF NOT EXISTS "CmsContentDocument_status_updatedAt_idx" ON "CmsContentDocument"("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "CmsContentDocument_surface_type_idx" ON "CmsContentDocument"("surface", "type");

CREATE TABLE IF NOT EXISTS "CmsContentVersion" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "previewToken" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "validatedAt" TIMESTAMP(3),
    "previewedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "scheduledPublishAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "rolledBackFromVersion" INTEGER,
    CONSTRAINT "CmsContentVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsContentVersion_documentId_version_key" ON "CmsContentVersion"("documentId", "version");
CREATE INDEX IF NOT EXISTS "CmsContentVersion_documentId_status_idx" ON "CmsContentVersion"("documentId", "status");

CREATE TABLE IF NOT EXISTS "CmsPublishStaging" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentKey" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "publishedBy" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    CONSTRAINT "CmsPublishStaging_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsPublishStaging_contentKey_key" ON "CmsPublishStaging"("contentKey");
CREATE INDEX IF NOT EXISTS "CmsPublishStaging_surface_market_type_idx" ON "CmsPublishStaging"("surface", "market", "type");
CREATE INDEX IF NOT EXISTS "CmsPublishStaging_documentId_version_idx" ON "CmsPublishStaging"("documentId", "version");
CREATE INDEX IF NOT EXISTS "CmsPublishStaging_expiresAt_idx" ON "CmsPublishStaging"("expiresAt");

DO $$ BEGIN
  ALTER TABLE "CmsContentVersion" ADD CONSTRAINT "CmsContentVersion_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "CmsPublishStaging" ADD CONSTRAINT "CmsPublishStaging_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

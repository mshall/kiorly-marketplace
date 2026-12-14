CREATE TABLE IF NOT EXISTS "CmsPublishRun" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "leaseHolder" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CmsPublishRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsPublishRun_idempotencyKey_key" ON "CmsPublishRun"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "CmsPublishRun_status_updatedAt_idx" ON "CmsPublishRun"("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "CmsPublishRun_documentId_version_idx" ON "CmsPublishRun"("documentId", "version");

DO $$ BEGIN
  ALTER TABLE "CmsPublishRun" ADD CONSTRAINT "CmsPublishRun_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
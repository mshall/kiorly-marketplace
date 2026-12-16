-- W2-MP-CONTENT (programme KIORLY_I18N_FR_ES): additive translation table keyed by (entity, entityKey, field, language) plus nullable render-evidence columns.
-- No existing column changes, no data rewrite, no *Fr/*Es columns. Down: ./down.sql (not run by migrate deploy; exercised in test/content-translation-migration.int.spec.ts).
CREATE TABLE IF NOT EXISTS "ContentTranslation" (
    "id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'MACHINE_DRAFT',
    "lifecycle" TEXT NOT NULL DEFAULT 'DRAFT',
    "origin" TEXT NOT NULL DEFAULT 'EDITOR',
    "sourceRevision" TEXT NOT NULL,
    "sourceLanguage" TEXT NOT NULL DEFAULT 'en',
    "vendorStatus" TEXT,
    "authorSub" TEXT NOT NULL,
    "reviewerSub" TEXT,
    "approverSub" TEXT,
    "note" TEXT,
    "rolledBackFromVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    CONSTRAINT "ContentTranslation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ContentTranslation_language_chk" CHECK ("language" IN ('fr','es')),
    CONSTRAINT "ContentTranslation_lifecycle_chk" CHECK ("lifecycle" IN ('DRAFT','IN_REVIEW','APPROVED','PUBLISHED','SUPERSEDED','WITHDRAWN')),
    CONSTRAINT "ContentTranslation_review_chk" CHECK ("reviewStatus" IN ('MACHINE_DRAFT','NEEDS_NATIVE_REVIEW','HUMAN_REVIEWED','NATIVE_CRITICAL_APPROVED')),
    CONSTRAINT "ContentTranslation_origin_chk" CHECK ("origin" IN ('SEED','EDITOR','ROLLBACK')),
    CONSTRAINT "ContentTranslation_vendor_chk" CHECK ("vendorStatus" IS NULL OR "vendorStatus" IN ('VENDOR_APPROVAL_PENDING','VENDOR_APPROVED','VENDOR_REJECTED')),
    CONSTRAINT "ContentTranslation_version_chk" CHECK ("version" >= 1),
    -- maker-checker: whoever approves is never the author (seed rows have no approver)
    CONSTRAINT "ContentTranslation_approver_chk" CHECK ("approverSub" IS NULL OR "approverSub" <> "authorSub")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ContentTranslation_entity_entityKey_field_language_version_key" ON "ContentTranslation"("entity", "entityKey", "field", "language", "version");
CREATE INDEX IF NOT EXISTS "ContentTranslation_entity_entityKey_language_lifecycle_idx" ON "ContentTranslation"("entity", "entityKey", "language", "lifecycle");
CREATE INDEX IF NOT EXISTS "ContentTranslation_lifecycle_entity_idx" ON "ContentTranslation"("lifecycle", "entity");
-- at most ONE published version per field and language (Prisma cannot express a partial unique index)
CREATE UNIQUE INDEX IF NOT EXISTS "ContentTranslation_one_published_key" ON "ContentTranslation"("entity", "entityKey", "field", "language") WHERE "lifecycle" = 'PUBLISHED';

-- render evidence on every message (nullable: rows from before this migration keep NULL and are never rewritten)
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "renderInfo" JSONB;
ALTER TABLE "MessageLog" ADD COLUMN IF NOT EXISTS "requestedLocale" TEXT;
ALTER TABLE "MessageLog" ADD COLUMN IF NOT EXISTS "templateVersion" INTEGER;
ALTER TABLE "MessageLog" ADD COLUMN IF NOT EXISTS "translationVersion" INTEGER;
ALTER TABLE "MessageLog" ADD COLUMN IF NOT EXISTS "translationReview" TEXT;
ALTER TABLE "Communication" ADD COLUMN IF NOT EXISTS "renderInfo" JSONB;

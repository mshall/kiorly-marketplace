-- Safe rollback of 20271216183000_content_translations_fr_es. Run by hand, or by the migration test. Drops ONLY what that migration added.
-- The ar and en source columns are untouched, so older clients and sent-message bodies keep working; translations and render evidence are discarded.
DROP INDEX IF EXISTS "ContentTranslation_one_published_key";
DROP TABLE IF EXISTS "ContentTranslation";
ALTER TABLE "Communication" DROP COLUMN IF EXISTS "renderInfo";
ALTER TABLE "MessageLog" DROP COLUMN IF EXISTS "translationReview";
ALTER TABLE "MessageLog" DROP COLUMN IF EXISTS "translationVersion";
ALTER TABLE "MessageLog" DROP COLUMN IF EXISTS "templateVersion";
ALTER TABLE "MessageLog" DROP COLUMN IF EXISTS "requestedLocale";
ALTER TABLE "Message" DROP COLUMN IF EXISTS "renderInfo";
-- Afterwards remove the migration row so a later deploy re-applies it:
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20271216183000_content_translations_fr_es';

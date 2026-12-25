-- W473 (R074): one live payment per subject and billing period. One nullable column and one lookup index, no default, no backfill: every existing row stays valid (null = created without a period).
-- Additive and backward compatible: code that does not know the column neither reads nor writes it. Existing payments cannot be duplicates under this rule (none carries a period), so nothing is reported or deleted.
-- The guarantee is enforced by the Pay owner under an advisory lock per subject-period, not by a unique index: a late capture of an earlier failed payment must never fail on a constraint.
-- Rollback (safe until the owner code that writes it is deployed): DROP INDEX IF EXISTS "PaymentIntent_product_clinicId_productRef_subjectPeriod_idx"; ALTER TABLE "PaymentIntent" DROP COLUMN IF EXISTS "subjectPeriod";
ALTER TABLE "PaymentIntent" ADD COLUMN IF NOT EXISTS "subjectPeriod" TEXT;
CREATE INDEX IF NOT EXISTS "PaymentIntent_product_clinicId_productRef_subjectPeriod_idx" ON "PaymentIntent" ("product", "clinicId", "productRef", "subjectPeriod");

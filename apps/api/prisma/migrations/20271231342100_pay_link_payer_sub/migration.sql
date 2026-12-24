-- AH-C1 (W342): the Pay owner remembers the Passport subject a payment link was issued for. One nullable column, no default, no index, no backfill: every existing row stays valid (null = issued without a payer).
-- Additive and backward compatible: code that does not know the column neither reads nor writes it.
-- Rollback (safe until the owner code that writes it is deployed): ALTER TABLE "PayLinkIssue" DROP COLUMN "payerSub";
ALTER TABLE "PayLinkIssue" ADD COLUMN IF NOT EXISTS "payerSub" TEXT;

-- PASSPORT_SCALE_01 s15 (ps-06): provider-side plan issuing. Additive only.
ALTER TABLE "PassportPaymentPlan" ADD COLUMN "bookingId" TEXT;
ALTER TABLE "PassportPaymentPlan" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "PassportPaymentPlan_sellerOrgId_idempotencyKey_key" ON "PassportPaymentPlan"("sellerOrgId", "idempotencyKey");

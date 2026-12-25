-- AlterTable
ALTER TABLE "PaymentIntent" ADD COLUMN     "subjectPeriod" TEXT;

-- CreateIndex
CREATE INDEX "PaymentIntent_product_clinicId_productRef_subjectPeriod_idx" ON "PaymentIntent"("product", "clinicId", "productRef", "subjectPeriod");


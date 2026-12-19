-- V7-E private patient expense ledger: additive only, one new table. Migration prefix 20271221400000 (lane V7-E).
CREATE TABLE "PatientExpense" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "providerName" TEXT,
    "providerKey" TEXT,
    "note" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "occurredOn" TEXT NOT NULL,
    "paymentState" TEXT NOT NULL DEFAULT 'PAID',
    "dueOn" TEXT,
    "installmentGroupId" TEXT,
    "installmentSeq" INTEGER,
    "installmentCount" INTEGER,
    "relatedExpenseId" TEXT,
    "counterparty" TEXT,
    "receiptKey" TEXT,
    "receiptMime" TEXT,
    "receiptBytes" INTEGER,
    "receiptSha256" TEXT,
    "state" TEXT NOT NULL DEFAULT 'ACTIVE',
    "duplicateOfId" TEXT,
    "duplicateReason" TEXT,
    "dupReviewed" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'PATIENT_ENTERED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PatientExpense_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PatientExpense_ownerSub_state_occurredOn_idx" ON "PatientExpense"("ownerSub", "state", "occurredOn");
CREATE INDEX "PatientExpense_ownerSub_receiptSha256_idx" ON "PatientExpense"("ownerSub", "receiptSha256");
CREATE INDEX "PatientExpense_ownerSub_installmentGroupId_idx" ON "PatientExpense"("ownerSub", "installmentGroupId");

-- CreateTable
CREATE TABLE "PassportPaymentPlan" (
    "id" TEXT NOT NULL,
    "sellerOrgId" TEXT NOT NULL,
    "sellerName" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "payerSub" TEXT,
    "forName" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "totalMinor" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "serviceLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportPaymentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportPlanInstallment" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "paymentIntentIds" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "PassportPlanInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportCoverage" (
    "id" TEXT NOT NULL,
    "holderSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "membershipId" TEXT,
    "insurerName" TEXT NOT NULL,
    "planName" TEXT,
    "networkName" TEXT,
    "source" TEXT NOT NULL DEFAULT 'PATIENT_ENTERED',
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "benefits" JSONB NOT NULL DEFAULT '[]',
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "claimRefs" JSONB NOT NULL DEFAULT '[]',
    "cardMediaKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportCoverage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PassportPaymentPlan_patientSub_idx" ON "PassportPaymentPlan"("patientSub");

-- CreateIndex
CREATE INDEX "PassportPaymentPlan_payerSub_idx" ON "PassportPaymentPlan"("payerSub");

-- CreateIndex
CREATE INDEX "PassportPaymentPlan_sellerOrgId_idx" ON "PassportPaymentPlan"("sellerOrgId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportPlanInstallment_planId_seq_key" ON "PassportPlanInstallment"("planId", "seq");

-- CreateIndex
CREATE INDEX "PassportCoverage_holderSub_idx" ON "PassportCoverage"("holderSub");

-- CreateIndex
CREATE INDEX "PassportCoverage_dependantId_idx" ON "PassportCoverage"("dependantId");

-- AddForeignKey
ALTER TABLE "PassportPlanInstallment" ADD CONSTRAINT "PassportPlanInstallment_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PassportPaymentPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- PASSPORT V2 g5 (sections 13, 16, 17, 18): additive tables only
-- CreateTable
CREATE TABLE "PassportV2Referral" (
    "id" TEXT NOT NULL,
    "patientSub" TEXT NOT NULL,
    "issuerOrgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orderKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'CREATED',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "route" TEXT NOT NULL DEFAULT 'PARTICIPATING',
    "currentRecipientOrgId" TEXT,
    "priorRecipients" JSONB NOT NULL DEFAULT '[]',
    "selection" JSONB,
    "started" BOOLEAN NOT NULL DEFAULT false,
    "resultRevision" INTEGER NOT NULL DEFAULT 0,
    "deliveredRevision" INTEGER NOT NULL DEFAULT 0,
    "consentActive" BOOLEAN NOT NULL DEFAULT true,
    "withdrawnAt" TIMESTAMP(3),
    "closeReason" TEXT,
    "followUpDecision" TEXT,
    "appliedCallbacks" JSONB NOT NULL DEFAULT '[]',
    "billables" JSONB NOT NULL DEFAULT '[]',
    "parentRequestId" TEXT,
    "stateEnteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2Referral_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ReferralEvent" (
    "id" TEXT NOT NULL,
    "referralId" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "orgId" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ReferralEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ResourceProfile" (
    "resourceId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "skills" JSONB NOT NULL DEFAULT '[]',
    "areas" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2ResourceProfile_pkey" PRIMARY KEY ("resourceId")
);

-- CreateTable
CREATE TABLE "PassportV2HoldGroup" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "vertical" TEXT NOT NULL,
    "picks" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2HoldGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2Journey" (
    "id" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "proofHash" TEXT,
    "sessionHash" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "snapshot" JSONB NOT NULL,
    "rev" INTEGER NOT NULL DEFAULT 1,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "boundSub" TEXT,
    "boundAt" TIMESTAMP(3),
    "reservationId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2Journey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2ScopeExt" (
    "scopeId" TEXT NOT NULL,
    "shadowOverlay" BOOLEAN NOT NULL DEFAULT false,
    "branch" TEXT,
    "product" TEXT,
    "changedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2ScopeExt_pkey" PRIMARY KEY ("scopeId")
);

-- CreateTable
CREATE TABLE "PassportV2ShadowRun" (
    "id" TEXT NOT NULL,
    "seed" INTEGER NOT NULL,
    "providers" INTEGER NOT NULL,
    "load" INTEGER NOT NULL,
    "maxBookings" INTEGER NOT NULL,
    "steps" JSONB NOT NULL,
    "proof" JSONB NOT NULL,
    "zeroLive" BOOLEAN NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV2ShadowRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2Referral_orderKey_key" ON "PassportV2Referral"("orderKey");

-- CreateIndex
CREATE INDEX "PassportV2Referral_patientSub_state_idx" ON "PassportV2Referral"("patientSub", "state");

-- CreateIndex
CREATE INDEX "PassportV2Referral_issuerOrgId_state_idx" ON "PassportV2Referral"("issuerOrgId", "state");

-- CreateIndex
CREATE INDEX "PassportV2Referral_currentRecipientOrgId_state_idx" ON "PassportV2Referral"("currentRecipientOrgId", "state");

-- CreateIndex
CREATE INDEX "PassportV2ReferralEvent_referralId_createdAt_idx" ON "PassportV2ReferralEvent"("referralId", "createdAt");

-- CreateIndex
CREATE INDEX "PassportV2ResourceProfile_orgId_idx" ON "PassportV2ResourceProfile"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2HoldGroup_reservationId_key" ON "PassportV2HoldGroup"("reservationId");

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2Journey_secretHash_key" ON "PassportV2Journey"("secretHash");

-- CreateIndex
CREATE INDEX "PassportV2Journey_state_expiresAt_idx" ON "PassportV2Journey"("state", "expiresAt");

-- AddForeignKey
ALTER TABLE "PassportV2ReferralEvent" ADD CONSTRAINT "PassportV2ReferralEvent_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "PassportV2Referral"("id") ON DELETE CASCADE ON UPDATE CASCADE;

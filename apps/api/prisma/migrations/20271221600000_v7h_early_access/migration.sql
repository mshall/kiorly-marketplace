-- V7-H s12: separate per-purpose early-access choices (all false for every existing entry), a campaign purpose, and user-initiated referral invites. Additive only.
ALTER TABLE "PassportMarketWaitlist" ADD COLUMN "betaInterest" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PassportMarketWaitlist" ADD COLUMN "areaNotify" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PassportMarketWaitlist" ADD COLUMN "marketingOptIn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PassportMarketWaitlist" ADD COLUMN "prefsUpdatedAt" TIMESTAMP(3);
ALTER TABLE "PassportWaitlistCampaign" ADD COLUMN "purpose" TEXT;

CREATE TABLE "EarlyAccessInvite" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "inviterRef" TEXT NOT NULL,
    "channel" TEXT,
    "recipientCipher" TEXT,
    "recipientBlind" TEXT,
    "recipientMask" TEXT,
    "city" TEXT,
    "area" TEXT,
    "serviceInterest" TEXT,
    "tokenHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sink" TEXT NOT NULL DEFAULT 'TEST_SINK',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EarlyAccessInvite_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EarlyAccessInvite_inviterRef_createdAt_idx" ON "EarlyAccessInvite"("inviterRef", "createdAt");
CREATE INDEX "EarlyAccessInvite_recipientBlind_status_idx" ON "EarlyAccessInvite"("recipientBlind", "status");

-- AlterTable
ALTER TABLE "FraudCase" ADD COLUMN     "slaBreachedAt" TIMESTAMP(3),
ADD COLUMN     "suspensionEndedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LoyaltyReverseMarker" (
    "accountId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "shortfallPoints" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyReverseMarker_pkey" PRIMARY KEY ("accountId","bookingId")
);


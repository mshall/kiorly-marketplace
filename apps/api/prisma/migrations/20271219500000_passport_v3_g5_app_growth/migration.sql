-- PASSPORT V3 g5 section 11: app growth events. Additive; no existing table is touched.
CREATE TABLE "PassportV3AppGrowthEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "channel" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "synthetic" BOOLEAN NOT NULL,
    "staff" BOOLEAN NOT NULL,
    "props" JSONB NOT NULL DEFAULT '{}',
    "fingerprint" TEXT NOT NULL,
    "dedupeKey" TEXT,

    CONSTRAINT "PassportV3AppGrowthEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PassportV3AppGrowthEvent_type_dedupeKey_key" ON "PassportV3AppGrowthEvent"("type", "dedupeKey");
CREATE INDEX "PassportV3AppGrowthEvent_type_occurredAt_idx" ON "PassportV3AppGrowthEvent"("type", "occurredAt");
CREATE INDEX "PassportV3AppGrowthEvent_subjectRef_idx" ON "PassportV3AppGrowthEvent"("subjectRef");

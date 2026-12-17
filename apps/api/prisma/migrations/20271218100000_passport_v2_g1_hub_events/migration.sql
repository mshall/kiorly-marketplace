-- PASSPORT_NETWORK_02 V2 g1 s21: Messaging Hub events (additive: two new tables, no existing table touched)
-- CreateTable
CREATE TABLE "PassportV2HubEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "producer" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "recipientRef" TEXT NOT NULL,
    "entityRef" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "messageClass" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "locale" TEXT,
    "channel" TEXT,
    "reviewBy" TEXT,
    "reviewAction" TEXT,
    "reviewAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV2HubEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportV2HubDelivery" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costNotionalMinor" INTEGER NOT NULL DEFAULT 0,
    "costCentre" TEXT NOT NULL,
    "error" TEXT,

    CONSTRAINT "PassportV2HubDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PassportV2HubEvent_dedupeKey_key" ON "PassportV2HubEvent"("dedupeKey");
-- CreateIndex
CREATE INDEX "PassportV2HubEvent_status_nextAttemptAt_idx" ON "PassportV2HubEvent"("status", "nextAttemptAt");
-- CreateIndex
CREATE INDEX "PassportV2HubEvent_orgRef_type_recipientRef_entityRef_idx" ON "PassportV2HubEvent"("orgRef", "type", "recipientRef", "entityRef");
-- CreateIndex
CREATE INDEX "PassportV2HubEvent_recipientRef_messageClass_idx" ON "PassportV2HubEvent"("recipientRef", "messageClass");
-- CreateIndex
CREATE INDEX "PassportV2HubDelivery_eventId_idx" ON "PassportV2HubDelivery"("eventId");
-- CreateIndex
CREATE INDEX "PassportV2HubDelivery_at_idx" ON "PassportV2HubDelivery"("at");

-- AddForeignKey
ALTER TABLE "PassportV2HubDelivery" ADD CONSTRAINT "PassportV2HubDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "PassportV2HubEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

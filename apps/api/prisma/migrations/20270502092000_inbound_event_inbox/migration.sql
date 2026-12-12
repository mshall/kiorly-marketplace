-- G-P1-05: durable inbox state for signed inbound webhooks (shared @kiorly/engines inboxRunner): attempts, dead letters, controlled replay. Additive.
CREATE TABLE "InboundEventInbox" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "consumer" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "payloadEnc" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InboundEventInbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InboundEventInbox_consumer_eventId_key" ON "InboundEventInbox"("consumer", "eventId");
CREATE INDEX "InboundEventInbox_orgId_state_idx" ON "InboundEventInbox"("orgId", "state");

-- Depth J 03.3: measured component health, incidents and maintenance, approved support policy, guest support tickets, optional launch-interest preferences. Additive only.
ALTER TABLE "LaunchInterest" ADD COLUMN "region" TEXT, ADD COLUMN "prefService" TEXT, ADD COLUMN "preferredChannel" TEXT, ADD COLUMN "altContactKind" TEXT, ADD COLUMN "altContactEnc" TEXT, ADD COLUMN "prefsAt" TIMESTAMP(3);

CREATE TABLE "StatusProbe" (
    "id" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "latencyMs" INTEGER,
    "source" TEXT NOT NULL,
    "measuredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusProbe_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StatusProbe_component_measuredAt_idx" ON "StatusProbe"("component", "measuredAt");

CREATE TABLE "StatusEvent" (
    "id" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bodyAr" TEXT,
    "bodyEn" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StatusEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StatusEvent_component_startsAt_idx" ON "StatusEvent"("component", "startsAt");
CREATE INDEX "StatusEvent_published_startsAt_idx" ON "StatusEvent"("published", "startsAt");

CREATE TABLE "SupportPolicy" (
    "market" TEXT NOT NULL,
    "hoursAr" TEXT,
    "hoursEn" TEXT,
    "firstResponseHours" INTEGER,
    "complaintDays" INTEGER,
    "refundDays" INTEGER,
    "draftBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupportPolicy_pkey" PRIMARY KEY ("market")
);

CREATE TABLE "GuestSupportTicket" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "contactKind" TEXT NOT NULL,
    "contactEnc" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerRole" TEXT NOT NULL DEFAULT 'support_agent',
    "ownerSub" TEXT,
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "complaintStatus" TEXT NOT NULL DEFAULT 'NONE',
    "refundStatus" TEXT NOT NULL DEFAULT 'NONE',
    "duplicateOfId" TEXT,
    "firstResponseAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GuestSupportTicket_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GuestSupportTicket_ref_key" ON "GuestSupportTicket"("ref");
CREATE INDEX "GuestSupportTicket_contactHash_category_status_idx" ON "GuestSupportTicket"("contactHash", "category", "status");
CREATE INDEX "GuestSupportTicket_status_createdAt_idx" ON "GuestSupportTicket"("status", "createdAt");

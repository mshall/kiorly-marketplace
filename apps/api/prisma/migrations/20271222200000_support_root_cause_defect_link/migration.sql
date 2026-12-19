-- D-72 (founder directive, 19 Dec 2026): central versioned support root-cause taxonomy + linking recurring support issues to product defects.
-- Additive only: two nullable classification columns on ControlCenterSupportTicket, one product-defect table and one
-- ticket -> defect link table. No existing column/data is rewritten; unclassified tickets stay NULL and are never linked.

ALTER TABLE "ControlCenterSupportTicket"
    ADD COLUMN IF NOT EXISTS "rootCauseCode" TEXT,
    ADD COLUMN IF NOT EXISTS "rootCauseTaxonomyVersion" TEXT;

CREATE INDEX IF NOT EXISTS "CCSupportTicket_rootCause_group_idx"
    ON "ControlCenterSupportTicket"("rootCauseCode", "rootCauseTaxonomyVersion", "productScope", "market", "createdAt");

CREATE TABLE IF NOT EXISTS "ControlCenterProductDefect" (
    "id" TEXT NOT NULL,
    "rootCauseCode" TEXT NOT NULL,
    "taxonomyVersion" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "recurrenceCount" INTEGER NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowDays" INTEGER NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterProductDefect_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CCProductDefect_rootCause_group_key"
    ON "ControlCenterProductDefect"("rootCauseCode", "taxonomyVersion", "productScope", "market");
CREATE INDEX IF NOT EXISTS "ControlCenterProductDefect_productScope_market_status_idx"
    ON "ControlCenterProductDefect"("productScope", "market", "status");

CREATE TABLE IF NOT EXISTS "ControlCenterSupportDefectLink" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "rootCauseCode" TEXT NOT NULL,
    "taxonomyVersion" TEXT NOT NULL,
    "productScope" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "recurrenceCount" INTEGER NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "linkedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlCenterSupportDefectLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ControlCenterSupportDefectLink_ticketId_key"
    ON "ControlCenterSupportDefectLink"("ticketId");
CREATE INDEX IF NOT EXISTS "ControlCenterSupportDefectLink_defectId_idx"
    ON "ControlCenterSupportDefectLink"("defectId");
CREATE INDEX IF NOT EXISTS "CCSupportDefectLink_rootCause_group_idx"
    ON "ControlCenterSupportDefectLink"("rootCauseCode", "taxonomyVersion", "productScope", "market");

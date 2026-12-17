-- Additive: internal approval tickets for launch gates and the nullable link on gate evidence.
ALTER TABLE "FlagGateEvidence" ADD COLUMN IF NOT EXISTS "approvalTicketId" TEXT;

CREATE TABLE IF NOT EXISTS "ApprovalRecord" (
  "id" TEXT NOT NULL,
  "ticketNo" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "subjectKey" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
  "scopeId" TEXT NOT NULL DEFAULT '',
  "market" TEXT,
  "requestedBy" TEXT NOT NULL,
  "approverSub" TEXT NOT NULL,
  "approverName" TEXT NOT NULL,
  "approvedOn" TIMESTAMP(3) NOT NULL,
  "justificationCategory" TEXT NOT NULL,
  "justificationNote" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'APPROVED',
  "expiresAt" TIMESTAMP(3),
  "externalRef" TEXT,
  "revokedAt" TIMESTAMP(3),
  "revokedBy" TEXT,
  "revokeReason" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovalRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalRecord_ticketNo_key" ON "ApprovalRecord"("ticketNo");
CREATE INDEX IF NOT EXISTS "ApprovalRecord_subjectKey_status_idx" ON "ApprovalRecord"("subjectKey", "status");
CREATE INDEX IF NOT EXISTS "ApprovalRecord_approvedOn_idx" ON "ApprovalRecord"("approvedOn");

CREATE TABLE IF NOT EXISTS "ApprovalAudit" (
  "id" TEXT NOT NULL,
  "ticketId" TEXT NOT NULL,
  "ticketNo" TEXT NOT NULL,
  "event" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovalAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ApprovalAudit_ticketId_idx" ON "ApprovalAudit"("ticketId");

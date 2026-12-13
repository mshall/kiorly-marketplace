-- Kiorly for Business Customer Success Center: CS ownership + CS-recorded commercial dates, and persisted tasks / escalations (additive).
CREATE TABLE IF NOT EXISTS "CustomerSuccessAccount" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "ownerSub" TEXT,
    "ownerAssignedBy" TEXT,
    "ownerAssignedAt" TIMESTAMP(3),
    "renewalDueAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerSuccessAccount_pkey" PRIMARY KEY ("orgRef")
);

CREATE INDEX IF NOT EXISTS "CustomerSuccessAccount_ownerSub_idx" ON "CustomerSuccessAccount"("ownerSub");
CREATE INDEX IF NOT EXISTS "CustomerSuccessAccount_market_idx" ON "CustomerSuccessAccount"("market");

CREATE TABLE IF NOT EXISTS "CustomerSuccessTask" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'TASK',
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "escalationReason" TEXT,
    "supportTicketId" TEXT,
    "assigneeSub" TEXT,
    "dueAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "CustomerSuccessTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CustomerSuccessTask_orgRef_status_idx" ON "CustomerSuccessTask"("orgRef", "status");
CREATE INDEX IF NOT EXISTS "CustomerSuccessTask_status_dueAt_idx" ON "CustomerSuccessTask"("status", "dueAt");
CREATE INDEX IF NOT EXISTS "CustomerSuccessTask_assigneeSub_status_idx" ON "CustomerSuccessTask"("assigneeSub", "status");
CREATE INDEX IF NOT EXISTS "CustomerSuccessTask_market_kind_status_idx" ON "CustomerSuccessTask"("market", "kind", "status");

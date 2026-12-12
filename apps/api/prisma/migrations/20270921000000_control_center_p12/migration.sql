-- Control Center P1/P2: support tickets + JIT elevation (additive).
CREATE TABLE IF NOT EXISTS "ControlCenterSupportTicket" (
    "id" TEXT NOT NULL,
    "ref" TEXT,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "assigneeSub" TEXT,
    "createdBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "ControlCenterSupportTicket_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterSupportTicket_status_updatedAt_idx" ON "ControlCenterSupportTicket"("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "ControlCenterSupportTicket_market_status_idx" ON "ControlCenterSupportTicket"("market", "status");

CREATE TABLE IF NOT EXISTS "ControlCenterJitGrant" (
    "id" TEXT NOT NULL,
    "granteeSub" TEXT NOT NULL,
    "grantedRoles" TEXT[],
    "reason" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ControlCenterJitGrant_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterJitGrant_granteeSub_expiresAt_idx" ON "ControlCenterJitGrant"("granteeSub", "expiresAt");

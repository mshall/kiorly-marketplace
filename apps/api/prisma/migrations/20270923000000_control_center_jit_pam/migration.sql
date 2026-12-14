-- Control Center JIT → governed PAM (additive only). Existing rows were single-step grants and keep status ACTIVE.
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "requestedRoles" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "requestedBy" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "rejectedBy" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "rejectedAt" TIMESTAMP(3);
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "decisionNote" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "activatedAt" TIMESTAMP(3);
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "ttlMinutes" INTEGER;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "scopeProduct" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "scopeMarket" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "scopeVertical" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "scopeOrgId" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "staffMemberId" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "ticketRef" TEXT;
ALTER TABLE "ControlCenterJitGrant" ADD COLUMN IF NOT EXISTS "revokeReason" TEXT;

CREATE INDEX IF NOT EXISTS "ControlCenterJitGrant_status_createdAt_idx" ON "ControlCenterJitGrant"("status", "createdAt");

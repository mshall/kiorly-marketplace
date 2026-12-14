-- FINAL-013: durable Control Center structured seat assignments applied under trusted MAPR approvals.
-- Separate from Passport IdP persistence tables (idp_*). Additive only.

CREATE TABLE IF NOT EXISTS "ControlCenterSeatAssignmentApplyRun" (
  "id" TEXT NOT NULL,
  "approvalId" TEXT NOT NULL,
  "mappingsDigest" TEXT NOT NULL,
  "policyVersion" TEXT NOT NULL,
  "actorSub" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'APPLIED',
  "results" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ControlCenterSeatAssignmentApplyRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ControlCenterSeatAssignmentApplyRun_approvalId_key"
  ON "ControlCenterSeatAssignmentApplyRun"("approvalId");
CREATE INDEX IF NOT EXISTS "ControlCenterSeatAssignmentApplyRun_createdAt_idx"
  ON "ControlCenterSeatAssignmentApplyRun"("createdAt");

CREATE TABLE IF NOT EXISTS "ControlCenterSeatAssignment" (
  "id" TEXT NOT NULL,
  "passportSub" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "productScope" TEXT NOT NULL,
  "countries" TEXT[] NOT NULL,
  "verticals" TEXT[] NOT NULL,
  "organizations" TEXT[] NOT NULL,
  "tenants" TEXT[] NOT NULL,
  "resources" TEXT[] NOT NULL,
  "permissions" TEXT[] NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "effectiveFrom" TIMESTAMP(3),
  "effectiveUntil" TIMESTAMP(3),
  "env" TEXT NOT NULL,
  "policyVersion" TEXT NOT NULL,
  "approvalId" TEXT NOT NULL,
  "mappingsDigest" TEXT NOT NULL,
  "applyRunId" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'mapr_apply',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ControlCenterSeatAssignment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ControlCenterSeatAssignment_passportSub_status_idx"
  ON "ControlCenterSeatAssignment"("passportSub", "status");
CREATE INDEX IF NOT EXISTS "ControlCenterSeatAssignment_approvalId_idx"
  ON "ControlCenterSeatAssignment"("approvalId");
CREATE INDEX IF NOT EXISTS "ControlCenterSeatAssignment_applyRunId_idx"
  ON "ControlCenterSeatAssignment"("applyRunId");

ALTER TABLE "ControlCenterSeatAssignment"
  ADD CONSTRAINT "ControlCenterSeatAssignment_applyRunId_fkey"
  FOREIGN KEY ("applyRunId") REFERENCES "ControlCenterSeatAssignmentApplyRun"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

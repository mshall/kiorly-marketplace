-- CLOSE-001: Passport-sourced provenance and durable execution state on MAPR seat projection runs.
-- Additive only: nullable columns plus updatedAt with a default. No data is rewritten or removed.

ALTER TABLE "ControlCenterSeatAssignmentApplyRun"
  ADD COLUMN IF NOT EXISTS "structuredDigest" TEXT,
  ADD COLUMN IF NOT EXISTS "requestKey" TEXT,
  ADD COLUMN IF NOT EXISTS "deploymentEnv" TEXT,
  ADD COLUMN IF NOT EXISTS "identityRealm" TEXT,
  ADD COLUMN IF NOT EXISTS "provenance" JSONB,
  ADD COLUMN IF NOT EXISTS "revocationStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS "ControlCenterSeatAssignmentApplyRun_revocationStatus_idx"
  ON "ControlCenterSeatAssignmentApplyRun"("revocationStatus");

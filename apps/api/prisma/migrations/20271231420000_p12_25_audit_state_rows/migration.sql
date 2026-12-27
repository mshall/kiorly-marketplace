-- P12-25 (AuditLog C0, first slice): Marketplace-owned state rows replace three reads of the audit table that fail open when it is empty or remote.
-- Additive only: two nullable columns and one new table. No audit row is deleted or changed, no retention changes.
-- The backfill below runs against the single (monolith) database where "AuditLog" exists. The split Marketplace database has no "AuditLog"
-- (it lives in the platform database): there the same backfill is a counted cutover step, not part of this migration.

-- AlterTable
ALTER TABLE "FraudCase" ADD COLUMN     "slaBreachedAt" TIMESTAMP(3),
ADD COLUMN     "suspensionEndedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LoyaltyReverseMarker" (
    "accountId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "shortfallPoints" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyReverseMarker_pkey" PRIMARY KEY ("accountId","bookingId")
);

-- DEPLOY WINDOW (cutover step): while old pods still run, they write audit events without markers. After the old pods have drained, RE-RUN this backfill
-- (everything below the marker line is idempotent and safe to repeat) and compare counts per action before relying on the markers.
-- Backfill from the existing audit events. Idempotent, the earliest event per key wins.
UPDATE "FraudCase" c SET "suspensionEndedAt" = a.at
  FROM (SELECT "resourceId", min("createdAt") AS at FROM "AuditLog" WHERE "action" = 'growth.fraud.suspension_ended' GROUP BY "resourceId") a
  WHERE a."resourceId" = c."id" AND c."suspensionEndedAt" IS NULL;

UPDATE "FraudCase" c SET "slaBreachedAt" = a.at
  FROM (SELECT "resourceId", min("createdAt") AS at FROM "AuditLog" WHERE "action" = 'growth.fraud.sla_breached' GROUP BY "resourceId") a
  WHERE a."resourceId" = c."id" AND c."slaBreachedAt" IS NULL;

INSERT INTO "LoyaltyReverseMarker" ("accountId", "bookingId", "shortfallPoints", "createdAt")
  SELECT "resourceId", "metadata"->>'bookingRef', max(CASE WHEN "metadata"->>'shortfallPoints' ~ '^[0-9]{1,9}$' THEN ("metadata"->>'shortfallPoints')::int ELSE 0 END), min("createdAt")
  FROM "AuditLog"
  WHERE "action" = 'growth.loyalty.reverse_shortfall' AND "resource" = 'LoyaltyAccount' AND "resourceId" IS NOT NULL AND "metadata"->>'bookingRef' IS NOT NULL
  GROUP BY "resourceId", "metadata"->>'bookingRef'
  ON CONFLICT DO NOTHING;

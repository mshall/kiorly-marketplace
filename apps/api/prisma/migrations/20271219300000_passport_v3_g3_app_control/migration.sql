-- PASSPORT V3 g3 (s07, s08): additive only. New tables, no change to existing ones.
CREATE TABLE "PassportV3ConfigVersion" (
    "id" TEXT NOT NULL,
    "env" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "body" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PUBLISH',
    "rollbackOf" INTEGER,
    "makerSub" TEXT NOT NULL,
    "approverSub" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedNote" TEXT,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PassportV3ConfigVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PassportV3ConfigVersion_env_version_key" ON "PassportV3ConfigVersion"("env", "version");
CREATE INDEX "PassportV3ConfigVersion_env_status_effectiveAt_idx" ON "PassportV3ConfigVersion"("env", "status", "effectiveAt");

CREATE TABLE "PassportV3Audit" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PassportV3Audit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PassportV3Audit_domain_subjectKind_subjectId_createdAt_idx" ON "PassportV3Audit"("domain", "subjectKind", "subjectId", "createdAt");

CREATE TABLE "PassportV3Participation" (
    "id" TEXT NOT NULL,
    "accountKey" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'NOT_ASKED',
    "termsVersion" TEXT,
    "agreementVersion" TEXT,
    "optedInAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "invited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PassportV3Participation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PassportV3Participation_accountKey_region_service_key" ON "PassportV3Participation"("accountKey", "region", "service");
CREATE INDEX "PassportV3Participation_region_service_state_idx" ON "PassportV3Participation"("region", "service", "state");

CREATE TABLE "PassportV3ReservationSource" (
    "id" TEXT NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "agreementVersion" TEXT,
    "configVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PassportV3ReservationSource_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PassportV3ReservationSource_bookingRef_key" ON "PassportV3ReservationSource"("bookingRef");

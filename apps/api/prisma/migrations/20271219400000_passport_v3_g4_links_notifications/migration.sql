-- PASSPORT V3 g4 (section 09): opaque link intents, notification dedupe, push bindings. Additive tables only.
CREATE TABLE "PassportV3LinkIntent" (
    "id" TEXT NOT NULL,
    "refHash" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "subjectSub" TEXT,
    "objectRef" TEXT NOT NULL,
    "issuerOrgId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'ISSUED',
    "minBuild" INTEGER NOT NULL DEFAULT 1,
    "redeemedBySub" TEXT,
    "redeemedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokeReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassportV3LinkIntent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PassportV3LinkIntent_refHash_key" ON "PassportV3LinkIntent"("refHash");
CREATE INDEX "PassportV3LinkIntent_subjectSub_state_idx" ON "PassportV3LinkIntent"("subjectSub", "state");
CREATE INDEX "PassportV3LinkIntent_issuerOrgId_kind_objectRef_idx" ON "PassportV3LinkIntent"("issuerOrgId", "kind", "objectRef");
CREATE INDEX "PassportV3LinkIntent_expiresAt_idx" ON "PassportV3LinkIntent"("expiresAt");

CREATE TABLE "PassportV3NotifyDedupe" (
    "key" TEXT NOT NULL,
    "intentId" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "sendAfter" TIMESTAMP(3),
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportV3NotifyDedupe_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "PassportV3NotifyDedupe_createdAt_idx" ON "PassportV3NotifyDedupe"("createdAt");

CREATE TABLE "PassportV3PushBinding" (
    "id" TEXT NOT NULL,
    "deviceTokenId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "partition" TEXT NOT NULL,
    "boundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMP(3),
    "clearReason" TEXT,

    CONSTRAINT "PassportV3PushBinding_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PassportV3PushBinding_deviceTokenId_partition_key" ON "PassportV3PushBinding"("deviceTokenId", "partition");
CREATE INDEX "PassportV3PushBinding_sub_partition_clearedAt_idx" ON "PassportV3PushBinding"("sub", "partition", "clearedAt");

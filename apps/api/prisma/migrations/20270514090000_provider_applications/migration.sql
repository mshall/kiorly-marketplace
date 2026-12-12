-- OB-09 (onboarding backlog, 4 Dec 2026): durable provider applications on the @kiorly/engines onboarding workflow. Additive.
CREATE TABLE IF NOT EXISTS "ProviderApplication" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "orgRef" TEXT NOT NULL,
  "countryCode" TEXT NOT NULL,
  "verticalsKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "verificationMode" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "record" JSONB NOT NULL,
  "partnerConnectionId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "ProviderApplication_status_updatedAt_idx" ON "ProviderApplication" ("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "ProviderApplication_orgRef_idx" ON "ProviderApplication" ("orgRef");
CREATE INDEX IF NOT EXISTS "ProviderApplication_partnerConnectionId_idx" ON "ProviderApplication" ("partnerConnectionId");
-- one OPEN application per organisation, market and vertical set: a second concurrent create loses on this index (no duplicates)
CREATE UNIQUE INDEX IF NOT EXISTS "ProviderApplication_open_unique" ON "ProviderApplication" ("orgRef", "countryCode", "verticalsKey")
  WHERE "status" NOT IN ('ACTIVATED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'SUSPENDED');
ALTER TABLE "ProviderApplication" DROP CONSTRAINT IF EXISTS "ProviderApplication_revision_chk";
ALTER TABLE "ProviderApplication" ADD CONSTRAINT "ProviderApplication_revision_chk" CHECK ("revision" >= 0);

CREATE TABLE IF NOT EXISTS "ProviderApplicationRequest" (
  "idempotencyKey" TEXT NOT NULL PRIMARY KEY,
  "bodyHash" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

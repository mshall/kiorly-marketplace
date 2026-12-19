-- V7-D (section 06) Family Health Hub: additive authority table only.
CREATE TABLE "FamilyAuthority" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dependantId" TEXT,
    "grantId" TEXT,
    "ownerSub" TEXT NOT NULL,
    "holderSub" TEXT,
    "holderPhoneMasked" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "evidenceRef" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyAuthority_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FamilyAuthority_holderSub_status_idx" ON "FamilyAuthority"("holderSub", "status");
CREATE INDEX "FamilyAuthority_dependantId_status_idx" ON "FamilyAuthority"("dependantId", "status");
CREATE INDEX "FamilyAuthority_grantId_idx" ON "FamilyAuthority"("grantId");
CREATE INDEX "FamilyAuthority_ownerSub_status_idx" ON "FamilyAuthority"("ownerSub", "status");

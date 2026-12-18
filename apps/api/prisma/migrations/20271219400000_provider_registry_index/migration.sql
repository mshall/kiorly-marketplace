-- R11-08: operational Provider Registry projection for assignment-preserving page reads.
CREATE TABLE "ControlCenterProviderRegistryIndex" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "productScope" TEXT NOT NULL DEFAULT 'business',
    "product" TEXT,
    "name" TEXT,
    "nameAr" TEXT,
    "canonicalOrgId" TEXT,
    "ownerSub" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlCenterProviderRegistryIndex_pkey" PRIMARY KEY ("orgRef")
);

CREATE INDEX "ControlCenterProviderRegistryIndex_market_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("market", "orgRef");
CREATE INDEX "ControlCenterProviderRegistryIndex_product_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("product", "orgRef");
CREATE INDEX "ControlCenterProviderRegistryIndex_ownerSub_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("ownerSub", "orgRef");
CREATE INDEX "ControlCenterProviderRegistryIndex_canonicalOrgId_idx" ON "ControlCenterProviderRegistryIndex"("canonicalOrgId");

CREATE TABLE "ControlCenterProviderRegistryIndexState" (
    "id" TEXT NOT NULL,
    "refreshedAt" TIMESTAMP(3) NOT NULL,
    "sourceWatermark" TIMESTAMP(3) NOT NULL,
    "sourceFingerprint" TEXT NOT NULL DEFAULT '',
    "rowCount" INTEGER NOT NULL,

    CONSTRAINT "ControlCenterProviderRegistryIndexState_pkey" PRIMARY KEY ("id")
);

-- R10-09 CMS Digital Asset Management (additive): public marketing assets + version history.
-- Bodies live in ObjectStore (control-center/cms-dam/); no clinical/PHI. Safe-delete is application-enforced.

CREATE TABLE "CmsDamAsset" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "folder" TEXT NOT NULL DEFAULT '/',
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "ownerSub" TEXT NOT NULL,
    "altTextEn" TEXT,
    "altTextAr" TEXT,
    "title" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "CmsDamAsset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CmsDamAssetVersion" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CmsDamAssetVersion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CmsDamAsset_product_market_status_updatedAt_idx" ON "CmsDamAsset"("product", "market", "status", "updatedAt");
CREATE INDEX "CmsDamAsset_folder_product_idx" ON "CmsDamAsset"("folder", "product");
CREATE INDEX "CmsDamAsset_ownerSub_idx" ON "CmsDamAsset"("ownerSub");
CREATE INDEX "CmsDamAsset_sha256_idx" ON "CmsDamAsset"("sha256");

CREATE UNIQUE INDEX "CmsDamAssetVersion_assetId_version_key" ON "CmsDamAssetVersion"("assetId", "version");
CREATE INDEX "CmsDamAssetVersion_assetId_createdAt_idx" ON "CmsDamAssetVersion"("assetId", "createdAt");

ALTER TABLE "CmsDamAssetVersion" ADD CONSTRAINT "CmsDamAssetVersion_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "CmsDamAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

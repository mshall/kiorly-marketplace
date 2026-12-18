-- R11-08: persist registry classification so status filters page in the database.
ALTER TABLE "ControlCenterProviderRegistryIndex"
  ADD COLUMN "health" TEXT,
  ADD COLUMN "acquisition" TEXT,
  ADD COLUMN "onboarding" TEXT,
  ADD COLUMN "commercialReadiness" TEXT,
  ADD COLUMN "subscriptionStatus" TEXT,
  ADD COLUMN "activityStatus" TEXT,
  ADD COLUMN "marketplace" TEXT,
  ADD COLUMN "compliance" TEXT;

CREATE INDEX "ControlCenterProviderRegistryIndex_subscriptionStatus_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("subscriptionStatus", "orgRef");
CREATE INDEX "ControlCenterProviderRegistryIndex_activityStatus_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("activityStatus", "orgRef");
CREATE INDEX "ControlCenterProviderRegistryIndex_health_orgRef_idx" ON "ControlCenterProviderRegistryIndex"("health", "orgRef");

ALTER TABLE "ControlCenterProviderRegistryIndexState"
  ADD COLUMN "classificationFingerprint" TEXT NOT NULL DEFAULT '';

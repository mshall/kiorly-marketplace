-- OB-36 provider success after activation (kiorly.provider_success). Additive only.
CREATE TABLE "ProviderSuccessSignal" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "detail" JSONB,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "nudges" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ProviderSuccessSignal_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderSuccessSignal_orgRef_signal_sourceRef_firstSeenAt_key" ON "ProviderSuccessSignal"("orgRef", "signal", "sourceRef", "firstSeenAt");
CREATE INDEX "ProviderSuccessSignal_resolvedAt_signal_idx" ON "ProviderSuccessSignal"("resolvedAt", "signal");
CREATE INDEX "ProviderSuccessSignal_orgRef_resolvedAt_idx" ON "ProviderSuccessSignal"("orgRef", "resolvedAt");
-- one OPEN signal per organisation, signal and source (concurrent evaluations never duplicate it)
CREATE UNIQUE INDEX "ProviderSuccessSignal_open_key" ON "ProviderSuccessSignal"("orgRef", "signal", "sourceRef") WHERE "resolvedAt" IS NULL;

CREATE TABLE "ProviderSuccessNudge" (
    "id" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "communicationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderSuccessNudge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProviderSuccessNudge_orgRef_createdAt_idx" ON "ProviderSuccessNudge"("orgRef", "createdAt");
CREATE INDEX "ProviderSuccessNudge_signalId_idx" ON "ProviderSuccessNudge"("signalId");

CREATE TABLE "ProviderSuccessPreference" (
    "orgRef" TEXT NOT NULL,
    "consent" BOOLEAN NOT NULL DEFAULT false,
    "consentSource" TEXT,
    "consentAt" TIMESTAMP(3),
    "optedOutAt" TIMESTAMP(3),
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProviderSuccessPreference_pkey" PRIMARY KEY ("orgRef")
);

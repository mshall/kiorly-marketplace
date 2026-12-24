-- Additive: replay ledger of the provider service's public partner intake (W158, V20.2 Finding B).
-- The marketplace table "PartnerIntakeNonce" is untouched and stays owned by the marketplace guards.
CREATE TABLE "ProviderIntakeNonce" (
    "id" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderIntakeNonce_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProviderIntakeNonce_seenAt_idx" ON "ProviderIntakeNonce"("seenAt");

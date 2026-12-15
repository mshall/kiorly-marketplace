-- V5-03 prospect sandbox tenant (additive, synthetic data only).
CREATE TABLE "PublicSandboxTenant" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tenant" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PublicSandboxTenant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PublicSandboxTenant_tokenHash_key" ON "PublicSandboxTenant"("tokenHash");
CREATE INDEX "PublicSandboxTenant_expiresAt_idx" ON "PublicSandboxTenant"("expiresAt");

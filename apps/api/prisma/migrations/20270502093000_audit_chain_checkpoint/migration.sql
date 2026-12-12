-- G-P1-04 / E48: tamper-evident checkpoints over AuditLog (shared @kiorly/engines auditChain). Additive; AuditLog itself is unchanged.
CREATE TABLE "AuditChainCheckpoint" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "upToAt" TIMESTAMP(3) NOT NULL,
  "upToId" TEXT NOT NULL,
  "rowCount" INTEGER NOT NULL,
  "chainHash" TEXT NOT NULL,
  "prevChainHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditChainCheckpoint_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AuditChainCheckpoint_orgId_seq_key" ON "AuditChainCheckpoint"("orgId", "seq");

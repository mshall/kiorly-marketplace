-- OPS-03 Renewal & Retention: CS-owned lifecycle notes (reasons, retention offers, follow-ups).
-- Additive only. Does not touch product billing SoT or S3 uploads.
CREATE TABLE IF NOT EXISTS "CustomerSuccessLifecycleNote" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reasonCode" TEXT,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "offerExpiresAt" TIMESTAMP(3),
    "followUpTaskId" TEXT,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "CustomerSuccessLifecycleNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CustomerSuccessLifecycleNote_orgRef_kind_status_idx"
  ON "CustomerSuccessLifecycleNote"("orgRef", "kind", "status");
CREATE INDEX IF NOT EXISTS "CustomerSuccessLifecycleNote_market_kind_status_idx"
  ON "CustomerSuccessLifecycleNote"("market", "kind", "status");
CREATE INDEX IF NOT EXISTS "CustomerSuccessLifecycleNote_status_offerExpiresAt_idx"
  ON "CustomerSuccessLifecycleNote"("status", "offerExpiresAt");

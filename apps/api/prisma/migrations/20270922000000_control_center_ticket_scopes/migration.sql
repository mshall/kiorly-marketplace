-- Control Center support tickets: product / org / tenant scope columns (additive).
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN IF NOT EXISTS "productScope" TEXT NOT NULL DEFAULT 'marketplace';
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE INDEX IF NOT EXISTS "ControlCenterSupportTicket_productScope_market_status_idx"
  ON "ControlCenterSupportTicket"("productScope", "market", "status");

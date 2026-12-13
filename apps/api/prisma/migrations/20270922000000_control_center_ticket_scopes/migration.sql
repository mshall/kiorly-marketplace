-- Control Center support tickets: product / org / tenant scope columns (additive).
-- Rows created before scoping get 'global' (break-glass only) so no pre-existing ticket lands in a product scope it was never filed in.
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN IF NOT EXISTS "productScope" TEXT NOT NULL DEFAULT 'global';
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
ALTER TABLE "ControlCenterSupportTicket" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE INDEX IF NOT EXISTS "ControlCenterSupportTicket_productScope_market_status_idx"
  ON "ControlCenterSupportTicket"("productScope", "market", "status");

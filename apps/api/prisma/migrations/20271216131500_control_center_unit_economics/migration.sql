-- Strategic slice 2: Control Center unit economics manual cost lines (additive; flag CONTROL_CENTER_UNIT_ECONOMICS_ENABLED default OFF).
CREATE TABLE IF NOT EXISTS "ControlCenterCostLine" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountMinor" BIGINT,
    "currency" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "sourceClass" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "product" TEXT,
    "environment" TEXT,
    "vendor" TEXT,
    "sourceRef" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PENDING_CHECK',
    "makerSub" TEXT NOT NULL,
    "checkerSub" TEXT,
    "decisionNote" TEXT,
    "contentHash" TEXT,
    "supersedesId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    CONSTRAINT "ControlCenterCostLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ControlCenterCostLine_period_chk" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "ControlCenterCostLine_status_chk" CHECK ("status" IN ('PENDING_CHECK','APPROVED','REJECTED')),
    CONSTRAINT "ControlCenterCostLine_source_chk" CHECK ("sourceClass" IN ('ACTUAL_INVOICED','ACTUAL_ACCRUED','ALLOCATED','ESTIMATED','FORECAST','UNAVAILABLE')),
    CONSTRAINT "ControlCenterCostLine_amount_chk" CHECK (("sourceClass" = 'UNAVAILABLE' AND "amountMinor" IS NULL) OR ("sourceClass" <> 'UNAVAILABLE' AND "amountMinor" IS NOT NULL AND "amountMinor" >= 0)),
    CONSTRAINT "ControlCenterCostLine_checker_chk" CHECK ("status" = 'PENDING_CHECK' OR ("checkerSub" IS NOT NULL AND "checkerSub" <> "makerSub"))
);
CREATE INDEX IF NOT EXISTS "ControlCenterCostLine_period_currency_status_idx" ON "ControlCenterCostLine"("period", "currency", "status");
CREATE INDEX IF NOT EXISTS "ControlCenterCostLine_supersedesId_idx" ON "ControlCenterCostLine"("supersedesId");

CREATE TABLE IF NOT EXISTS "ControlCenterCostEvent" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ControlCenterCostEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ControlCenterCostEvent_subject_idx" ON "ControlCenterCostEvent"("subjectKind", "subjectId", "at");

CREATE TABLE IF NOT EXISTS "ControlCenterCostAllocationPolicy" (
    "id" TEXT NOT NULL,
    "policyKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_CHECK',
    "makerSub" TEXT NOT NULL,
    "checkerSub" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    CONSTRAINT "ControlCenterCostAllocationPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ControlCenterCostAllocationPolicy_policyKey_version_key" ON "ControlCenterCostAllocationPolicy"("policyKey", "version");

-- Immutability: an APPROVED cost line or policy never changes (a correction is a new row). The audit trail is append-only.
CREATE OR REPLACE FUNCTION cc_cost_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'ControlCenterCostEvent' THEN
    RAISE EXCEPTION 'ControlCenterCostEvent is append-only';
  END IF;
  IF TG_OP = 'DELETE' AND OLD."status" IN ('APPROVED','SUPERSEDED') THEN
    RAISE EXCEPTION '% rows are immutable once approved', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'APPROVED' AND NOT (TG_TABLE_NAME = 'ControlCenterCostAllocationPolicy' AND NEW."status" = 'SUPERSEDED' AND to_jsonb(NEW) - 'status' = to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION '% rows are immutable once approved', TG_TABLE_NAME;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS cc_cost_line_immutable ON "ControlCenterCostLine";
CREATE TRIGGER cc_cost_line_immutable BEFORE UPDATE OR DELETE ON "ControlCenterCostLine" FOR EACH ROW EXECUTE FUNCTION cc_cost_immutable();
DROP TRIGGER IF EXISTS cc_cost_policy_immutable ON "ControlCenterCostAllocationPolicy";
CREATE TRIGGER cc_cost_policy_immutable BEFORE UPDATE OR DELETE ON "ControlCenterCostAllocationPolicy" FOR EACH ROW EXECUTE FUNCTION cc_cost_immutable();
DROP TRIGGER IF EXISTS cc_cost_event_append_only ON "ControlCenterCostEvent";
CREATE TRIGGER cc_cost_event_append_only BEFORE UPDATE OR DELETE ON "ControlCenterCostEvent" FOR EACH ROW EXECUTE FUNCTION cc_cost_immutable();

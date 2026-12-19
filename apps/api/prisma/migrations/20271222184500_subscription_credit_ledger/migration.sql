-- D-61 (founder directive, 19 Dec 2026): fair unused-value credit on eligible subscription downgrades.
-- Additive Marketplace credit-grant ledger only. It records the approved decision and its calculation basis; it is NOT a
-- subscription-state, invoice or revenue ledger (product billing stays the source of truth, FIN-01 rule 4). No cash-out
-- columns exist: ledgerOnly=true and cashWithdrawalAllowed=false are locked by the CHECK constraint below.

CREATE TABLE "SubscriptionCreditLedgerEntry" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'DOWNGRADE_UNUSED_VALUE',
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "policyVersion" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "fromPlanId" TEXT NOT NULL,
    "toPlanId" TEXT NOT NULL,
    "periodInterval" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "remainingMs" BIGINT NOT NULL,
    "periodMs" BIGINT NOT NULL,
    "fromPlanPriceMinor" INTEGER NOT NULL,
    "toPlanPriceMinor" INTEGER NOT NULL,
    "paidMinor" INTEGER NOT NULL,
    "oldPlanUnusedMinor" INTEGER NOT NULL,
    "newPlanUnusedMinor" INTEGER NOT NULL,
    "creditMinor" INTEGER NOT NULL,
    "rounding" TEXT NOT NULL DEFAULT 'HALF_UP_MINOR_UNIT',
    "ledgerOnly" BOOLEAN NOT NULL DEFAULT true,
    "cashWithdrawalAllowed" BOOLEAN NOT NULL DEFAULT false,
    "sourceInvoiceRef" TEXT NOT NULL,
    "reason" TEXT,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionCreditLedgerEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SubscriptionCreditLedgerEntry_credit_shape_check" CHECK (
        "kind" = 'DOWNGRADE_UNUSED_VALUE'
        AND "status" = 'POSTED'
        AND "fromPlanId" <> "toPlanId"
        AND "periodInterval" IN ('MONTHLY', 'ANNUAL')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "periodEnd" > "periodStart"
        AND "effectiveAt" >= "periodStart"
        AND "effectiveAt" < "periodEnd"
        AND "periodMs" = (EXTRACT(EPOCH FROM ("periodEnd" - "periodStart")) * 1000)::BIGINT
        AND "remainingMs" = (EXTRACT(EPOCH FROM ("periodEnd" - "effectiveAt")) * 1000)::BIGINT
        AND "remainingMs" > 0
        AND "remainingMs" <= "periodMs"
        AND "fromPlanPriceMinor" > 0
        AND "toPlanPriceMinor" >= 0
        AND "toPlanPriceMinor" < "fromPlanPriceMinor"
        AND "paidMinor" > 0
        AND "paidMinor" <= "fromPlanPriceMinor"
        AND "oldPlanUnusedMinor" >= 0
        AND "oldPlanUnusedMinor" <= "paidMinor"
        AND "newPlanUnusedMinor" >= 0
        AND "creditMinor" > 0
        AND "creditMinor" = "oldPlanUnusedMinor" - "newPlanUnusedMinor"
        AND "rounding" = 'HALF_UP_MINOR_UNIT'
        AND "policyVersion" = 'subscription-credit-downgrade-v1'
        AND "ledgerOnly" = true
        AND "cashWithdrawalAllowed" = false
        AND btrim("idempotencyKey") <> ''
        AND btrim("sourceInvoiceRef") <> ''
        AND btrim("recordedBy") <> ''
    )
);

-- Double-credit guards. (1) one idempotency key = one credit; (2) at most one credit per subscription period.
CREATE UNIQUE INDEX "SubscriptionCreditLedgerEntry_idempotencyKey_key" ON "SubscriptionCreditLedgerEntry"("idempotencyKey");
CREATE UNIQUE INDEX "SubscriptionCreditLedgerEntry_period_key" ON "SubscriptionCreditLedgerEntry"("subscriptionId", "periodStart", "periodEnd");
CREATE INDEX "SubscriptionCreditLedgerEntry_subscriptionId_createdAt_idx" ON "SubscriptionCreditLedgerEntry"("subscriptionId", "createdAt");
CREATE INDEX "SubscriptionCreditLedgerEntry_createdAt_idx" ON "SubscriptionCreditLedgerEntry"("createdAt");

-- Append-only at the database: a POSTED credit is never edited or deleted (same pattern as the Pay ledger, 20270506091500).
-- A wrong posting is corrected by a reviewed compensating decision recorded as a new row, never by UPDATE/DELETE.
CREATE OR REPLACE FUNCTION subscription_credit_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'SUBSCRIPTION_CREDIT_LEDGER_APPEND_ONLY: % on % is refused', TG_OP, TG_TABLE_NAME;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SubscriptionCreditLedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "SubscriptionCreditLedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION subscription_credit_ledger_append_only();

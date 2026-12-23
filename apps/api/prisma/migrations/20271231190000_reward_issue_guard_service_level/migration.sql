-- DEFECT-06 (service separation): a database trigger cannot read another service's database. reward_issue_guard checked that the qualifying booking is COMPLETED by reading
-- "BookingIntent", which the provider service owns (its own database). That existence check moves to RewardIssuanceService (a read through the provider booking read port,
-- fail closed when the provider is unreachable). The guard keeps everything that only needs this database: a qualifying booking id is still required for the four kinds, and the
-- refund-credit rules are unchanged. Additive: CREATE OR REPLACE of the function, the trigger itself is not touched.
CREATE OR REPLACE FUNCTION reward_issue_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record;
BEGIN
  IF NEW."type" <> 'ISSUE' THEN RETURN NEW; END IF;
  SELECT "kind", "qualifyingBookingId" INTO l FROM "RewardLot" WHERE "id" = NEW."lotId";
  IF l."kind" IN ('REFERRER', 'REFEREE', 'WELCOME', 'CAMPAIGN') THEN
    IF l."qualifyingBookingId" IS NULL THEN
      RAISE EXCEPTION 'reward lot % (%) can only be issued for a COMPLETED qualifying booking', NEW."lotId", l."kind" USING ERRCODE = '23514';
    END IF;
  END IF;
  IF l."kind" = 'REFUND_CREDIT' THEN
    IF NEW."refundId" IS NULL OR NOT EXISTS (SELECT 1 FROM "RefundDestinationChoice" c WHERE c."refundId" = NEW."refundId" AND c."choice" = 'CREDIT') THEN
      RAISE EXCEPTION 'a REFUND_CREDIT issue needs a refund with a recorded CREDIT choice' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."refundId" IS NOT NULL AND l."kind" <> 'RESTORED' THEN
    RAISE EXCEPTION 'only a REFUND_CREDIT or RESTORED lot may be issued against a refund' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

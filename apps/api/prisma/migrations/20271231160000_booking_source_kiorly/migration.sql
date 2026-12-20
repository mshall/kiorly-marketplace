-- Libs hard cutover (contracts 2.0.0, 20 Dec 2026): the marketplace booking source is KIORLY_MARKETPLACE on the wire and in storage. Additive and idempotent: it only touches rows that
-- still carry the old value, in batches of 5000, one transaction, a re-run changes nothing. Never edit this file after it has been applied.
-- Not in this step (finance-approved step still pending, rows behind immutability triggers): RaAgreement / RaAttribution party and source values.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION pg_temp.kx_backfill(tbl text, col text, old_v text, new_v text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE n integer; total integer := 0;
BEGIN
  LOOP
    BEGIN
      EXECUTE format('UPDATE %I SET %I = %L WHERE ctid IN (SELECT ctid FROM %I WHERE %I = %L LIMIT 5000)', tbl, col, new_v, tbl, col, old_v);
      GET DIAGNOSTICS n = ROW_COUNT;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'brand backfill: %.% holds both % and % for the same key; reconcile by hand, then re-run', tbl, col, old_v, new_v;
    END;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  RETURN total;
END $f$;

-- the rule key carries the source as one segment (market:service:source:visit and the override keys)
CREATE OR REPLACE FUNCTION pg_temp.kx_rule_keys() RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE n integer; total integer := 0;
BEGIN
  LOOP
    BEGIN
      UPDATE "MarketplaceCommissionRule" SET "ruleKey" = replace("ruleKey", ':KIOREX_MARKETPLACE:', ':KIORLY_MARKETPLACE:')
        WHERE ctid IN (SELECT ctid FROM "MarketplaceCommissionRule" WHERE "ruleKey" LIKE '%:KIOREX_MARKETPLACE:%' LIMIT 5000);
      GET DIAGNOSTICS n = ROW_COUNT;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'brand backfill: MarketplaceCommissionRule.ruleKey holds both spellings for the same rule and version; reconcile by hand, then re-run';
    END;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  RETURN total;
END $f$;

SELECT pg_temp.kx_rule_keys();
SELECT pg_temp.kx_backfill('MarketplaceCommissionRule', 'bookingSource', 'KIOREX_MARKETPLACE', 'KIORLY_MARKETPLACE');
SELECT pg_temp.kx_backfill('ProviderBookingAttribution', 'commercialSource', 'KIOREX_MARKETPLACE', 'KIORLY_MARKETPLACE');
SELECT pg_temp.kx_backfill('TravelInquiry', 'origin', 'KIOREX_MARKETPLACE', 'KIORLY_MARKETPLACE');

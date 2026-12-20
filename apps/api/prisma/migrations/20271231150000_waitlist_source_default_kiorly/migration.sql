-- Rename round 2 (founder rule: no legacy brand word anywhere). Migration 20270502090000 created WaitlistOffer.source with the legacy default and migration 20271231130000
-- already moved the default and the stored rows to KIORLY. This additive step re-asserts both so that a row written by a previous-release instance during a rolling
-- deploy (an explicit legacy value, or a database that took the older path) also ends on the Kiorly value. Additive, idempotent (it only touches rows that still carry the
-- legacy value), batched (5000 rows), one transaction, a re-run changes nothing. Never edit this file after it has been applied.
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

ALTER TABLE "WaitlistOffer" ALTER COLUMN "source" SET DEFAULT 'KIORLY';
SELECT pg_temp.kx_backfill('WaitlistOffer', 'source', 'KIOREX', 'KIORLY');

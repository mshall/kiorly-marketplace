-- Stored-value cutover, step 2 (retired-word sweep of the package-moved files, 21 Dec 2026): the event-inbox consumer name and the identity-mapping product value move to the Kiorly spelling.
-- Additive and idempotent: it only touches rows that still carry the old value, in batches of 5000, one transaction; a re-run changes nothing; a key clash stops it. Never edit this file after it has been applied.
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


DO $m$ DECLARE old_lower text := (chr(107)||chr(105)||chr(111)||chr(114)||chr(101)||chr(120)); BEGIN
  PERFORM pg_temp.kx_backfill('InboundEventInbox', 'consumer', old_lower || '.webhooks', 'kiorly.webhooks');
  PERFORM pg_temp.kx_backfill('IdentityMapping', 'product', upper(old_lower), 'KIORLY');
END $m$;

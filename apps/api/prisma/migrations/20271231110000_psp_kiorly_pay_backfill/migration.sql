-- Brand cutover (founder decision, 20 Dec 2026): the payment provider key stored in every psp column moves from the legacy value to 'kiorly_pay'.
-- Idempotent and resumable: each statement only touches rows that still carry the legacy value, in batches, and amounts, ledger rows and references are never changed.
-- A row whose new-value twin already exists under a unique index stops the migration with a clear message (nothing is half-applied: one transaction).
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE t text; n int;
BEGIN
  FOREACH t IN ARRAY ARRAY['PaymentIntent','PspSettlementLine','PspSettlementFile','PaymentDispute','PspSetting','PayMatchSignal','PayWebhookInbox'] LOOP
    LOOP
      BEGIN
        EXECUTE format('UPDATE %I SET "psp" = ''kiorly_pay'' WHERE ctid IN (SELECT ctid FROM %I WHERE "psp" = ''kiorex_pay'' LIMIT 5000)', t, t);
        GET DIAGNOSTICS n = ROW_COUNT;
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'psp backfill: % holds both the legacy and the new psp value for the same key; reconcile that table by hand, then re-run', t;
      END;
      EXIT WHEN n = 0;
    END LOOP;
  END LOOP;
  -- the dedupe key embeds the psp: source:psp:pspRef:kind
  LOOP
    UPDATE "PayMatchSignal" SET "dedupeKey" = replace("dedupeKey", ':kiorex_pay:', ':kiorly_pay:') WHERE ctid IN (SELECT ctid FROM "PayMatchSignal" WHERE "dedupeKey" LIKE '%:kiorex_pay:%' LIMIT 5000);
    GET DIAGNOSTICS n = ROW_COUNT;
    EXIT WHEN n = 0;
  END LOOP;
END $$;

-- Brand cutover: the demo-purge switch of the append-only ledger guard is now the GUC kiorly.ledger_demo_purge (the old name is no longer read).
-- Same function, same triggers, same rules: only the setting name changes. The applied migration 20270506091500 is untouched.
CREATE OR REPLACE FUNCTION pay_ledger_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('kiorly.ledger_demo_purge', true) = 'on' THEN
    IF TG_TABLE_NAME = 'LedgerTx' THEN
      IF EXISTS (SELECT 1 FROM "LedgerTx" t WHERE t.id = OLD.id AND t."idempotencyKey" LIKE 'demo:%') THEN RETURN OLD; END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM "LedgerTx" t WHERE t.id = OLD."txId" AND t."idempotencyKey" LIKE 'demo:%') THEN RETURN OLD; END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'LEDGER_APPEND_ONLY: % on % is refused; post a reversal transaction instead', TG_OP, TG_TABLE_NAME;
END
$$ LANGUAGE plpgsql;

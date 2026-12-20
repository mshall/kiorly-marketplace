-- Contract step of the TravelAgency agreement reference rename (expand + backfill ran in 20271231130000, the code reads and writes "agreementRef" in the same release).
-- Safety: refuse to drop while any row still has a value only in the old column.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "TravelAgency" WHERE "kiorexAgreementRef" IS NOT NULL AND "agreementRef" IS NULL) THEN
    RAISE EXCEPTION 'TravelAgency: rows exist whose agreement reference was not copied; re-run the backfill before dropping the old column';
  END IF;
END $$;
ALTER TABLE "TravelAgency" DROP COLUMN "kiorexAgreementRef";

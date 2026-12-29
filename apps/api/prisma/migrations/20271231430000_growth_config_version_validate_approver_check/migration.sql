-- C6 (one ledger per database): validate the NOT VALID constraint GrowthConfigVersion_approver_required_check (added by 20261129120000_growth_admin_config).
-- Additive, idempotent, fail-closed, no data modified. Rollback: see rollback.sql.txt in this directory (documentation only, never run by Prisma).
--
-- Read-only violation count (run on a database first; the migration repeats it):
--   SELECT count(*) FROM "GrowthConfigVersion"
--   WHERE NOT ("status" NOT IN ('APPROVED','ACTIVE','SUPERSEDED','ROLLED_BACK') OR "approvedBy" IS NOT NULL OR "ticket" = 'PROPOSED_DEFAULT');
-- NOT (...) is true only when the CHECK expression is FALSE, which is exactly when PostgreSQL rejects a row. A NULL "ticket" with a NULL "approvedBy" makes the expression NULL,
-- which a CHECK accepts, so such rows are not violations.
--
-- If the count is above 0 this migration ABORTS (transaction rolls back, nothing changes). Rows are never patched here: the immutability trigger forbids it and inventing an
-- approver or a PROPOSED_DEFAULT ticket would falsify the maker-checker record. Route the rows to the marketplace service owner for a record decision.
DO $$
DECLARE
  violators bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GrowthConfigVersion_approver_required_check' AND conrelid = '"GrowthConfigVersion"'::regclass AND NOT convalidated) THEN
    SELECT count(*) INTO violators FROM "GrowthConfigVersion"
      WHERE NOT ("status" NOT IN ('APPROVED','ACTIVE','SUPERSEDED','ROLLED_BACK') OR "approvedBy" IS NOT NULL OR "ticket" = 'PROPOSED_DEFAULT');
    IF violators > 0 THEN
      RAISE EXCEPTION 'C6: % GrowthConfigVersion row(s) violate GrowthConfigVersion_approver_required_check; refusing to VALIDATE. No data was changed. Route to the marketplace service owner.', violators
        USING ERRCODE = '23514';
    END IF;
    ALTER TABLE "GrowthConfigVersion" VALIDATE CONSTRAINT "GrowthConfigVersion_approver_required_check";
  END IF;
END $$;

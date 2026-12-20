-- Brand cutover (founder decision, 20 Dec 2026): every stored value that carried the old brand word becomes the Kiorly value, in the SAME release as the code switch (no alias is kept).
-- Each backfill is batched (5000 rows), idempotent (it only touches rows that still carry the old value) and resumable (a re-run continues where it stopped; one transaction, so a failure leaves nothing half done).
-- A unique-key clash stops the migration with a message naming the table. Never edit this file after it has been applied.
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

-- V1 Review.source
SELECT pg_temp.kx_backfill('Review', 'source', 'KIOREX_BOOKING', 'KIORLY_BOOKING');
SELECT pg_temp.kx_backfill('Review', 'source', 'KIOREX_ORDER', 'KIORLY_ORDER');
ALTER TABLE "Review" ALTER COLUMN "source" SET DEFAULT 'KIORLY_BOOKING';
-- V2 WaitlistOffer.source
SELECT pg_temp.kx_backfill('WaitlistOffer', 'source', 'KIOREX', 'KIORLY');
ALTER TABLE "WaitlistOffer" ALTER COLUMN "source" SET DEFAULT 'KIORLY';
-- V3 (MarketplaceCommissionRule.bookingSource, commission accruals, revenue-assurance attribution and agreements, TravelInquiry.origin, and the value the Clinic sends) is NOT in this migration:
-- those rows are finance records behind immutability triggers and a sibling-product contract; it needs its own finance-approved step.
-- V4 LabOrder.issuerKind
SELECT pg_temp.kx_backfill('LabOrder', 'issuerKind', 'KIOREX_TELEMEDICINE', 'KIORLY_TELEMEDICINE');
-- V5 PatientCareLoop.owner (the inline CHECK is replaced: interim CHECK that accepts both, backfill, final CHECK)
ALTER TABLE "PatientCareLoop" DROP CONSTRAINT IF EXISTS "PatientCareLoop_owner_check";
ALTER TABLE "PatientCareLoop" ADD CONSTRAINT "PatientCareLoop_owner_check_interim" CHECK ("owner" IN ('PATIENT','PROVIDER','KIOREX_OPS','KIORLY_OPS'));
SELECT pg_temp.kx_backfill('PatientCareLoop', 'owner', 'KIOREX_OPS', 'KIORLY_OPS');
ALTER TABLE "PatientCareLoop" DROP CONSTRAINT "PatientCareLoop_owner_check_interim";
ALTER TABLE "PatientCareLoop" ADD CONSTRAINT "PatientCareLoop_owner_check" CHECK ("owner" IN ('PATIENT','PROVIDER','KIORLY_OPS'));
-- V6 InternalStaffMember.brand
SELECT pg_temp.kx_backfill('InternalStaffMember', 'brand', 'kiorex', 'marketplace'); -- the old marketplace brand; 'kiorly' (the Business family) is a different brand and stays
-- V7 SeoSettingVersion.surface
SELECT pg_temp.kx_backfill('SeoSettingVersion', 'surface', 'kiorex-marketplace', 'kiorly-marketplace');
-- V8 ProfessionalCalendarEntry.source, ProfessionalLink.product
SELECT pg_temp.kx_backfill('ProfessionalCalendarEntry', 'source', 'KIOREX', 'KIORLY');
SELECT pg_temp.kx_backfill('ProfessionalLink', 'product', 'KIOREX_PROVIDER', 'KIORLY_PROVIDER');
-- V9 (RaAgreement.providerPartyRef / payerPartyRef 'KIOREX', revenue-assurance finance records behind an immutability trigger) is NOT in this migration; see V3 above.
-- V11 communications: the in-process sender product and its template keys
SELECT pg_temp.kx_backfill('Communication', 'product', 'kiorex', 'kiorly');
SELECT pg_temp.kx_backfill('Communication', 'product', 'kiorex-account', 'kiorly-account');
SELECT pg_temp.kx_backfill('CommsProductConfig', 'product', 'kiorex-account', 'kiorly-account');
SELECT pg_temp.kx_backfill('ProductRegistration', 'product', 'kiorex', 'kiorly');
SELECT pg_temp.kx_backfill('ProductRegistration', 'product', 'kiorex-account', 'kiorly-account');
UPDATE "CommsTemplate" SET "key" = 'kiorly.' || substr("key", 8) WHERE "key" LIKE 'kiorex.%' AND NOT EXISTS (SELECT 1 FROM "CommsTemplate" t2 WHERE t2."key" = 'kiorly.' || substr("CommsTemplate"."key", 8) AND t2."version" = "CommsTemplate"."version");
UPDATE "Communication" SET "templateKey" = 'kiorly.' || substr("templateKey", 8) WHERE "templateKey" LIKE 'kiorex.%';
-- S1 TravelAgency.kiorexAgreementRef -> agreementRef (expand + backfill here; the old column is dropped by the next migration, same release)
ALTER TABLE "TravelAgency" ADD COLUMN IF NOT EXISTS "agreementRef" TEXT;
UPDATE "TravelAgency" SET "agreementRef" = "kiorexAgreementRef" WHERE "agreementRef" IS NULL AND "kiorexAgreementRef" IS NOT NULL;

-- Flags (renames only, state is copied by the earlier additive migrations): the legacy-keyed rows are refreshed into the Kiorly keys once more, then removed.
CREATE TEMP TABLE "_flag_old" ("old" text PRIMARY KEY, "new" text NOT NULL);
INSERT INTO "_flag_old" SELECT "key", 'kiorly.' || substr("key", 8) FROM "FlagDefinition" WHERE "key" LIKE 'kiorex.%';
INSERT INTO "_flag_old" VALUES ('clinic.kiorex_listing','clinic.kiorly_listing'), ('lab.kiorex_bookings','lab.kiorly_bookings'), ('pharmacy.kiorex_orders','pharmacy.kiorly_orders'), ('nurse.individual_kiorex_listing','nurse.individual_kiorly_listing');

UPDATE "FlagValue" n SET "value" = o."value", "reason" = o."reason", "ticket" = o."ticket", "setBy" = o."setBy", "expiresAt" = o."expiresAt", "startsAt" = o."startsAt", "updatedAt" = o."updatedAt"
  FROM "FlagValue" o JOIN "_flag_old" r ON r."old" = o."flagKey"
  WHERE n."flagKey" = r."new" AND n."scope" = o."scope" AND n."scopeId" = o."scopeId" AND o."updatedAt" > n."updatedAt";
INSERT INTO "FlagValue" ("id","flagKey","scope","scopeId","value","reason","ticket","setBy","expiresAt","startsAt","updatedAt","createdAt")
SELECT 'kl_' || v."id", r."new", v."scope", v."scopeId", v."value", v."reason", v."ticket", v."setBy", v."expiresAt", v."startsAt", v."updatedAt", v."createdAt"
FROM "FlagValue" v JOIN "_flag_old" r ON r."old" = v."flagKey" ON CONFLICT DO NOTHING;
DELETE FROM "FlagValue" v USING "_flag_old" r WHERE r."old" = v."flagKey";
DELETE FROM "FlagGateEvidence" g USING "_flag_old" r WHERE r."old" = g."flagKey" AND EXISTS (SELECT 1 FROM "FlagGateEvidence" n WHERE n."flagKey" = r."new" AND n."gateId" = g."gateId");
DELETE FROM "FlagChangeRequest" c USING "_flag_old" r WHERE r."old" = c."flagKey" AND EXISTS (SELECT 1 FROM "FlagChangeRequest" n WHERE n."id" = 'kl_' || c."id");
DELETE FROM "FlagAudit" a USING "_flag_old" r WHERE r."old" = a."flagKey" AND EXISTS (SELECT 1 FROM "FlagAudit" n WHERE n."id" = 'kl_' || a."id");
DELETE FROM "FlagDefinition" d USING "_flag_old" r WHERE r."old" = d."key" AND EXISTS (SELECT 1 FROM "FlagDefinition" n WHERE n."key" = r."new");
UPDATE "FlagDefinition" SET "product" = 'kiorly' WHERE "product" = 'kiorex';
UPDATE "FlagDefinition" SET "product" = 'kiorly-account' WHERE "product" = 'kiorex-account';
DROP TABLE "_flag_old";

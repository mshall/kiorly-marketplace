-- P12-26 (AuditLog C1, coordinator option B): the three growth SQL functions can write their audit event as an OutboxEvent instead of an AuditLog row, and the
-- fraud quarantine gets its own Marketplace table so reports never read the audit table.
-- Additive only: one new table, two new helper functions, CREATE OR REPLACE of growth_erase_subject, growth_purge_expired and growth_purge_expired_v2. Each body is the
-- previous definition byte for byte, with only its two-line AuditLog insert wrapped in IF growth_audit_outbox_mode() = 'outbox' ... ELSE <unchanged insert> END IF.
-- Mode off (the default: the setting is unset) therefore behaves exactly as before. growth_purge_expired_v2 still calls growth_purge_expired: one run stays two events.
-- The backfill below runs against the single (monolith) database where "AuditLog" exists. The split Marketplace database has no "AuditLog"
-- (it lives in the platform database): there the same backfill is a counted cutover step, not part of this migration.

-- CreateTable
CREATE TABLE "GrowthTouchQuarantine" (
    "touchId" TEXT NOT NULL,
    "quarantinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,

    CONSTRAINT "GrowthTouchQuarantine_pkey" PRIMARY KEY ("touchId")
);

-- CreateIndex
CREATE INDEX "GrowthTouchQuarantine_quarantinedAt_idx" ON "GrowthTouchQuarantine"("quarantinedAt");

-- Mode switch: the transaction-local setting kx.audit_outbox_mode, set by GrowthMaintenanceService from AUDIT_OUTBOX_MODE (SET LOCAL semantics, never a database or role default).
-- Unset, '' or 'off' = off (today's AuditLog insert). 'outbox' = one OutboxEvent per audit row. Anything else raises: a typo never picks a path silently.
CREATE OR REPLACE FUNCTION growth_audit_outbox_mode() RETURNS text
LANGUAGE plpgsql STABLE SET search_path FROM CURRENT AS $$
DECLARE
  v text := coalesce(current_setting('kx.audit_outbox_mode', true), '');
BEGIN
  IF v = '' OR v = 'off' THEN RETURN 'off'; END IF;
  IF v = 'outbox' THEN RETURN 'outbox'; END IF;
  RAISE EXCEPTION 'kx.audit_outbox_mode must be "off" or "outbox", got "%"', v USING ERRCODE = '22023';
END $$;

-- One audit row as one OutboxEvent xdb.audit.recorded.v1, the same envelope withAuditOutbox writes for the Marketplace (actor profile, source MARKETPLACE, owner PLATFORM).
-- createdAt is UTC with milliseconds in the canonical toISOString() form (the owner's parseAuditEvent requires the exact round trip). Not SECURITY DEFINER: it runs
-- with the rights of its caller (the growth functions), so it grants no new way to write the outbox. Never catches: a failed insert aborts the calling function.
CREATE OR REPLACE FUNCTION growth_audit_outbox_record(p_actor text, p_action text, p_resource text, p_resource_id text, p_metadata jsonb) RETURNS text
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_id text := gen_random_uuid()::text;
  v_at timestamp(3) := (now() AT TIME ZONE 'UTC')::timestamp(3);
BEGIN
  INSERT INTO "OutboxEvent" ("id", "type", "aggregateType", "aggregateId", "target", "payload", "dedupeKey")
  VALUES (gen_random_uuid()::text, 'xdb.audit.recorded.v1', 'AuditLog', 'kiorly', 'DB:PLATFORM',
    jsonb_build_object('sourceDb', 'MARKETPLACE', 'targets', jsonb_build_array('PLATFORM'), 'data',
      jsonb_build_object('v', 1, 'profile', 'actor', 'row',
        jsonb_build_object('id', v_id, 'actor', p_actor, 'action', p_action, 'resource', p_resource, 'resourceId', p_resource_id, 'metadata', p_metadata, 'createdAt', to_char(v_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))),
    'audit:' || v_id);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION growth_erase_subject(p_sub text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
  v_keys text[];
  v_anonymised int := 0;
  v_deleted int := 0;
  v_events int := 0;
  v_hash text;
  v_hh int := 0; v_hm int := 0; v_rdc int := 0; v_gw int := 0; v_cl int := 0; v_ref int := 0; v_code int := 0; v_signals int := 0; v_lots int := 0; v_life int := 0; v_enrol int := 0; v_dec int := 0; v_sessions int := 0;
  v_result jsonb;
BEGIN
  IF p_sub IS NULL OR length(btrim(p_sub)) = 0 THEN
    RAISE EXCEPTION 'growth_erase_subject: sub is required' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('kx.growth_maintenance', 'on', true);
  v_hash := 'h:' || encode(sha256(convert_to(p_sub, 'UTF8')), 'hex');

  SELECT coalesce(array_agg(DISTINCT "visitorKey"), ARRAY[]::text[]) INTO v_keys
    FROM "GrowthTouchpoint" WHERE "sub" = p_sub AND "visitorKey" IS NOT NULL;

  WITH cited AS (
    SELECT unnest("evidenceTouchIds") AS id FROM "GrowthAttributionDecision"
    UNION SELECT "firstTouchId" FROM "GrowthAttributionDecision" WHERE "firstTouchId" IS NOT NULL
    UNION SELECT "lastTouchId" FROM "GrowthAttributionDecision" WHERE "lastTouchId" IS NOT NULL
    UNION SELECT "lastNonDirectTouchId" FROM "GrowthAttributionDecision" WHERE "lastNonDirectTouchId" IS NOT NULL
  )
  UPDATE "GrowthTouchpoint" SET "sub" = NULL, "visitorKey" = NULL, "ipHash" = '', "clickIdHash" = NULL, "ltTokenId" = NULL
   WHERE ("sub" = p_sub OR "visitorKey" = ANY (v_keys)) AND "id" IN (SELECT id FROM cited);
  GET DIAGNOSTICS v_anonymised = ROW_COUNT;

  DELETE FROM "GrowthTouchpoint" WHERE "sub" = p_sub OR "visitorKey" = ANY (v_keys);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  DELETE FROM "GrowthEvent" WHERE "visitorKey" = ANY (v_keys);
  GET DIAGNOSTICS v_events = ROW_COUNT;

  -- ── Phase 2 ──
  -- Referral relationships stay (ledger and rule evidence) with both subs replaced by a one-way hash; codes are suspended and anonymised; identity signals are deleted.
  UPDATE "ReferralRelationship" SET "referrerSub" = v_hash WHERE "referrerSub" = p_sub;
  GET DIAGNOSTICS v_ref = ROW_COUNT;
  UPDATE "ReferralRelationship" SET "refereeSub" = v_hash WHERE "refereeSub" = p_sub;
  UPDATE "ReferralCode" SET "sub" = v_hash, "status" = 'SUSPENDED' WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_code = ROW_COUNT;
  DELETE FROM "ReferralIdentitySignal" WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_signals = ROW_COUNT;
  -- Reward lots keep their ledger rows (accounting) but lose the person: sub becomes the hash, the coupon hash is dropped.
  UPDATE "RewardLot" SET "sub" = v_hash, "couponCodeHash" = NULL WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_lots = ROW_COUNT;
  UPDATE "RewardLot" SET "ownerSub" = v_hash WHERE "ownerSub" = p_sub;
  -- Rev 2.6 patient credit: household, refund choices, goodwill grants and checkout snapshots keep their rows (the ledger needs them) but lose the person.
  UPDATE "RewardHousehold" SET "ownerSub" = v_hash WHERE "ownerSub" = p_sub;
  GET DIAGNOSTICS v_hh = ROW_COUNT;
  UPDATE "RewardHouseholdMember" SET "memberSub" = v_hash WHERE "memberSub" = p_sub;
  GET DIAGNOSTICS v_hm = ROW_COUNT;
  UPDATE "RefundDestinationChoice" SET "sub" = v_hash WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_rdc = ROW_COUNT;
  UPDATE "GoodwillGrant" SET "sub" = v_hash WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_gw = ROW_COUNT;
  UPDATE "RewardCheckoutLine" SET "sub" = v_hash WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_cl = ROW_COUNT;
  DELETE FROM "PatientLifecycle" WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_life = ROW_COUNT;
  DELETE FROM "LifecycleEnrollment" WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_enrol = ROW_COUNT;
  UPDATE "LifecycleMessageDecision" SET "sub" = v_hash WHERE "sub" = p_sub;
  GET DIAGNOSTICS v_dec = ROW_COUNT;
  DELETE FROM "AssistantSession" WHERE "sub" = p_sub; -- turns, tool calls and escalations go with it (ON DELETE CASCADE)
  GET DIAGNOSTICS v_sessions = ROW_COUNT;

  PERFORM set_config('kx.growth_maintenance', 'off', true);
  v_result := jsonb_build_object('touchpointsDeleted', v_deleted, 'touchpointsAnonymised', v_anonymised, 'eventsDeleted', v_events, 'visitorKeys', cardinality(v_keys),
    'referralRelationshipsAnonymised', v_ref, 'referralCodesAnonymised', v_code, 'identitySignalsDeleted', v_signals, 'rewardLotsAnonymised', v_lots,
    'householdsAnonymised', v_hh, 'householdMembersAnonymised', v_hm, 'refundChoicesAnonymised', v_rdc, 'goodwillGrantsAnonymised', v_gw, 'checkoutLinesAnonymised', v_cl,
    'lifecycleRowsDeleted', v_life, 'enrollmentsDeleted', v_enrol, 'messageDecisionsAnonymised', v_dec, 'assistantSessionsDeleted', v_sessions);
  IF growth_audit_outbox_mode() = 'outbox' THEN
    PERFORM growth_audit_outbox_record('system:growth', 'growth.erase_subject', 'GrowthSubject', encode(sha256(convert_to(p_sub, 'UTF8')), 'hex'), v_result);
  ELSE
  INSERT INTO "AuditLog" ("id", "actor", "action", "resource", "resourceId", "metadata")
  VALUES (gen_random_uuid()::text, 'system:growth', 'growth.erase_subject', 'GrowthSubject', encode(sha256(convert_to(p_sub, 'UTF8')), 'hex'), v_result);
  END IF;
  RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION growth_purge_expired(p_now timestamptz DEFAULT now(), p_linked_months int DEFAULT 25, p_unlinked_months int DEFAULT 13) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
  v_blanked int := 0; v_unlinked int := 0; v_linked int := 0; v_events int := 0; v_fraud int := 0;
  v_result jsonb;
BEGIN
  IF p_linked_months < 1 OR p_unlinked_months < 1 THEN
    RAISE EXCEPTION 'growth_purge_expired: retention months must be >= 1' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('kx.growth_maintenance', 'on', true);

  UPDATE "GrowthTouchpoint" SET "ipHash" = ''
   WHERE "ipHash" <> '' AND "occurredAt" < (p_now - interval '24 hours');
  GET DIAGNOSTICS v_blanked = ROW_COUNT;

  CREATE TEMP TABLE IF NOT EXISTS growth_cited_touches (id text PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE growth_cited_touches;
  INSERT INTO growth_cited_touches
    SELECT DISTINCT id FROM (
      SELECT unnest("evidenceTouchIds") AS id FROM "GrowthAttributionDecision"
      UNION ALL SELECT "firstTouchId" FROM "GrowthAttributionDecision"
      UNION ALL SELECT "lastTouchId" FROM "GrowthAttributionDecision"
      UNION ALL SELECT "lastNonDirectTouchId" FROM "GrowthAttributionDecision"
    ) u WHERE id IS NOT NULL;

  DELETE FROM "GrowthTouchpoint" t
   WHERE t."occurredAt" < (p_now - make_interval(months => p_unlinked_months))
     AND NOT EXISTS (SELECT 1 FROM growth_cited_touches c WHERE c.id = t."id");
  GET DIAGNOSTICS v_unlinked = ROW_COUNT;

  DELETE FROM "GrowthTouchpoint" t
   WHERE t."occurredAt" < (p_now - make_interval(months => p_linked_months))
     AND EXISTS (SELECT 1 FROM growth_cited_touches c WHERE c.id = t."id");
  GET DIAGNOSTICS v_linked = ROW_COUNT;

  DELETE FROM "GrowthEvent" WHERE "occurredAt" < (p_now - make_interval(months => p_linked_months));
  GET DIAGNOSTICS v_events = ROW_COUNT;
  DELETE FROM "GrowthFraudSignal" WHERE "createdAt" < (p_now - make_interval(months => p_unlinked_months));
  GET DIAGNOSTICS v_fraud = ROW_COUNT;

  PERFORM set_config('kx.growth_maintenance', 'off', true);
  v_result := jsonb_build_object('ipHashBlanked', v_blanked, 'touchpointsDeletedUnlinked', v_unlinked, 'touchpointsDeletedLinked', v_linked, 'eventsDeleted', v_events, 'fraudSignalsDeleted', v_fraud);
  IF growth_audit_outbox_mode() = 'outbox' THEN
    PERFORM growth_audit_outbox_record('system:growth', 'growth.purge_expired', 'GrowthRetention', NULL, v_result);
  ELSE
  INSERT INTO "AuditLog" ("id", "actor", "action", "resource", "resourceId", "metadata")
  VALUES (gen_random_uuid()::text, 'system:growth', 'growth.purge_expired', 'GrowthRetention', NULL, v_result);
  END IF;
  RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION growth_purge_expired_v2(
  p_now timestamptz DEFAULT now(), p_linked_months int DEFAULT 25, p_unlinked_months int DEFAULT 13,
  p_toolcall_months int DEFAULT 12, p_lifecycle_decision_months int DEFAULT 24, p_ledger_years int DEFAULT 7, p_qualification_months int DEFAULT 24, p_jobrun_months int DEFAULT 13
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
  v_base jsonb; v_turns int := 0; v_tools int := 0; v_sessions int := 0; v_dec int := 0; v_ledger int := 0; v_lots int := 0; v_checks int := 0; v_jobs int := 0; v_rdc int := 0; v_gw int := 0; v_cl int := 0; v_result jsonb;
BEGIN
  IF p_toolcall_months < 1 OR p_lifecycle_decision_months < 1 OR p_ledger_years < 1 OR p_qualification_months < 1 OR p_jobrun_months < 1 THEN
    RAISE EXCEPTION 'growth_purge_expired_v2: retention values must be >= 1' USING ERRCODE = '22023';
  END IF;
  v_base := growth_purge_expired(p_now, p_linked_months, p_unlinked_months);
  PERFORM set_config('kx.growth_maintenance', 'on', true);

  -- tool-call audit first (12 months): a turn delete would cascade to its tool calls and hide them from the count
  DELETE FROM "AssistantToolCall" WHERE "createdAt" < (p_now - make_interval(months => p_toolcall_months));
  GET DIAGNOSTICS v_tools = ROW_COUNT;
  DELETE FROM "AssistantTurn" WHERE "purgeAfter" < p_now;
  GET DIAGNOSTICS v_turns = ROW_COUNT;
  DELETE FROM "AssistantSession" s WHERE s."expiresAt" < p_now AND NOT EXISTS (SELECT 1 FROM "AssistantTurn" t WHERE t."sessionId" = s."id");
  GET DIAGNOSTICS v_sessions = ROW_COUNT;
  DELETE FROM "LifecycleMessageDecision" WHERE "at" < (p_now - make_interval(months => p_lifecycle_decision_months));
  GET DIAGNOSTICS v_dec = ROW_COUNT;
  DELETE FROM "ReferralQualificationCheck" WHERE "at" < (p_now - make_interval(months => p_qualification_months));
  GET DIAGNOSTICS v_checks = ROW_COUNT;
  DELETE FROM "GrowthJobRun" WHERE "startedAt" < (p_now - make_interval(months => p_jobrun_months));
  GET DIAGNOSTICS v_jobs = ROW_COUNT;

  -- Reward ledger: only lots whose whole history is older than the accounting retention and that can no longer move value (EXHAUSTED, EXPIRED or REVERSED).
  PERFORM set_config('kx.growth_ledger_purge', 'on', true);
  DELETE FROM "RewardLedgerEntry" e USING "RewardLot" l
   WHERE e."lotId" = l."id" AND l."status" IN ('EXHAUSTED', 'EXPIRED', 'REVERSED') AND l."expiresAt" < (p_now - make_interval(years => p_ledger_years))
     AND NOT EXISTS (SELECT 1 FROM "RewardLedgerEntry" n WHERE n."lotId" = l."id" AND n."createdAt" >= (p_now - make_interval(years => p_ledger_years)));
  GET DIAGNOSTICS v_ledger = ROW_COUNT;
  PERFORM set_config('kx.growth_ledger_purge', 'off', true);
  DELETE FROM "RewardLot" l WHERE l."status" IN ('EXHAUSTED', 'EXPIRED', 'REVERSED') AND l."expiresAt" < (p_now - make_interval(years => p_ledger_years)) AND NOT EXISTS (SELECT 1 FROM "RewardLedgerEntry" e WHERE e."lotId" = l."id");
  GET DIAGNOSTICS v_lots = ROW_COUNT;

  -- Rev 2.6: refund choices, goodwill grants and checkout snapshots follow the ledger retention.
  DELETE FROM "RefundDestinationChoice" WHERE "chosenAt" < (p_now - make_interval(years => p_ledger_years));
  GET DIAGNOSTICS v_rdc = ROW_COUNT;
  DELETE FROM "GoodwillGrant" WHERE "createdAt" < (p_now - make_interval(years => p_ledger_years));
  GET DIAGNOSTICS v_gw = ROW_COUNT;
  DELETE FROM "RewardCheckoutLine" WHERE "createdAt" < (p_now - make_interval(years => p_ledger_years));
  GET DIAGNOSTICS v_cl = ROW_COUNT;

  PERFORM set_config('kx.growth_maintenance', 'off', true);
  v_result := v_base || jsonb_build_object('assistantTurnsDeleted', v_turns, 'assistantToolCallsDeleted', v_tools, 'assistantSessionsDeleted', v_sessions, 'lifecycleDecisionsDeleted', v_dec,
    'rewardLedgerEntriesDeleted', v_ledger, 'rewardLotsDeleted', v_lots, 'qualificationChecksDeleted', v_checks, 'jobRunsDeleted', v_jobs, 'refundChoicesDeleted', v_rdc, 'goodwillGrantsDeleted', v_gw, 'checkoutLinesDeleted', v_cl);
  IF growth_audit_outbox_mode() = 'outbox' THEN
    PERFORM growth_audit_outbox_record('system:growth', 'growth.purge_expired_v2', 'GrowthRetention', NULL, v_result);
  ELSE
  INSERT INTO "AuditLog" ("id", "actor", "action", "resource", "resourceId", "metadata")
  VALUES (gen_random_uuid()::text, 'system:growth', 'growth.purge_expired_v2', 'GrowthRetention', NULL, v_result);
  END IF;
  RETURN v_result;
END $$;

-- DEPLOY WINDOW (cutover step): while old pods still run, they write quarantine audit events without markers. After the old pods have drained, RE-RUN this
-- backfill (everything below the marker line is idempotent and safe to repeat). Its count check must pass before relying on the markers or switching to outbox mode.
-- Backfill from the existing quarantine audit events. Idempotent (ON CONFLICT DO NOTHING), the earliest event per touch wins, markers already written are kept.
INSERT INTO "GrowthTouchQuarantine" ("touchId", "quarantinedAt", "source")
  SELECT "resourceId", min("createdAt"), 'BACKFILL_AUDIT'
  FROM "AuditLog" WHERE "action" = 'growth.fraud.touch_quarantine' AND "resourceId" IS NOT NULL GROUP BY "resourceId"
  ON CONFLICT ("touchId") DO NOTHING;

-- Count check: every quarantined touch has exactly one marker and no marker lacks its audit event (valid while the audit events are still written to AuditLog,
-- i.e. before outbox mode is switched on). A difference aborts the migration and rolls this backfill back.
DO $$
DECLARE
  v_audit bigint;
  v_markers bigint;
BEGIN
  SELECT count(DISTINCT "resourceId") INTO v_audit FROM "AuditLog" WHERE "action" = 'growth.fraud.touch_quarantine' AND "resourceId" IS NOT NULL;
  SELECT count(*) INTO v_markers FROM "GrowthTouchQuarantine";
  IF v_audit <> v_markers THEN
    RAISE EXCEPTION 'P12-26 backfill count check failed: % quarantined touch(es) in AuditLog, % GrowthTouchQuarantine row(s)', v_audit, v_markers;
  END IF;
END $$;

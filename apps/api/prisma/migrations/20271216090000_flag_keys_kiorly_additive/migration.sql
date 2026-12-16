-- Kiorly flag-key rename (founder rule 12 Dec 2026): ADDITIVE copy of every kiorex.* flag key to kiorly.*.
-- Nothing is updated or deleted: the legacy rows stay (the code treats them as a read-only fallback/alias for one release).
-- Idempotent: every insert is skipped when the new row already exists, so re-running (or running after the app already wrote the new key) is safe.
-- Values, gate evidence, audit rows and change requests are copied verbatim; launch-locked/gate state is copied, never created: no flag changes state.
CREATE TEMP TABLE "_flag_rename" ("old" text PRIMARY KEY, "new" text NOT NULL UNIQUE);
INSERT INTO "_flag_rename" ("old","new") VALUES
    ('kiorex.ai_navigation','kiorly.ai_navigation'),
    ('kiorex.category.nursing','kiorly.category.nursing'),
    ('kiorex.category.physiotherapy','kiorly.category.physiotherapy'),
    ('kiorex.comms_ingress','kiorly.comms_ingress'),
    ('kiorex.comms_web_push','kiorly.comms_web_push'),
    ('kiorex.continuity','kiorly.continuity'),
    ('kiorex.diagnostic_wallet','kiorly.diagnostic_wallet'),
    ('kiorex.enterprise_onboarding','kiorly.enterprise_onboarding'),
    ('kiorex.family_accounts','kiorly.family_accounts'),
    ('kiorex.health_passport','kiorly.health_passport'),
    ('kiorex.home_visits','kiorly.home_visits'),
    ('kiorex.identity_relationships','kiorly.identity_relationships'),
    ('kiorex.insurance_control_center','kiorly.insurance_control_center'),
    ('kiorex.lab_bookings','kiorly.lab_bookings'),
    ('kiorex.lab_compare','kiorly.lab_compare'),
    ('kiorex.lab_identity_events','kiorly.lab_identity_events'),
    ('kiorex.lab_order_intake','kiorly.lab_order_intake'),
    ('kiorex.lab_orders','kiorly.lab_orders'),
    ('kiorex.marketplace','kiorly.marketplace'),
    ('kiorex.onboarding_ai_consultant','kiorly.onboarding_ai_consultant'),
    ('kiorex.onboarding_document_intelligence','kiorly.onboarding_document_intelligence'),
    ('kiorex.onboarding_kpis','kiorly.onboarding_kpis'),
    ('kiorex.onboarding_whatsapp','kiorly.onboarding_whatsapp'),
    ('kiorex.patient_acquisition_activation','kiorly.patient_acquisition_activation'),
    ('kiorex.patient_care_hub','kiorly.patient_care_hub'),
    ('kiorex.patient_feedback','kiorly.patient_feedback'),
    ('kiorex.patient_insurance','kiorly.patient_insurance'),
    ('kiorex.patient_plan_acceptance','kiorly.patient_plan_acceptance'),
    ('kiorex.patient_reliability','kiorly.patient_reliability'),
    ('kiorex.pay_deposits','kiorly.pay_deposits'),
    ('kiorex.pharmacy_orders','kiorly.pharmacy_orders'),
    ('kiorex.professional_calendar','kiorly.professional_calendar'),
    ('kiorex.professional_profiles','kiorly.professional_profiles'),
    ('kiorex.professional_workspace','kiorly.professional_workspace'),
    ('kiorex.provider_applicant_portal','kiorly.provider_applicant_portal'),
    ('kiorex.provider_ops_center','kiorly.provider_ops_center'),
    ('kiorex.provider_provisioning','kiorly.provider_provisioning'),
    ('kiorex.provider_success','kiorly.provider_success'),
    ('kiorex.provider_success_nudges','kiorly.provider_success_nudges'),
    ('kiorex.radiology_bookings','kiorly.radiology_bookings'),
    ('kiorex.record_vault','kiorly.record_vault'),
    ('kiorex.reliability_deposit_rule','kiorly.reliability_deposit_rule'),
    ('kiorex.resolution_center','kiorly.resolution_center'),
    ('kiorex.revenue_advisor_ai','kiorly.revenue_advisor_ai'),
    ('kiorex.revenue_assurance','kiorly.revenue_assurance'),
    ('kiorex.review_ai_moderation','kiorly.review_ai_moderation'),
    ('kiorex.reviews','kiorly.reviews'),
    ('kiorex.sponsored_listings','kiorly.sponsored_listings'),
    ('kiorex.surgical_care','kiorly.surgical_care'),
    ('kiorex.surgical_travel','kiorly.surgical_travel'),
    ('kiorex.survey_page','kiorly.survey_page'),
    ('kiorex.telemedicine','kiorly.telemedicine'),
    ('kiorex.valued_patient_badge','kiorly.valued_patient_badge'),
    ('kiorex.vertical_events','kiorly.vertical_events'),
    ('kiorex.vertical_grant_verify','kiorly.vertical_grant_verify'),
    ('kiorex.visit_tracking','kiorly.visit_tracking'),
    ('kiorex.wallet_ocr','kiorly.wallet_ocr'),
    ('kiorex.whatsapp_ai_assistant','kiorly.whatsapp_ai_assistant'),
    ('kiorex.whatsapp_booking','kiorly.whatsapp_booking'),
    ('kiorex.workflow_automation','kiorly.workflow_automation');

-- definitions: depends_on entries are renamed with the same map
INSERT INTO "FlagDefinition" ("key","product","class","scopes","dependsOn","launchLocked","moneyPath","description","whenOff","gateHint","gateIds","edition","createdAt")
SELECT r."new", d."product", d."class", d."scopes",
       COALESCE((SELECT array_agg(COALESCE(m."new", dep) ORDER BY ord) FROM unnest(d."dependsOn") WITH ORDINALITY AS u(dep, ord) LEFT JOIN "_flag_rename" m ON m."old" = u.dep), ARRAY[]::text[]),
       d."launchLocked", d."moneyPath", replace(d."description", r."old", r."new"), d."whenOff", d."gateHint", d."gateIds", d."edition", d."createdAt"
FROM "FlagDefinition" d JOIN "_flag_rename" r ON r."old" = d."key"
ON CONFLICT ("key") DO NOTHING;

-- values (OFF and explicit ON rows, with expiry / schedule)
INSERT INTO "FlagValue" ("id","flagKey","scope","scopeId","value","reason","ticket","setBy","expiresAt","startsAt","updatedAt","createdAt")
SELECT 'kl_' || v."id", r."new", v."scope", v."scopeId", v."value", v."reason", v."ticket", v."setBy", v."expiresAt", v."startsAt", v."updatedAt", v."createdAt"
FROM "FlagValue" v JOIN "_flag_rename" r ON r."old" = v."flagKey"
ON CONFLICT DO NOTHING;

-- gate evidence (human-recorded; copied, never created)
INSERT INTO "FlagGateEvidence" ("flagKey","gateId","approver","approvedOn","documentUrl","recordedBy","createdAt")
SELECT r."new", g."gateId", g."approver", g."approvedOn", g."documentUrl", g."recordedBy", g."createdAt"
FROM "FlagGateEvidence" g JOIN "_flag_rename" r ON r."old" = g."flagKey"
ON CONFLICT ("flagKey","gateId") DO NOTHING;

-- change requests (all statuses)
INSERT INTO "FlagChangeRequest" ("id","flagKey","scope","scopeId","value","reason","ticket","expiresAt","requestedBy","status","approvedBy","emergency","reviewDueAt","reviewedBy","reviewedAt","createdAt","decidedAt")
SELECT 'kl_' || c."id", r."new", c."scope", c."scopeId", c."value", c."reason", c."ticket", c."expiresAt", c."requestedBy", c."status", c."approvedBy", c."emergency", c."reviewDueAt", c."reviewedBy", c."reviewedAt", c."createdAt", c."decidedAt"
FROM "FlagChangeRequest" c JOIN "_flag_rename" r ON r."old" = c."flagKey"
ON CONFLICT ("id") DO NOTHING;

-- audit trail
INSERT INTO "FlagAudit" ("id","flagKey","scope","scopeId","oldValue","newValue","actor","reason","ticket","expiresAt","emergency","event","createdAt")
SELECT 'kl_' || a."id", r."new", a."scope", a."scopeId", a."oldValue", a."newValue", a."actor", a."reason", a."ticket", a."expiresAt", a."emergency", a."event", a."createdAt"
FROM "FlagAudit" a JOIN "_flag_rename" r ON r."old" = a."flagKey"
ON CONFLICT ("id") DO NOTHING;

DROP TABLE "_flag_rename";

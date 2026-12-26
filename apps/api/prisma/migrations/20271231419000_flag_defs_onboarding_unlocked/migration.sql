-- DS-RES (founder resolution 26 Dec 2026): open kiorly.provider_applicant_portal and kiorly.onboarding_document_intelligence.
-- Belt for envs where the flag-definition sync is off: class MODULE, not launch-locked, no gate hint / gate ids.
UPDATE "FlagDefinition"
SET "class" = 'MODULE', "launchLocked" = false, "gateHint" = NULL, "gateIds" = ARRAY[]::text[]
WHERE "key" IN ('kiorly.provider_applicant_portal', 'kiorly.onboarding_document_intelligence');

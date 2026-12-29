-- Q-440 section 6 gap G2 (ORDER/ANSWER `20261230T2310Z`): the LAUNCH_LOCKED FlagDefinition row for clinic.direct_site_api_v1.
-- The key is already in the pinned BC catalogue (G1, backend-components 0.92.0; Marketplace pins 0.97.0, which carries it), so the signed kiorly-clinic
-- snapshot can present it once the definition row exists. This migration is the belt for environments where the flag-definition sync is off.
-- The W104-DSITE LaunchGate row is already seeded by `20271231500000_launch_gate_w104_dsite`; this migration adds the definition row only.
-- Additive and idempotent: ON CONFLICT DO NOTHING, no FlagValue, no gate evidence, no audit row, no control-state version write, no flag changes state.
-- The flag stays OFF (launch-locked) until a human records W104-DSITE through the super-admin MFA step-up; founder steps 2 and 14 are untouched.
INSERT INTO "FlagDefinition" ("key","product","class","scopes","dependsOn","launchLocked","moneyPath","description","whenOff","gateHint","gateIds","edition") VALUES
  ('clinic.direct_site_api_v1','kiorly-clinic','LAUNCH_LOCKED',ARRAY['GLOBAL', 'MARKET', 'ORG']::text[],ARRAY[]::text[],true,false,'clinic.direct_site_api_v1','Every /direct/v1 route answers 403 FEATURE_DISABLED; /marketplace/v1 is unchanged','Security approval (W104, founder decision 5): the first DIRECT_SITE client, its per-client secret and its clinic allowlist are reviewed and recorded in the control plane before any organisation is enabled',ARRAY['W104-DSITE']::text[],NULL)
ON CONFLICT ("key") DO NOTHING;

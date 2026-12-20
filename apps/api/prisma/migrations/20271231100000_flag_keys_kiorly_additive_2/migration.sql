-- Kiorly flag-key rename, part 2 (founder decision 20 Dec 2026): the four keys that carry the legacy brand word outside the `kiorex.` prefix.
-- Same contract as 20271216090000_flag_keys_kiorly_additive: ADDITIVE copy, nothing updated or deleted, idempotent (ON CONFLICT DO NOTHING), state copied verbatim, never created.
CREATE TEMP TABLE "_flag_rename" ("old" text PRIMARY KEY, "new" text NOT NULL UNIQUE);
INSERT INTO "_flag_rename" ("old","new") VALUES
    ('clinic.kiorex_listing','clinic.kiorly_listing'),
    ('lab.kiorex_bookings','lab.kiorly_bookings'),
    ('nurse.individual_kiorex_listing','nurse.individual_kiorly_listing'),
    ('pharmacy.kiorex_orders','pharmacy.kiorly_orders');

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

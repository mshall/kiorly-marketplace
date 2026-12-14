-- CC-SUP-005 (additive only): last signed-in structured role assignments of an ops staff contact, so a ticket
-- assignee can be checked against the exact ticket scope (product × market × organization × tenant).
-- NULL = no structured assignments seen (legacy flat roles).
ALTER TABLE "OpsStaffContact" ADD COLUMN IF NOT EXISTS "roleAssignments" JSONB;
